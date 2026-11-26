import http from 'node:http';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyEdits, modify, parse as parseJsonc } from 'jsonc-parser/lib/esm/main.js';

import { callMcpTool, callToolThroughRuntime } from './mcp.ts';
import type { McpCallResult, RuntimeRunner } from './mcp.ts';

import type {
  ConfigEntry,
  ConfigPatch,
  ConfigResponse,
  Favorites,
  InventoryDirectory,
  InventoryResponse,
  InventoryServer,
  McpCallInfo,
  McpServerInfo,
  McpToolInfo,
  PluginSnapshot,
  UsageCall,
  UsageResponse,
  UsageSession,
} from '../shared/types.ts';

const PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT ?? 0);
const TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';
const HOME = os.homedir();
const ROOT = path.join(HOME, '.openmcp-console');
const INSTANCES = path.join(ROOT, 'instances');
const FAVORITES_FILE = path.join(ROOT, 'favorites.json');
const MANUAL_FILE = path.join(ROOT, 'manual-calls.json');
const MANUAL_MAX = 200;

/** A status-widget click asks the panel to open on one call; the panel takes it on its next read. */
interface FocusRequest {
  callId: string;
  sessionID?: string;
  directory?: string;
  at: number;
}
let pendingFocus: FocusRequest | null = null;

const hash = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 16);

const sameDir = (left: string, right: string): boolean => {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
};

const readJson = async <T>(file: string): Promise<T | null> => {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
};

const writeAtomic = async (file: string, text: string): Promise<void> => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  await fs.writeFile(temp, text, 'utf8');
  await fs.rename(temp, file);
};

const uniqueDirs = (snapshots: PluginSnapshot[]): PluginSnapshot[] => {
  const seen = new Set<string>();
  const out: PluginSnapshot[] = [];
  for (const snapshot of [...snapshots].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))) {
    const key = process.platform === 'win32' ? path.resolve(snapshot.directory).toLowerCase() : path.resolve(snapshot.directory);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(snapshot);
  }
  return out;
};

type LegacyCall = McpCallInfo & { sessionId?: string };

/** Snapshots written before the field was renamed carry `sessionId`; read both. */
const withSessionId = (call: LegacyCall): McpCallInfo => ({
  ...call,
  sessionID: call.sessionID || call.sessionId || '',
});

const loadSnapshots = async (): Promise<PluginSnapshot[]> => {
  let names: string[] = [];
  try {
    names = await fs.readdir(INSTANCES);
  } catch {
    return [];
  }
  const snapshots: PluginSnapshot[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const snapshot = await readJson<PluginSnapshot>(path.join(INSTANCES, name));
    if (snapshot?.v === 1 && typeof snapshot.directory === 'string' && Array.isArray(snapshot.calls)) {
      snapshots.push({ ...snapshot, calls: (snapshot.calls as LegacyCall[]).map(withSessionId) });
    }
  }
  return snapshots;
};

const isLive = (snapshot: PluginSnapshot): boolean =>
  !snapshot.stoppedAt && Date.now() - (snapshot.updatedAt ?? 0) < 3 * 60 * 1000;

/**
 * A runtime's own copy of a server can fail before the tool does anything: the browser profile the
 * agent holds is already in use, the process never started, the connection dropped. Only these read
 * as "this runtime cannot serve the call"; anything else is the tool's real answer.
 */
const LAUNCH_FAILURE =
  /already running|failed to launch|failed to start|not connected|connection closed|did not connect|server disconnected|econnrefused|enoent|spawn/i;

/** The last time this runtime finished a call to that server, which is who holds its connection. */
const lastSuccess = (snapshot: PluginSnapshot, server: string): number => {
  let latest = 0;
  for (const call of snapshot.calls ?? []) {
    if (call.server !== server || call.status !== 'completed') continue;
    latest = Math.max(latest, call.endedAt ?? call.startedAt ?? 0);
  }
  return latest;
};

/**
 * Every live runtime that reports this tool, in the order worth asking. The runtime that lately ran
 * this server successfully holds its connection (one browser profile, one remote session); a runtime
 * that served the session and one in this folder come next, then the rest. Several OpenCode servers
 * load the same config, and calling a tool on the wrong one starts a second copy of the server.
 */
const runnersFor = async (directory: string | null, server: string, tool: string): Promise<RuntimeRunner[]> => {
  const snapshots = newestFirst((await loadSnapshots()).filter(isLive));
  const candidates = snapshots
    .filter((snapshot) => (snapshot.tools ?? []).some((item) => item.server === server && item.name === tool))
    .filter((snapshot) => snapshot.runner && typeof snapshot.runner.port === 'number' && typeof snapshot.runner.token === 'string' && snapshot.runner.token)
    .map((snapshot) => ({
      runner: { port: snapshot.runner!.port, token: snapshot.runner!.token },
      success: lastSuccess(snapshot, server),
      scoped: directory ? sameDir(snapshot.directory, directory) : false,
      updatedAt: snapshot.updatedAt ?? 0,
    }))
    .sort((left, right) => right.success - left.success || Number(right.scoped) - Number(left.scoped) || right.updatedAt - left.updatedAt);
  const runners: RuntimeRunner[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = `${candidate.runner.port}:${candidate.runner.token}`;
    if (seen.has(key)) continue;
    seen.add(key);
    runners.push(candidate.runner);
  }
  return runners;
};

const readFavorites = async (): Promise<Favorites> => {
  const value = await readJson<Partial<Favorites>>(FAVORITES_FILE);
  const clean = (list: unknown): string[] =>
    Array.isArray(list) ? [...new Set(list.filter((item): item is string => typeof item === 'string' && item.length > 0))] : [];
  return { servers: clean(value?.servers), tools: clean(value?.tools) };
};

const writeFavorites = async (favorites: Favorites): Promise<void> => {
  await writeAtomic(FAVORITES_FILE, `${JSON.stringify(favorites, null, 2)}\n`);
};

/** Calls started from the panel, so they also show up in Usage next to the agent's own calls. */
interface ManualCall extends McpCallInfo {
  directory: string;
}

const readManualCalls = async (): Promise<ManualCall[]> => {
  const value = await readJson<ManualCall[]>(MANUAL_FILE);
  if (!Array.isArray(value)) return [];
  return value.filter(
    (call): call is ManualCall =>
      Boolean(call) && typeof call.id === 'string' && typeof call.server === 'string' && typeof call.tool === 'string',
  );
};

const appendManualCall = async (call: ManualCall): Promise<void> => {
  const all = await readManualCalls();
  all.unshift(call);
  await writeAtomic(MANUAL_FILE, `${JSON.stringify(all.slice(0, MANUAL_MAX), null, 1)}\n`).catch(() => undefined);
};

interface ConfigFile {
  file: string;
  scope: 'project' | 'global';
}

const configCandidates = (directory: string | null): ConfigFile[] => {
  const files: ConfigFile[] = [];
  if (directory) {
    let current = path.resolve(directory);
    const seen = new Set<string>();
    while (!seen.has(current)) {
      seen.add(current);
      files.push(
        { file: path.join(current, '.opencode', 'opencode.jsonc'), scope: 'project' },
        { file: path.join(current, '.opencode', 'opencode.json'), scope: 'project' },
        { file: path.join(current, 'opencode.jsonc'), scope: 'project' },
        { file: path.join(current, 'opencode.json'), scope: 'project' },
      );
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  const configHome = process.env.XDG_CONFIG_HOME
    ? path.join(process.env.XDG_CONFIG_HOME, 'opencode')
    : path.join(HOME, '.config', 'opencode');
  files.push(
    { file: path.join(configHome, 'opencode.jsonc'), scope: 'global' },
    { file: path.join(configHome, 'opencode.json'), scope: 'global' },
    { file: path.join(HOME, '.opencode', 'opencode.jsonc'), scope: 'global' },
    { file: path.join(HOME, '.opencode', 'opencode.json'), scope: 'global' },
  );
  const seenFiles = new Set<string>();
  return files.filter(({ file }) => {
    const key = process.platform === 'win32' ? file.toLowerCase() : file;
    if (seenFiles.has(key)) return false;
    seenFiles.add(key);
    return true;
  });
};

interface ServerNode {
  basePath: (string | number)[];
  name: string;
  config: Record<string, unknown>;
  text: string;
  revision: string;
  entry: ConfigEntry;
}

const serverNodes = (text: string, file: string, scope: 'project' | 'global'): ServerNode[] => {
  const data = parseJsonc(text, [], { allowTrailingComma: true, disallowComments: false });
  const mcp = data?.mcp;
  if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)) return [];
  const mcpObject = mcp as Record<string, unknown>;
  const hasServers = mcpObject.servers && typeof mcpObject.servers === 'object' && !Array.isArray(mcpObject.servers);
  const basePath: (string | number)[] = hasServers ? ['mcp', 'servers'] : ['mcp'];
  const servers = (hasServers ? mcpObject.servers : mcpObject) as Record<string, unknown>;
  const revision = hash(text);
  const nodes: ServerNode[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const config = raw as Record<string, unknown>;
    const type = config.type === 'remote' ? 'remote' : config.type === 'local' ? 'local' : typeof config.url === 'string' ? 'remote' : typeof config.command !== 'undefined' ? 'local' : null;
    if (!type) continue;
    nodes.push({
      basePath,
      name,
      config,
      text,
      revision,
      entry: {
        name,
        file,
        scope,
        type,
        url: typeof config.url === 'string' ? config.url : undefined,
        command: Array.isArray(config.command) ? config.command.map(String) : undefined,
        cwd: typeof config.cwd === 'string' ? config.cwd : undefined,
        environment: config.environment && typeof config.environment === 'object' ? (config.environment as Record<string, string>) : undefined,
        headers: config.headers && typeof config.headers === 'object' ? (config.headers as Record<string, string>) : undefined,
        disabled: config.disabled === true,
        codemode: config.codemode !== false,
        authed: Boolean(config.oauth && config.oauth !== false),
        revision,
      },
    });
  }
  return nodes;
};

const readConfigFiles = async (directory: string | null): Promise<{ entries: ConfigEntry[]; nodes: Map<string, ServerNode>; files: string[] }> => {
  const entries: ConfigEntry[] = [];
  const nodes = new Map<string, ServerNode>();
  const files: string[] = [];
  const seen = new Set<string>();
  for (const candidate of configCandidates(directory)) {
    const text = await fs.readFile(candidate.file, 'utf8').catch(() => null);
    if (text === null) continue;
    files.push(candidate.file);
    for (const node of serverNodes(text, candidate.file, candidate.scope)) {
      if (seen.has(node.name)) continue;
      seen.add(node.name);
      entries.push(node.entry);
      nodes.set(node.name, node);
    }
  }
  return { entries, nodes, files };
};

const mergeServer = (servers: Map<string, McpServerInfo>, server: McpServerInfo): void => {
  if (!server?.name || servers.has(server.name)) return;
  servers.set(server.name, server);
};

const mergeTool = (tools: Map<string, McpToolInfo>, tool: McpToolInfo): void => {
  if (!tool?.id || tools.has(tool.id)) return;
  tools.set(tool.id, tool);
};

const toInventoryServer = (
  server: McpServerInfo,
  directory: string,
  entry: ConfigEntry | undefined,
): InventoryServer => ({
  ...server,
  directory,
  type: entry?.type ?? server.type,
  url: entry?.url ?? server.url,
  command: entry?.command ?? server.command,
  disabled: entry?.disabled ?? server.disabled,
  codemode: entry?.codemode ?? server.codemode,
  toolCount: server.tools ?? 0,
} as InventoryServer);

interface Merged {
  servers: McpServerInfo[];
  tools: McpToolInfo[];
  snapshots: PluginSnapshot[];
}

/** Snapshots arrive unordered; the caller decides which one wins by the order it passes them in. */
const mergeSnapshots = (snapshots: PluginSnapshot[]): Merged => {
  const servers = new Map<string, McpServerInfo>();
  const tools = new Map<string, McpToolInfo>();
  for (const snapshot of snapshots) {
    for (const server of snapshot.servers ?? []) mergeServer(servers, server);
    for (const tool of snapshot.tools ?? []) mergeTool(tools, tool);
  }
  return { servers: [...servers.values()], tools: [...tools.values()], snapshots };
};

const newestFirst = (snapshots: PluginSnapshot[]): PluginSnapshot[] =>
  [...snapshots].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

const inventoryAnswer = async (directory: string | null): Promise<InventoryResponse> => {
  const snapshots = newestFirst(await loadSnapshots());
  const scoped = directory ? snapshots.filter((snapshot) => sameDir(snapshot.directory, directory)) : snapshots;
  // A session can live in a scratch folder (OpenChamber's own chats directory) while the MCP
  // servers belong to the OpenCode runtime, so a snapshot that reports nothing is not the answer.
  // The scoped runtimes speak first; every other runtime on the machine fills the gaps, because
  // the same OpenCode config gives them the same servers.
  const merged = mergeSnapshots(scoped.length > 0 && scoped.some((snapshot) => (snapshot.servers ?? []).length > 0)
    ? [...scoped, ...snapshots]
    : snapshots);
  const config = directory ? await readConfigFiles(directory) : { entries: [], nodes: new Map<string, ServerNode>(), files: [] };
  const configByName = new Map(config.entries.map((entry) => [entry.name, entry]));
  const toolCounts = new Map<string, number>();
  for (const tool of merged.tools) toolCounts.set(tool.server, (toolCounts.get(tool.server) ?? 0) + 1);

  const directories: InventoryDirectory[] = uniqueDirs(snapshots).map((snapshot) => ({
    directory: snapshot.directory,
    name: snapshot.projectName ?? path.basename(snapshot.directory),
    updatedAt: snapshot.updatedAt,
    live: isLive(snapshot),
  }));

  const servers = merged.servers
    .map((server) =>
      toInventoryServer(
        { ...server, tools: toolCounts.get(server.name) ?? server.tools ?? 0 },
        directory ?? snapshots.find((snapshot) => (snapshot.servers ?? []).some((item) => item.name === server.name))?.directory ?? '',
        configByName.get(server.name),
      ),
    );

  // A configured server appears before the plugin reports it, so the panel is useful on first run.
  for (const entry of config.entries) {
    if (servers.some((server) => server.name === entry.name)) continue;
    servers.push(
      toInventoryServer(
        { name: entry.name, status: entry.disabled ? 'disabled' : 'unknown', tools: 0 },
        directory ?? '',
        entry,
      ),
    );
  }

  servers.sort((a, b) => Number(a.disabled === true) - Number(b.disabled === true) || a.name.localeCompare(b.name));

  return {
    directory,
    servers,
    tools: merged.tools,
    directories,
    instances: scoped.length > 0 ? scoped.length : snapshots.length,
    live: snapshots.some((snapshot) => isLive(snapshot)),
    dataDir: ROOT,
  };
};

const usageAnswer = async (directory: string | null, sessionId: string | null): Promise<UsageResponse> => {
  const snapshots = await loadSnapshots();
  const merged = mergeSnapshots(newestFirst(snapshots));
  const titles = new Map<string, string>();
  const directoriesBySession = new Map<string, string>();
  for (const snapshot of [...snapshots].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0))) {
    for (const [id, session] of Object.entries(snapshot.sessions ?? {})) {
      if (session?.title) titles.set(id, session.title);
      directoriesBySession.set(id, snapshot.directory);
    }
    for (const call of snapshot.calls ?? []) {
      if (call.sessionTitle) titles.set(call.sessionID, call.sessionTitle);
      directoriesBySession.set(call.sessionID, snapshot.directory);
    }
  }

  // A session can run from a scratch folder in one turn and the project in the next, so the
  // directory picks the sessions and the session then owns all of its calls.
  const sessionsInDirectory = new Set<string>();
  if (directory) {
    for (const snapshot of snapshots) {
      if (!sameDir(snapshot.directory, directory)) continue;
      for (const id of Object.keys(snapshot.sessions ?? {})) sessionsInDirectory.add(id);
      for (const call of snapshot.calls ?? []) sessionsInDirectory.add(call.sessionID);
    }
  }

  const callsBySession = new Map<string, UsageCall[]>();
  for (const snapshot of snapshots) {
    for (const call of snapshot.calls ?? []) {
      if (sessionId) {
        if (call.sessionID !== sessionId) continue;
      } else if (directory && !sessionsInDirectory.has(call.sessionID)) {
        continue;
      }
      const list = callsBySession.get(call.sessionID) ?? [];
      list.push({ ...call, sessionTitle: call.sessionTitle ?? titles.get(call.sessionID), directory: snapshot.directory });
      callsBySession.set(call.sessionID, list);
    }
  }

  const sessions: UsageSession[] = [];
  for (const [id, calls] of callsBySession) {
    const sorted = [...calls].sort((a, b) => b.startedAt - a.startedAt).slice(0, 300);
    const lastAt = sorted[0]?.startedAt ?? 0;
    const live = sorted.filter((call) => call.status === 'running');
    sessions.push({
      sessionID: id,
      title: titles.get(id) ?? id,
      directory: directoriesBySession.get(id) ?? directory ?? '',
      calls: sorted,
      count: sorted.length,
      errorCount: sorted.filter((call) => call.status === 'error').length,
      lastAt: live[0]?.startedAt ?? lastAt,
      totalMs: sorted.reduce((total, call) => total + (call.endedAt ? call.endedAt - call.startedAt : 0), 0),
    });
  }

  // Calls started from the panel keep their own card, so the agent's usage stays its own.
  if (!sessionId) {
    const manual = (await readManualCalls()).filter((call) => !directory || sameDir(call.directory, directory));
    const byDirectory = new Map<string, UsageCall[]>();
    for (const call of manual) {
      const id = `manual:${call.directory}`;
      const list = byDirectory.get(id) ?? [];
      list.push({ ...call, sessionTitle: call.sessionTitle ?? 'Run from MCP Console' });
      byDirectory.set(id, list);
    }
    for (const [id, calls] of byDirectory) {
      const sorted = [...calls].sort((a, b) => b.startedAt - a.startedAt).slice(0, 300);
      const first = sorted[0];
      if (!first) continue;
      sessions.push({
        sessionID: id,
        title: 'Run from MCP Console',
        directory: first.directory,
        calls: sorted,
        count: sorted.length,
        errorCount: sorted.filter((call) => call.status === 'error').length,
        lastAt: first.startedAt,
        totalMs: sorted.reduce((total, call) => total + (call.endedAt ? call.endedAt - call.startedAt : 0), 0),
      });
    }
  }

  sessions.sort((a, b) => b.lastAt - a.lastAt);

  const allCalls = sessions.flatMap((session) => session.calls);
  return {
    directory,
    sessions,
    totals: {
      calls: allCalls.length,
      errors: allCalls.filter((call) => call.status === 'error').length,
      sessions: sessions.length,
      servers: merged.servers.length,
      tools: merged.tools.length,
    },
  };
};

const patchServer = async (directory: string | null, body: Record<string, unknown>): Promise<{ ok: true; file: string; revision: string } | { error: string; status: number }> => {
  const server = typeof body.server === 'string' ? body.server : '';
  const file = typeof body.file === 'string' ? body.file : '';
  const revision = typeof body.revision === 'string' ? body.revision : '';
  const patch = (body.patch && typeof body.patch === 'object' ? body.patch : {}) as ConfigPatch;
  if (!server || !file) return { error: 'Missing server or file.', status: 400 };

  const candidate = configCandidates(directory).find((item) => sameDir(item.file, file));
  if (!candidate) return { error: 'That file is not an OpenCode config for this project.', status: 400 };

  let text: string;
  try {
    text = await fs.readFile(candidate.file, 'utf8');
  } catch {
    return { error: 'The config file is no longer there.', status: 404 };
  }
  if (hash(text) !== revision) return { error: 'The config file changed since it was read. Reopen the editor and try again.', status: 409 };

  const node = serverNodes(text, candidate.file, candidate.scope).find((item) => item.name === server);
  if (!node) return { error: 'That server is no longer in the config file.', status: 404 };

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const formattingOptions = { insertSpaces: true, tabSize: 2, eol };
  let next = text;

  const set = (key: string, value: unknown): void => {
    const edits = modify(next, [...node.basePath, server, key], value, { formattingOptions });
    next = applyEdits(next, edits);
  };

  if (typeof patch.url === 'string' && patch.url.trim()) set('url', patch.url.trim());
  if (Array.isArray(patch.command)) {
    const command = patch.command.map((part) => String(part)).filter((part) => part.length > 0);
    if (command.length === 0) set('command', undefined);
    else set('command', command);
  }
  if (typeof patch.cwd === 'string') set('cwd', patch.cwd.trim() || undefined);
  if (patch.environment !== undefined) {
    const entries = Object.entries(patch.environment).filter(([key, value]) => key.trim() && String(value).length > 0);
    set('environment', entries.length ? Object.fromEntries(entries) : undefined);
  }
  if (patch.headers !== undefined) {
    const entries = Object.entries(patch.headers).filter(([key, value]) => key.trim() && String(value).length > 0);
    set('headers', entries.length ? Object.fromEntries(entries) : undefined);
  }
  if (typeof patch.disabled === 'boolean') set('disabled', patch.disabled);
  if (typeof patch.codemode === 'boolean') set('codemode', patch.codemode);

  if (next === text) return { ok: true, file: candidate.file, revision };

  await fs.copyFile(candidate.file, `${candidate.file}.mcp-console.bak`).catch(() => undefined);
  await writeAtomic(candidate.file, next);
  return { ok: true, file: candidate.file, revision: hash(next) };
};

const routes = async (request: http.IncomingMessage, body: string): Promise<{ status: number; body: unknown }> => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const directory = url.searchParams.get('directory');
  const sessionId = url.searchParams.get('sessionId');
  const method = request.method ?? 'GET';

  if (url.pathname === '/health') return { status: 200, body: { ok: true } };

  if (url.pathname === '/inventory' && method === 'GET') {
    return { status: 200, body: await inventoryAnswer(directory) };
  }

  if (url.pathname === '/usage' && method === 'GET') {
    return { status: 200, body: await usageAnswer(directory, sessionId) };
  }

  if (url.pathname === '/favorites' && method === 'GET') {
    return { status: 200, body: await readFavorites() };
  }

  if (url.pathname === '/favorites' && method === 'POST') {
    const parsed = JSON.parse(body || '{}') as { kind?: string; key?: string; value?: boolean };
    const key = typeof parsed.key === 'string' ? parsed.key.trim() : '';
    if (!key || (parsed.kind !== 'server' && parsed.kind !== 'tool')) {
      return { status: 400, body: { message: 'Send a server or tool key.' } };
    }
    const favorites = await readFavorites();
    const list = parsed.kind === 'server' ? favorites.servers : favorites.tools;
    const has = list.includes(key);
    if (parsed.value === false && has) list.splice(list.indexOf(key), 1);
    if (parsed.value !== false && !has) list.push(key);
    await writeFavorites(favorites);
    return { status: 200, body: favorites };
  }

  if (url.pathname === '/config' && method === 'GET') {
    const config = await readConfigFiles(directory);
    const answer: ConfigResponse = { directory, entries: config.entries, files: config.files };
    return { status: 200, body: answer };
  }

  if (url.pathname === '/config/server' && method === 'POST') {
    const parsed = JSON.parse(body || '{}') as Record<string, unknown>;
    const result = await patchServer(directory, parsed);
    if ('error' in result) return { status: result.status, body: { message: result.error } };
    return { status: 200, body: result };
  }

  if (url.pathname === '/focus' && method === 'POST') {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(body || '{}') as Record<string, unknown>;
    } catch {
      return { status: 400, body: { message: 'Send JSON.' } };
    }
    const callId = typeof parsed.callId === 'string' ? parsed.callId.trim() : '';
    if (!callId) return { status: 400, body: { message: 'Send a call id.' } };
    pendingFocus = {
      callId,
      sessionID: typeof parsed.sessionID === 'string' ? parsed.sessionID : undefined,
      directory: typeof parsed.directory === 'string' ? parsed.directory : undefined,
      at: Date.now(),
    };
    return { status: 200, body: { ok: true } };
  }

  if (url.pathname === '/focus' && method === 'GET') {
    const focus = pendingFocus;
    pendingFocus = null;
    const fresh = Boolean(focus && Date.now() - focus.at < 60_000);
    const matches = !focus?.directory || !directory || sameDir(focus.directory, directory);
    return { status: 200, body: { focus: fresh && matches ? focus : null } };
  }

  if (url.pathname === '/tools/call' && method === 'POST') {
    return runToolCall(directory, body);
  }

  return { status: 404, body: { message: 'Not found.' } };
};

/** Run one MCP tool on the user's behalf and keep the call in Usage. */
const runToolCall = async (
  directory: string | null,
  body: string,
): Promise<{ status: number; body: unknown }> => {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body || '{}') as Record<string, unknown>;
  } catch {
    return { status: 400, body: { message: 'Send JSON.' } };
  }
  const server = typeof parsed.server === 'string' ? parsed.server.trim() : '';
  const tool = typeof parsed.tool === 'string' ? parsed.tool.trim() : '';
  const target = typeof parsed.directory === 'string' && parsed.directory ? parsed.directory : directory;
  const sessionID = typeof parsed.sessionID === 'string' && parsed.sessionID ? parsed.sessionID : undefined;
  if (!server || !tool) return { status: 400, body: { message: 'Send a server and a tool name.' } };

  const args =
    parsed.arguments && typeof parsed.arguments === 'object' && !Array.isArray(parsed.arguments)
      ? (parsed.arguments as Record<string, unknown>)
      : {};

  const config = await readConfigFiles(target);
  const node = config.nodes.get(server);
  if (node?.entry.disabled) return { status: 400, body: { message: `${server} is disabled in the config.` } };

  const direct = async (): Promise<McpCallResult> => {
    if (!node) throw new Error(`No MCP entry named “${server}” in this config.`);
    return callMcpTool(
      {
        name: node.entry.name,
        type: node.entry.type,
        url: node.entry.url,
        command: node.entry.command,
        cwd: node.entry.cwd ?? target ?? undefined,
        environment: node.entry.environment,
        headers: node.entry.headers,
      },
      tool,
      args,
    );
  };

  const startedAt = Date.now();
  let answer: McpCallResult | null = null;
  let failure = '';
  let via: 'opencode' | 'direct' = 'opencode';

  const runners = await runnersFor(target, server, tool);
  let lastError = '';
  for (const runner of runners) {
    try {
      const result = await callToolThroughRuntime(runner, server, tool, args, sessionID);
      if (result.ok) {
        answer = { ok: true, text: result.text, isError: result.isError, durationMs: result.durationMs };
        failure = '';
        lastError = '';
        break;
      }
      const message = result.message ?? 'The tool failed.';
      if (!failure) failure = message;
      // A runtime that could not start its copy of the server (a second browser on the profile the
      // agent holds, a server that never connected) did not run anything, so the call can safely
      // move to the runtime that did. Any other failure is the tool's own and stops the run.
      if (!LAUNCH_FAILURE.test(message)) break;
      lastError = message;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if ((error as { unreachable?: boolean }).unreachable) continue;
      failure = lastError;
      break;
    }
  }
  if (!answer && !failure) {
    if (node) {
      // No runtime answered (reloaded in between, or none serves this session); one direct attempt
      // is safe because the tool has not run yet.
      via = 'direct';
      try {
        answer = await direct();
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
    } else if (runners.length === 0) {
      return {
        status: 404,
        body: { message: `No MCP entry named “${server}” in this config, and no running OpenCode runtime reports it.` },
      };
    }
  }
  if (!answer && !failure) failure = lastError || 'No OpenCode runtime answered.';
  const endedAt = Date.now();

  let input = '';
  try {
    input = Object.keys(args).length > 0 ? JSON.stringify(args) : '{}';
  } catch {
    input = '';
  }
  await appendManualCall({
    id: `manual_${endedAt}_${Math.random().toString(16).slice(2, 8)}`,
    sessionID: `manual:${target ?? ''}`,
    sessionTitle: 'Run from MCP Console',
    server,
    tool,
    toolID: `${server}_${tool}`,
    startedAt,
    endedAt,
    status: failure ? 'error' : answer?.isError ? 'error' : 'completed',
    input: input.slice(0, 4000),
    output: answer?.text ? answer.text.slice(0, 2000) : undefined,
    error: failure ? failure.slice(0, 300) : undefined,
    via,
    directory: target ?? '',
  });

  if (failure) return { status: 502, body: { message: failure, via } };
  return {
    status: 200,
    body: {
      ok: true,
      text: answer?.text ?? '',
      isError: answer?.isError === true,
      durationMs: answer?.durationMs ?? endedAt - startedAt,
      via,
    },
  };
};

const cleanup = async (): Promise<void> => {
  try {
    const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
    for (const name of await fs.readdir(INSTANCES)) {
      const file = path.join(INSTANCES, name);
      const info = await fs.stat(file).catch(() => null);
      if (info && info.mtimeMs < cutoff) await fs.unlink(file).catch(() => undefined);
    }
  } catch {
    // Nothing to clean up yet.
  }
};

const server = http.createServer((request, response) => {
  if (request.headers.authorization !== `Bearer ${TOKEN}`) {
    response.writeHead(401).end();
    return;
  }
  let body = '';
  request.on('data', (chunk) => {
    body += chunk;
    if (body.length > 1_000_000) request.destroy();
  });
  request.on('end', () => {
    routes(request, body)
      .then((answer) => {
        response.writeHead(answer.status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(answer.body));
      })
      .catch((error: unknown) => {
        response.writeHead(500, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ message: error instanceof Error ? error.message : 'The service failed.' }));
      });
  });
});

void cleanup();
server.listen(PORT, '127.0.0.1');

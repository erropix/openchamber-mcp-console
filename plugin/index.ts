// OpenCode 2 plugin that records MCP inventory and MCP tool calls for MCP Console.
// It is loaded with a bare import() from this folder, so it imports nothing at
// module level: Node built-ins are loaded inside setup.

type ServerStatus = 'connected' | 'pending' | 'disabled' | 'failed' | 'needs_auth' | 'unknown';

interface ServerInfo {
  name: string;
  status: ServerStatus;
  error?: string;
  title?: string;
  integrationID?: string;
  tools: number;
}

interface ToolInfo {
  server: string;
  name: string;
  id: string;
  description?: string;
  codemode?: boolean;
  inputSchema?: unknown;
}

interface CallInfo {
  id: string;
  sessionID: string;
  sessionTitle?: string;
  server: string;
  tool: string;
  startedAt: number;
  endedAt?: number;
  status: 'running' | 'completed' | 'error';
  input?: string;
  output?: string;
  error?: string;
}

interface SessionInfo {
  title?: string;
  updatedAt: number;
}

interface Snapshot {
  v: 1;
  id: string;
  pid: number;
  directory: string;
  projectId?: string;
  projectName: string;
  startedAt: number;
  updatedAt: number;
  stoppedAt?: number;
  servers: ServerInfo[];
  tools: ToolInfo[];
  sessions: Record<string, SessionInfo>;
  calls: CallInfo[];
  runner?: { port: number; token: string };
}

interface PluginContext {
  location?: { directory?: string; project?: { id?: string; canonical?: string } };
  mcp: { list: () => Promise<unknown> };
  tool: {
    list: () => Promise<unknown>;
    hook: (name: string, callback: (event: Record<string, unknown>) => unknown) => Promise<unknown>;
  };
  session: { get: (input: { sessionID: string }) => Promise<unknown> };
}

const CALLS_MAX = 600;
const REFRESH_MS = 20_000;

const unwrapList = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value;
  const data = (value as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? data : [];
};

const unwrap = (value: unknown): Record<string, unknown> | undefined => {
  const data = (value as { data?: unknown } | null)?.data;
  if (data && typeof data === 'object') return data as Record<string, unknown>;
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
};

const normalize = (name: string): string => name.replace(/[^a-zA-Z0-9_-]/g, '_');

const hash = (value: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
};

const preview = (value: unknown, max = 280): string | undefined => {
  if (value === undefined || value === null) return undefined;
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (!text) return undefined;
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  } catch {
    return undefined;
  }
};

/** The hook's result: a text body in `output`, or MCP content parts. */
const resultText = (value: unknown): string | undefined => {
  const result = value as { output?: unknown; content?: unknown } | undefined;
  const parts = result?.content;
  if (Array.isArray(parts)) {
    const text = parts
      .map((part) => {
        const item = part as { type?: unknown; text?: unknown };
        if (typeof item?.text === 'string') return item.text;
        return item?.type === 'text' ? '' : preview(part) ?? '';
      })
      .filter(Boolean)
      .join('\n');
    if (text) return text;
  } else if (typeof parts === 'string' && parts) {
    return parts;
  }
  const output = result?.output;
  if (typeof output === 'string') return output;
  return preview(output);
};

/** Schemas make the panel's Run sheet usable, but a huge one is not worth carrying around. */
const schemaOf = (tool: Record<string, unknown>): unknown => {
  const schema = tool.input ?? tool.inputSchema ?? tool.parameters ?? tool.schema;
  if (!schema || typeof schema !== 'object') return undefined;
  try {
    const text = JSON.stringify(schema);
    if (text === '{}' || text.length > 8000) return undefined;
    return schema;
  } catch {
    return undefined;
  }
};

const statusOf = (server: Record<string, unknown>): ServerStatus => {
  const status = server.status;
  if (typeof status === 'string') return status as ServerStatus;
  if (status && typeof status === 'object') {
    const value = (status as Record<string, unknown>).status;
    if (typeof value === 'string') return value as ServerStatus;
  }
  return 'unknown';
};

export default {
  id: 'mcp-console',
  setup: async (ctx: PluginContext) => {
    const fs = await import('node:fs/promises');
    const http = await import('node:http');
    const crypto = await import('node:crypto');
    const os = await import('node:os');
    const path = await import('node:path');

    const locationDir = ctx.location?.directory ?? process.cwd();
    const root = path.join(os.homedir(), '.openmcp-console');
    const instancesDir = path.join(root, 'instances');
    try {
      await fs.mkdir(instancesDir, { recursive: true });
    } catch {
      return;
    }

    const id = `${hash(locationDir.toLowerCase())}-${process.pid}`;
    const file = path.join(instancesDir, `${id}.json`);
    const state: Snapshot = {
      v: 1,
      id,
      pid: process.pid,
      directory: locationDir,
      projectId: ctx.location?.project?.id,
      projectName: path.basename(locationDir) || locationDir,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      servers: [],
      tools: [],
      sessions: {},
      calls: [],
    };

    let toolByEffectiveName = new Map<string, { server: string; tool: string }>();
    let serverNamespaces: { namespace: string; server: string }[] = [];
    /** Live tool definitions from the runtime; only these carry an `execute` function. */
    let liveTools: {
      server: string;
      name: string;
      id: string;
      execute: (input: unknown, context: Record<string, unknown>) => Promise<unknown>;
    }[] = [];
    let runner: { close: () => void } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let writing = false;
    let dirty = false;
    let lastRefresh = 0;
    let stopped = false;

    const writeNow = async (): Promise<void> => {
      if (writing) {
        dirty = true;
        return;
      }
      writing = true;
      dirty = false;
      try {
        state.updatedAt = Date.now();
        const temp = `${file}.tmp`;
        await fs.writeFile(temp, JSON.stringify(state));
        await fs.rename(temp, file);
      } catch {
        // A missing home directory or a locked file must never break a tool call.
      } finally {
        writing = false;
        if (dirty) schedule();
      }
    };

    const schedule = (): void => {
      dirty = true;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        void writeNow();
      }, 350);
    };

    const pruneCalls = (): void => {
      if (state.calls.length <= CALLS_MAX) return;
      const keep = new Set<string>();
      const running = state.calls.filter((call) => call.status === 'running');
      for (const call of running) keep.add(call.id);
      const done = state.calls
        .filter((call) => call.status !== 'running')
        .sort((a, b) => a.startedAt - b.startedAt);
      for (const call of done.slice(-Math.max(0, CALLS_MAX - running.length))) keep.add(call.id);
      state.calls = state.calls.filter((call) => keep.has(call.id));
    };

    const refresh = async (): Promise<void> => {
      if (stopped) return;
      lastRefresh = Date.now();

      let servers: Record<string, unknown>[] = [];
      try {
        servers = unwrapList(await ctx.mcp.list()) as Record<string, unknown>[];
      } catch {
        servers = [];
      }

      let tools: Record<string, unknown>[] = [];
      let toolsOk = false;
      try {
        tools = unwrapList(await ctx.tool.list()) as Record<string, unknown>[];
        toolsOk = true;
      } catch {
        tools = [];
      }

      const byNamespace = new Map<string, string>();
      for (const server of servers) {
        if (typeof server.name !== 'string') continue;
        byNamespace.set(normalize(server.name), server.name);
      }

      const nextTools: ToolInfo[] = [];
      const nextLive: typeof liveTools = [];
      for (const tool of tools) {
        const options = (tool.options ?? {}) as Record<string, unknown>;
        const namespace = typeof options.namespace === 'string' ? options.namespace : '';
        const server = byNamespace.get(namespace);
        if (!server || typeof tool.name !== 'string') continue;
        const effective = typeof tool.id === 'string' ? tool.id : `${namespace}_${normalize(tool.name)}`;
        nextTools.push({
          server,
          name: tool.name,
          id: effective,
          description: typeof tool.description === 'string' ? tool.description.slice(0, 400) : undefined,
          codemode: options.codemode === false ? false : true,
          inputSchema: schemaOf(tool),
        });
        if (typeof tool.execute === 'function') {
          nextLive.push({
            server,
            name: tool.name,
            id: effective,
            execute: tool.execute as (input: unknown, context: Record<string, unknown>) => Promise<unknown>,
          });
        }
      }
      if (toolsOk) liveTools = nextLive;
      state.servers = servers
        .filter((server): server is Record<string, unknown> & { name: string } => typeof server.name === 'string')
        .map((server) => {
          const status = statusOf(server);
          const error = (server.status as Record<string, unknown> | undefined)?.error;
          return {
            name: server.name,
            status,
            error: typeof error === 'string' ? error : undefined,
            title: typeof server.title === 'string' ? server.title : undefined,
            integrationID: typeof server.integrationID === 'string' ? server.integrationID : undefined,
            tools: nextTools.filter((tool) => tool.server === server.name).length,
          };
        });
      state.tools = nextTools;

      toolByEffectiveName = new Map();
      for (const tool of nextTools) {
        toolByEffectiveName.set(tool.id, { server: tool.server, tool: tool.name });
        toolByEffectiveName.set(`${normalize(tool.server)}_${normalize(tool.name)}`, {
          server: tool.server,
          tool: tool.name,
        });
      }
      serverNamespaces = state.servers
        .map((server) => ({ namespace: normalize(server.name), server: server.name }))
        .sort((a, b) => b.namespace.length - a.namespace.length);

      schedule();
    };

    /** The service posts panel runs here, so they reuse this runtime's tool registry and MCP client. */
    const startRunner = async (): Promise<void> => {
      const token = crypto.randomBytes(24).toString('hex');
      const answer = (response: import('node:http').ServerResponse, status: number, body: unknown): void => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      const server = http.createServer((request, response) => {
        if (request.headers.authorization !== `Bearer ${token}`) {
          answer(response, 401, { message: 'Unauthorized.' });
          return;
        }
        if (request.method === 'GET' && request.url === '/health') {
          answer(response, 200, { ok: true, directory: locationDir, tools: liveTools.length });
          return;
        }
        if (request.method !== 'POST' || request.url !== '/call') {
          answer(response, 404, { message: 'Not found.' });
          return;
        }
        let body = '';
        request.on('data', (chunk) => {
          body += chunk;
          if (body.length > 200_000) request.destroy();
        });
        request.on('end', () => {
          void (async () => {
            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(body || '{}') as Record<string, unknown>;
            } catch {
              answer(response, 400, { message: 'Send JSON.' });
              return;
            }
            const serverName = typeof parsed.server === 'string' ? parsed.server : '';
            const toolName = typeof parsed.tool === 'string' ? parsed.tool : '';
            const sessionID = typeof parsed.sessionID === 'string' ? parsed.sessionID : '';
            const input =
              parsed.arguments && typeof parsed.arguments === 'object' && !Array.isArray(parsed.arguments)
                ? (parsed.arguments as Record<string, unknown>)
                : {};
            if (!serverName || !toolName) {
              answer(response, 400, { message: 'Send a server and a tool.' });
              return;
            }
            // Every OpenCode server loads the same MCP config, so several runtimes report the same
            // tool. Only the runtime that serves the session has the agent's live MCP connection
            // (one browser profile, one remote session); the others refuse here and the service
            // asks the next one.
            if (sessionID) {
              let mine = false;
              try {
                const found = unwrap(await ctx.session.get({ sessionID }));
                // An unknown session can come back empty rather than throwing; a real one carries
                // an id or a title.
                mine = Boolean(found && ('id' in found || 'sessionID' in found || 'title' in found));
              } catch {
                mine = false;
              }
              if (!mine) {
                answer(response, 409, { message: 'That session belongs to another OpenCode runtime.' });
                return;
              }
            }
            const entry = liveTools.find((tool) => tool.server === serverName && tool.name === toolName);
            if (!entry) {
              answer(response, 404, { message: `This runtime has no ${serverName} · ${toolName} tool loaded.` });
              return;
            }
            const startedAt = Date.now();
            const controller = new AbortController();
            const stop = setTimeout(() => controller.abort(), 120_000);
            try {
              const result = await entry.execute(input, {
                sessionID,
                signal: controller.signal,
                progress: () => undefined,
              });
              const text = resultText(result) ?? '';
              const isError = (result as { isError?: unknown } | null)?.isError === true;
              answer(response, 200, {
                ok: true,
                text,
                isError,
                durationMs: Date.now() - startedAt,
              });
            } catch (error) {
              answer(response, 200, {
                ok: false,
                message: error instanceof Error ? error.message : String(error),
                durationMs: Date.now() - startedAt,
              });
            } finally {
              clearTimeout(stop);
            }
          })();
        });
      });
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
          });
        });
      } catch {
        return;
      }
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        return;
      }
      runner = { close: () => server.close() };
      (server as unknown as { unref?: () => void }).unref?.();
      state.runner = { port: address.port, token };
      schedule();
    };

    const identify = (toolName: string): { server: string; tool: string } | null => {      if (!toolName) return null;
      const direct = toolByEffectiveName.get(toolName);
      if (direct) return direct;
      for (const entry of serverNamespaces) {
        if (toolName.startsWith(`${entry.namespace}_`)) {
          return { server: entry.server, tool: toolName.slice(entry.namespace.length + 1) };
        }
      }
      return null;
    };

    // The hook carries the tool definition too; its namespace names the MCP
    // server even if the effective name was reshaped by another plugin.
    const identifyFromInfo = (info: unknown): { server: string; tool: string } | null => {
      const tool = info as { name?: unknown; options?: { namespace?: unknown } } | undefined;
      const namespace = tool?.options?.namespace;
      if (typeof namespace !== 'string' || typeof tool?.name !== 'string') return null;
      const entry = serverNamespaces.find((item) => item.namespace === namespace);
      return entry ? { server: entry.server, tool: tool.name } : null;
    };

    const ensureSession = (sessionId: string): void => {
      if (!sessionId || state.sessions[sessionId]) return;
      state.sessions[sessionId] = { updatedAt: Date.now() };
      void (async () => {
        try {
          const session = unwrap(await ctx.session.get({ sessionID: sessionId }));
          const title = session?.title;
          if (typeof title === 'string' && title) {
            const entry = state.sessions[sessionId];
            if (entry) entry.title = title;
            for (const call of state.calls) {
              if (call.sessionID === sessionId) call.sessionTitle = title;
            }
            schedule();
          }
        } catch {
          // A title is a nicety; the id still identifies the session.
        }
      })();
    };

    try {
      await ctx.tool.hook('execute.before', (event) => {
        if (stopped) return;
        const toolName = String(event.tool ?? '');
        const match = identify(toolName) ?? identifyFromInfo(event.info);
        if (!match) return;
        if (Date.now() - lastRefresh > 15_000) void refresh();
        const sessionId = String(event.sessionID ?? '');
        ensureSession(sessionId);
        state.calls.push({
          id: String(event.id ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`),
          sessionID: sessionId,
          sessionTitle: state.sessions[sessionId]?.title,
          server: match.server,
          tool: match.tool,
          startedAt: Date.now(),
          status: 'running',
          input: preview(event.input, 4000),
        });
        pruneCalls();
        schedule();
      });

      await ctx.tool.hook('execute.after', (event) => {
        if (stopped) return;
        const callId = String(event.id ?? '');
        const call = state.calls.find((item) => item.id === callId && item.status === 'running');
        if (!call) return;
        call.endedAt = Date.now();
        call.status = event.status === 'error' ? 'error' : 'completed';
        if (event.status === 'error') {
          const error = event.error as { message?: unknown } | string | undefined;
          const message = typeof error === 'string' ? error : String(error?.message ?? '');
          call.error = message.slice(0, 300);
        } else {
          const text = resultText(event.result);
          if (text) call.output = text.length > 2000 ? `${text.slice(0, 1999)}…` : text;
        }
        schedule();
      });
    } catch {
      // Hooks are the only capture path; without them the inventory alone still works.
    }

    await refresh();
    await startRunner();
    const interval = setInterval(() => {
      void refresh();
    }, REFRESH_MS);
    (interval as unknown as { unref?: () => void }).unref?.();

    return async () => {
      stopped = true;
      clearInterval(interval);
      if (timer) clearTimeout(timer);
      timer = null;
      state.stoppedAt = Date.now();
      delete state.runner;
      await writeNow();
      runner?.close();
    };
  },
};

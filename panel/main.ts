import { connectHost } from '@openchamber/sdk';
import {
  applyHostReady,
  mountBadge,
  mountBanner,
  mountButton,
  mountCheckbox,
  mountEmpty,
  mountSearchField,
  mountSelect,
  mountSpinner,
  mountSwitch,
  mountTabs,
  mountTextField,
} from '@openchamber/sdk/ui';

import type {
  ConfigEntry,
  ConfigPatch,
  ConfigResponse,
  Favorites,
  InventoryResponse,
  InventoryServer,
  McpToolInfo,
  UsageCall,
  UsageResponse,
  UsageSession,
} from '../shared/types';

type Tab = 'servers' | 'favorites' | 'usage';

interface SheetDraft {
  entry: ConfigEntry;
  url: string;
  command: string;
  environment: string;
  headers: string;
  disabled: boolean;
  codemode: boolean;
  saving: boolean;
  error: string;
}

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('MCP Console: missing #root');

let surfaceContext: Record<string, unknown> | null = null;
let currentDirectory: string | null = null;
let currentSessionId: string | null = null;
let currentSessionTitle = '';

let inventory: InventoryResponse | null = null;
let config: ConfigResponse | null = null;
let favorites: Favorites = { servers: [], tools: [] };
let usage: UsageResponse | null = null;
let loading = false;
let errorText = '';
let loadedOnce = false;
let loadKey = '';
let requestId = 0;

let activeTab: Tab = 'servers';
let query = '';
let expandedServers = new Set<string>();
let expandedSessions = new Set<string>();
let expandedCalls = new Set<string>();
let favoriteFilter: 'all' | 'servers' | 'tools' = 'all';
let sheet: SheetDraft | null = null;
let sheetOverlay: HTMLElement | null = null;

interface RunDraft {
  server: string;
  tool: string;
  description: string;
  schema: unknown;
  /** Form mode edits one control per schema property; raw mode edits the JSON text. */
  mode: 'form' | 'raw';
  /** The control state per field: text for strings/numbers, `true`/`false` for booleans. */
  values: Record<string, string | boolean>;
  /** Keys the schema does not describe, kept from a raw edit and sent as they are. */
  extras: Record<string, unknown>;
  raw: string;
  rawError: string;
  errors: Record<string, string>;
  running: boolean;
  error: string;
  result: string;
  isError: boolean;
  durationMs: number | null;
  startedAt: number;
  via: 'opencode' | 'direct' | null;
}

let runDraft: RunDraft | null = null;
let runOverlay: HTMLElement | null = null;

const toolKey = (server: string, tool: string): string => `${server}::${tool}`;
const splitToolKey = (key: string): { server: string; tool: string } => {
  const index = key.indexOf('::');
  return index < 0 ? { server: key, tool: '' } : { server: key.slice(0, index), tool: key.slice(index + 2) };
};

/* The service is a separate process on the other side of the host bridge, so a field can be
   missing after an update. Read every list through these, never off the wire object directly. */
const serversOf = (value: InventoryResponse | null): InventoryServer[] =>
  Array.isArray(value?.servers) ? value.servers : [];
const toolsOf = (value: InventoryResponse | null): McpToolInfo[] =>
  Array.isArray(value?.tools) ? value.tools : [];
const directoriesOf = (value: InventoryResponse | null): InventoryResponse['directories'] =>
  Array.isArray(value?.directories) ? value.directories : [];
const sessionsOf = (value: UsageResponse | null): UsageSession[] =>
  Array.isArray(value?.sessions) ? value.sessions : [];

const div = (className?: string, text?: string): HTMLDivElement => {
  const node = document.createElement('div');
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const statusTone = (status: string): 'success' | 'warning' | 'error' | 'muted' | 'info' => {
  if (status === 'connected') return 'success';
  if (status === 'pending' || status === 'needs_auth') return 'warning';
  if (status === 'failed') return 'error';
  return 'muted';
};

const statusLabel = (status: string): string => {
  if (status === 'connected') return 'connected';
  if (status === 'pending') return 'connecting';
  if (status === 'needs_auth') return 'needs sign-in';
  if (status === 'failed') return 'failed';
  if (status === 'disabled') return 'disabled';
  return 'unknown';
};

const relativeTime = (time: number): string => {
  if (!time) return '';
  const diff = Date.now() - time;
  if (diff < 45_000) return 'just now';
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
  return new Date(time).toLocaleDateString();
};

const clockTime = (time: number): string => {
  if (!time) return '';
  try {
    return new Date(time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
};

const formatDuration = (call: UsageCall): string => {
  if (call.status === 'running') return 'running';
  if (!call.endedAt) return '';
  const ms = call.endedAt - call.startedAt;
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
};

/**
 * The host hands back the service response body as the text it received, so JSON arrives as a
 * string. Parse it once here; a body that is not JSON would otherwise reach the views as text and
 * break them silently.
 */
const readBody = (raw: unknown): unknown => {
  if (typeof raw !== 'string') return raw;
  const text = raw.trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const service = async <T>(path: string, body?: unknown): Promise<T> => {
  const answer = await host.serviceRequest({
    method: body === undefined ? 'GET' : 'POST',
    path,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed = readBody(answer.body);
  if (answer.status >= 400) {
    const message =
      typeof parsed === 'string' ? parsed : (parsed as { message?: string } | null)?.message;
    throw new Error(message || `The service answered ${answer.status}.`);
  }
  if (typeof parsed === 'string') {
    throw new Error(`The service answered ${answer.status} with text instead of JSON.`);
  }
  return parsed as T;
};

const queryString = (extra?: Record<string, string>): string => {
  const params = new URLSearchParams();
  if (currentDirectory) params.set('directory', currentDirectory);
  for (const [key, value] of Object.entries(extra ?? {})) params.set(key, value);
  const text = params.toString();
  return text ? `?${text}` : '';
};

const favoritesOf = (value: Favorites | null): Favorites => ({
  servers: Array.isArray(value?.servers) ? value.servers : [],
  tools: Array.isArray(value?.tools) ? value.tools : [],
});

/** The first request of a session starts the service process; siblings can land before it
    listens, so a start-up failure is worth a few more tries before it reaches the user. */
const withRetry = async <T>(run: () => Promise<T>): Promise<T> => {
  const delays = [350, 900, 2000];
  let last: unknown = null;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      last = error;
      if (attempt < delays.length) {
        await new Promise((resolve) => window.setTimeout(resolve, delays[attempt]));
      }
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
};

const readAll = async (): Promise<[InventoryResponse, ConfigResponse, Favorites, UsageResponse]> =>
  Promise.all([
    service<InventoryResponse>(`/inventory${queryString()}`),
    service<ConfigResponse>(`/config${queryString()}`),
    service<Favorites>('/favorites'),
    service<UsageResponse>(`/usage${queryString()}`),
  ]);

const reload = async (): Promise<void> => {
  const id = ++requestId;
  loading = true;
  errorText = '';
  render();
  try {
    const [nextInventory, nextConfig, nextFavorites, nextUsage] = await withRetry(readAll);
    if (id !== requestId) return;
    inventory = nextInventory;
    config = Array.isArray(nextConfig?.entries) ? nextConfig : { ...nextConfig, entries: [] };
    favorites = favoritesOf(nextFavorites);
    usage = nextUsage;
    loading = false;
    loadedOnce = true;
    loadKey = currentKey();
  } catch (error) {
    if (id !== requestId) return;
    loading = false;
    errorText = error instanceof Error ? error.message : String(error);
  }
  render();
};

/** What a user can see change; a quiet poll repaints only when this moves, so selecting text holds. */
const usageSignature = (value: UsageResponse | null): string =>
  sessionsOf(value)
    .map((session) => `${session.sessionID}:${session.count}:${session.calls[0]?.id ?? ''}:${session.calls[0]?.status ?? ''}`)
    .join('|');

const pollUsage = async (): Promise<void> => {
  if (document.visibilityState !== 'visible' || !loadedOnce || !usage) return;
  if (activeTab !== 'usage' || sheet || runDraft) return;
  try {
    const next = await service<UsageResponse>(`/usage${queryString()}`);
    if (usageSignature(next) !== usageSignature(usage)) {
      usage = next;
      render();
    }
  } catch {
    // A missed poll is not worth a banner; the next one or a focus reload retries.
  }
};

const toggleFavorite = async (kind: 'server' | 'tool', key: string, value: boolean): Promise<void> => {
  try {
    favorites = favoritesOf(await service<Favorites>('/favorites', { kind, key, value }));
    render();
  } catch (error) {
    await host.toast({ kind: 'error', message: error instanceof Error ? error.message : 'Could not save the favorite.' });
  }
};

const isFavoriteServer = (name: string): boolean => favorites.servers.includes(name);
const isFavoriteTool = (key: string): boolean => favorites.tools.includes(key);

/* ------------------------------------------------------------------------- shell */

const tabItems = (): { id: string; label: string; count?: number }[] => [
  { id: 'servers', label: 'Servers', count: serversOf(inventory).length || undefined },
  {
    id: 'favorites',
    label: 'Favorites',
    count: favorites.servers.length + favorites.tools.length || undefined,
  },
  { id: 'usage', label: 'Usage', count: usage?.totals?.calls || undefined },
];

const mountTabsHere = (parent: HTMLElement): void => {
  mountTabs(parent, {
    items: tabItems(),
    activeId: activeTab,
    onChange: (next) => {
      activeTab = next as Tab;
      render();
      if (activeTab === 'usage') void reload();
    },
  });
};

/* Any live runtime means the plugin is writing; the servers belong to the runtime rather than to
   the folder the panel was opened from, so a single live snapshot is enough. */
const liveHere = (): boolean => {
  if (!inventory) return false;
  if (inventory.live === true) return true;
  return directoriesOf(inventory).some((item) => item.live);
};

const render = (): void => {
  try {
    draw();
  } catch (error) {
    root.replaceChildren();
    mountBanner(root, {
      tone: 'error',
      title: 'MCP Console could not draw its data',
      body: error instanceof Error ? error.message : String(error),
      action: { label: 'Try again', onClick: () => void reload() },
    });
  }
};

const draw = (): void => {
  const scroll = window.scrollY;
  root.replaceChildren();

  const summary = div('summary');
  const servers = serversOf(inventory);
  const connected = servers.filter((server) => server.status === 'connected').length;
  mountBadge(summary, { label: `${connected}/${servers.length} connected`, tone: connected > 0 ? 'success' : 'neutral' });
  mountBadge(summary, { label: `${toolsOf(inventory).length} tools`, tone: 'neutral' });
  mountBadge(summary, {
    label: liveHere() ? 'plugin running' : 'plugin idle',
    tone: liveHere() ? 'info' : 'warning',
  });
  if (inventory && inventory.instances > 1) {
    mountBadge(summary, { label: `${inventory.instances} runtimes`, tone: 'neutral' });
  }
  root.append(summary);

  if (errorText) {
    mountBanner(root, {
      tone: 'error',
      title: 'MCP Console could not reach its service',
      body: `${errorText} Turn the extension off and on in Settings → Extensions, then reopen the panel.`,
      action: { label: 'Try again', onClick: () => void reload() },
    });
  }

  if (!currentDirectory) {
    mountEmpty(root, {
      title: 'Open a project to see its MCP servers',
      body: 'MCP Console reads the MCP configuration and the calls of the project you are working in.',
    });
    return;
  }

  if (loading && !loadedOnce) {
    mountSpinner(root, { label: 'Reading MCP servers…' });
    return;
  }

  const tabsHost = div('tabs');
  mountTabsHere(tabsHost);
  root.append(tabsHost);

  if (activeTab === 'servers') renderServersTab();
  else if (activeTab === 'favorites') renderFavoritesTab();
  else renderUsageTab();

  const footer = div('app-subtitle faint');
  footer.style.marginTop = '10px';
  footer.textContent = 'Counts start when the extension is enabled. Data stays in ~/.openmcp-console.';
  root.append(footer);

  if (scroll > 0) window.scrollTo(0, scroll);
};

/* ------------------------------------------------------------------------ servers */

const serverDetail = (server: InventoryServer): string => {
  if (server.type === 'remote' && server.url) return server.url;
  if (server.command?.length) return server.command.join(' ');
  if (server.status === 'failed' || server.status === 'needs_auth') return server.error ?? statusLabel(server.status);
  return server.title ?? (server.type === 'local' ? 'local server' : 'remote server');
};

const toolRow = (tool: McpToolInfo): HTMLElement => {
  const row = div('tool');
  const main = div('tool-main');
  const name = div('tool-name');
  const label = document.createElement('span');
  label.textContent = tool.name;
  name.append(label);
  if (tool.codemode === false) {
    const tag = document.createElement('span');
    tag.className = 'muted faint';
    tag.textContent = 'direct';
    name.append(tag);
  }
  main.append(name);
  if (tool.description) main.append(div('tool-desc', tool.description));
  row.append(main);

  const actions = div('tool-actions');
  const key = toolKey(tool.server, tool.name);
  mountButton(actions, {
    label: '▶',
    variant: 'ghost',
    size: 'xs',
    onClick: () => openRun(tool),
  });
  mountButton(actions, {
    label: isFavoriteTool(key) ? '★' : '☆',
    variant: 'ghost',
    size: 'xs',
    onClick: () => void toggleFavorite('tool', key, !isFavoriteTool(key)),
  });
  row.append(actions);
  return row;
};

const serverCard = (server: InventoryServer): HTMLElement => {
  const card = div('card');
  const head = div('card-head');
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.dataset.tone = statusTone(server.status);

  const main = div('card-main');
  const title = div('card-title');
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = server.name;
  title.append(name);
  main.append(title, div('card-detail', serverDetail(server)));
  main.style.cursor = server.toolCount > 0 ? 'pointer' : 'default';
  main.addEventListener('click', () => {
    if (expandedServers.has(server.name)) expandedServers.delete(server.name);
    else expandedServers.add(server.name);
    render();
  });

  const actions = div('card-actions');
  mountButton(actions, {
    label: isFavoriteServer(server.name) ? '★' : '☆',
    variant: 'ghost',
    size: 'xs',
    onClick: () => void toggleFavorite('server', server.name, !isFavoriteServer(server.name)),
  });
  const entry = (config?.entries ?? []).find((item) => item.name === server.name);
  if (entry) {
    mountButton(actions, {
      label: '✎',
      variant: 'ghost',
      size: 'xs',
      onClick: () => openSheet(entry),
    });
  } else {
    mountButton(actions, {
      label: '✎',
      variant: 'ghost',
      size: 'xs',
      disabled: true,
      onClick: () => undefined,
    });
  }
  head.append(dot, main, actions);
  card.append(head);

  if (server.status === 'failed' || server.status === 'needs_auth') {
    const note = div('card-detail');
    note.style.padding = '0 10px 9px 27px';
    note.style.color = 'var(--oc-error)';
    note.textContent = server.error ?? statusLabel(server.status);
    card.append(note);
  }

  if (expandedServers.has(server.name)) {
    const tools = toolsOf(inventory).filter((tool) => tool.server === server.name);
    const list = div('tools');
    if (tools.length === 0) {
      list.append(div('tool-desc', 'No tools reported yet. A pending server lists its tools once it connects.'));
    } else {
      for (const tool of tools) list.append(toolRow(tool));
    }
    card.append(list);
  }
  return card;
};

const renderServersTab = (): void => {
  if (!inventory) return;
  const servers = serversOf(inventory);
  if (servers.length === 0) {
    mountEmpty(root, {
      title: 'No MCP servers configured',
      body: 'Add servers under mcp.servers in your OpenCode config. They appear here as soon as OpenCode loads them.',
    });
    return;
  }

  const filterRow = div('filter-row');
  const filterHost = div();
  const filters = document.createElement('div');
  filters.className = 'summary';
  const activeCount = servers.filter((server) => server.status !== 'disabled').length;
  mountBadge(filters, { label: `${activeCount} active`, tone: 'neutral' });
  filterRow.append(filterHost, filters);
  root.append(filterRow);

  const list = div('servers-list');
  root.append(list);

  mountSearchField(filterHost, {
    value: query,
    placeholder: 'Filter servers and tools',
    onChange: (value) => {
      query = value;
      drawServerCards(list);
    },
  });
  drawServerCards(list);
};

const drawServerCards = (list: HTMLElement): void => {
  list.replaceChildren();
  const needle = query.trim().toLowerCase();
  const servers = serversOf(inventory).filter((server) => {
    if (!needle) return true;
    if (server.name.toLowerCase().includes(needle)) return true;
    if ((server.title ?? '').toLowerCase().includes(needle)) return true;
    if (serverDetail(server).toLowerCase().includes(needle)) return true;
    return toolsOf(inventory).some(
      (tool) => tool.server === server.name && (tool.name.toLowerCase().includes(needle) || (tool.description ?? '').toLowerCase().includes(needle)),
    );
  });

  if (servers.length === 0) {
    list.append(div('muted', `No server matches “${query}”.`));
    return;
  }
  for (const server of servers) list.append(serverCard(server));
};

/* ---------------------------------------------------------------------- favorites */

const renderFavoritesTab = (): void => {
  const total = favorites.servers.length + favorites.tools.length;
  if (total === 0) {
    mountEmpty(root, {
      title: 'No favorites yet',
      body: 'Use the star on a server or a tool on the Servers tab to keep it here.',
      action: { label: 'Go to Servers', onClick: () => { activeTab = 'servers'; render(); } },
    });
    return;
  }

  const row = div('filter-row');
  mountButton(row, {
    label: 'All',
    variant: favoriteFilter === 'all' ? 'default' : 'outline',
    size: 'sm',
    onClick: () => { favoriteFilter = 'all'; render(); },
  });
  mountButton(row, {
    label: `Servers (${favorites.servers.length})`,
    variant: favoriteFilter === 'servers' ? 'default' : 'outline',
    size: 'sm',
    onClick: () => { favoriteFilter = 'servers'; render(); },
  });
  mountButton(row, {
    label: `Tools (${favorites.tools.length})`,
    variant: favoriteFilter === 'tools' ? 'default' : 'outline',
    size: 'sm',
    onClick: () => { favoriteFilter = 'tools'; render(); },
  });
  root.append(row);

  const list = div('servers-list');
  root.append(list);

  if (favoriteFilter !== 'tools' && favorites.servers.length > 0) {
    list.append(div('section-label', 'Servers'));
    for (const name of favorites.servers) {
      const server = serversOf(inventory).find((item) => item.name === name);
      if (server) {
        list.append(serverCard(server));
      } else {
        const card = div('card');
        const head = div('card-head');
        const main = div('card-main');
        main.append(div('card-title', name), div('card-detail', 'Not configured in this project'));
        head.append(main);
        const actions = div('card-actions');
        mountButton(actions, {
          label: '★',
          variant: 'ghost',
          size: 'xs',
          onClick: () => void toggleFavorite('server', name, false),
        });
        head.append(actions);
        card.append(head);
        list.append(card);
      }
    }
  }

  if (favoriteFilter !== 'servers' && favorites.tools.length > 0) {
    list.append(div('section-label', 'Tools'));
    for (const key of favorites.tools) {
      const parsed = splitToolKey(key);
      const tool = toolsOf(inventory).find((item) => item.server === parsed.server && item.name === parsed.tool);
      if (tool) {
        list.append(toolRow(tool));
      } else {
        const rowEl = div('tool');
        const main = div('tool-main');
        const name = div('tool-name');
        name.append(document.createTextNode(parsed.tool || key));
        main.append(name, div('tool-desc', `${parsed.server} · not loaded right now`));
        rowEl.append(main);
        const actions = div('tool-actions');
        mountButton(actions, {
          label: '★',
          variant: 'ghost',
          size: 'xs',
          onClick: () => void toggleFavorite('tool', key, false),
        });
        rowEl.append(actions);
        list.append(rowEl);
      }
    }
  }
};

/* -------------------------------------------------------------------------- usage */

const COPY_LIMIT = 32_000;

const copyText = async (text: string, label: string): Promise<void> => {
  const clipped = text.length > COPY_LIMIT;
  try {
    await host.writeClipboard(clipped ? text.slice(0, COPY_LIMIT) : text);
    await host.toast({
      kind: 'success',
      message: clipped ? `${label} copied (first 32,000 characters).` : `${label} copied.`,
    });
  } catch {
    await host.toast({ kind: 'error', message: 'The clipboard refused the copy.' }).catch(() => undefined);
  }
};

const callRow = (call: UsageCall): HTMLElement => {
  const row = div('call');
  row.id = `call-${call.id}`;
  const expanded = expandedCalls.has(call.id);
  const expandable = Boolean(call.input || call.output || call.error);

  const head = div('call-head');
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.dataset.tone = call.status === 'error' ? 'error' : call.status === 'running' ? 'warning' : 'success';

  const main = div('call-main');
  const tool = div('call-tool');
  tool.textContent = call.tool;
  const server = document.createElement('span');
  server.className = 'muted';
  server.textContent = ` · ${call.server}`;
  tool.append(server);
  const meta = div('call-meta');
  meta.textContent = [clockTime(call.startedAt), formatDuration(call)].filter(Boolean).join(' · ');
  main.append(tool, meta);

  const chevron = document.createElement('span');
  chevron.className = 'call-chevron';
  chevron.textContent = expanded ? '▾' : '▸';
  chevron.hidden = !expandable;
  head.append(dot, main, chevron);
  if (expandable) {
    head.classList.add('clickable');
    head.addEventListener('click', () => {
      if (expandedCalls.has(call.id)) expandedCalls.delete(call.id);
      else expandedCalls.add(call.id);
      render();
    });
  }
  row.append(head);

  // The body sits outside the toggle: a drag-selection over arguments or a result must not collapse
  // the call. Text stays selectable and each block carries its own Copy.
  const body = div('call-body-wrap');
  if (call.error) {
    body.append(labeledText('error', call.error, 'call-args call-error'));
  } else if (expanded) {
    if (call.input) body.append(labeledText('arguments', call.input, 'call-args'));
    if (call.output) body.append(labeledText('result', call.output, 'call-result'));
    if (!call.input && !call.output) body.append(div('call-meta', 'No arguments or result recorded.'));
  } else {
    if (call.input) {
      const input = div('call-input');
      input.textContent = call.input;
      input.title = call.input;
      body.append(input);
    }
    if (call.output) {
      const output = div('call-output');
      output.textContent = call.output;
      output.title = call.output;
      body.append(output);
    }
  }
  if (expanded) {
    const actions = div('call-actions');
    mountButton(actions, {
      label: 'Run again',
      variant: 'outline',
      size: 'xs',
      onClick: () => replayCall(call),
    });
    body.append(actions);
  }
  row.append(body);
  return row;
};

/** Results are usually JSON; show them indented so a long one can be read. */
const pretty = (text: string): string => {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return text;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return text;
  }
};

const labeledText = (label: string, text: string, className: string): HTMLElement => {
  const box = div(className);
  const head = div('call-label-row');
  head.append(div('call-label', label));
  mountButton(head, {
    label: 'Copy',
    variant: 'ghost',
    size: 'xs',
    onClick: () => void copyText(text, label),
  });
  box.append(head, div('call-body', pretty(text)));
  return box;
};

const usageSessionCard = (session: UsageSession): HTMLElement => {
  const card = div('card session-card');
  const head = div('card-head clickable');
  const main = div('card-main');
  const title = div('card-title');
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = session.title || session.sessionID;
  title.append(name);
  if (session.sessionID === currentSessionId) {
    const badge = document.createElement('span');
    badge.className = 'muted faint';
    badge.style.fontSize = '0.68rem';
    badge.textContent = 'current';
    title.append(badge);
  }
  const summary = div('card-detail');
  summary.textContent = [
    `${session.count} ${session.count === 1 ? 'call' : 'calls'}`,
    session.errorCount ? `${session.errorCount} failed` : '',
    session.lastAt ? relativeTime(session.lastAt) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  main.append(title, summary);
  head.append(main);

  const expanded = expandedSessions.has(session.sessionID);
  const chevron = div('muted');
  chevron.textContent = expanded ? '▾' : '▸';
  head.append(chevron);
  head.addEventListener('click', () => {
    if (expanded) expandedSessions.delete(session.sessionID);
    else expandedSessions.add(session.sessionID);
    render();
  });
  card.append(head);

  if (expanded) {
    const calls = div('calls');
    for (const call of session.calls) calls.append(callRow(call));
    card.append(calls);
  }
  return card;
};

const renderUsageTab = (): void => {
  if (!usage) return;
  const sessions = sessionsOf(usage);
  if (sessions.length === 0) {
    mountEmpty(root, {
      title: 'No MCP calls recorded yet',
      body: 'Tool calls appear here as agents use MCP tools. Counting starts when the extension is enabled; earlier calls are not backfilled.',
    });
    return;
  }

  const totals = usage.totals ?? { calls: 0, sessions: 0, errors: 0 };
  const summary = div('summary');
  mountBadge(summary, { label: `${totals.calls} calls`, tone: 'neutral' });
  mountBadge(summary, { label: `${totals.sessions} sessions`, tone: 'neutral' });
  if (totals.errors > 0) mountBadge(summary, { label: `${totals.errors} failed`, tone: 'error' });
  root.append(summary);

  const sorted = [...sessions].sort((left, right) => {
    if (left.sessionID === currentSessionId) return -1;
    if (right.sessionID === currentSessionId) return 1;
    return right.lastAt - left.lastAt;
  });

  const list = div('servers-list');
  for (const session of sorted) list.append(usageSessionCard(session));
  root.append(list);
};

/* --------------------------------------------------------------------------- sheet */

const linesOf = (value?: Record<string, string>): string =>
  value
    ? Object.entries(value)
        .map(([key, entry]) => `${key}=${entry}`)
        .join('\n')
    : '';

const parseLines = (text: string): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index < 1) continue;
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (key) result[key] = value;
  }
  return result;
};

const closeSheet = (): void => {
  sheet = null;
  sheetOverlay?.remove();
  sheetOverlay = null;
};

const openSheet = (entry: ConfigEntry): void => {
  sheet = {
    entry,
    url: entry.url ?? '',
    command: (entry.command ?? []).join('\n'),
    environment: linesOf(entry.environment),
    headers: linesOf(entry.headers),
    disabled: entry.disabled === true,
    codemode: entry.codemode !== false,
    saving: false,
    error: '',
  };
  renderSheet();
};

const renderSheet = (): void => {
  sheetOverlay?.remove();
  sheetOverlay = null;
  if (!sheet) return;

  const overlay = div('sheet-overlay');
  const panel = document.createElement('div');
  panel.className = 'sheet';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');

  const head = div('sheet-head');
  const heading = document.createElement('h2');
  heading.textContent = `Edit ${sheet.entry.name}`;
  head.append(heading);
  mountButton(head, { label: 'Cancel', variant: 'ghost', size: 'sm', onClick: closeSheet });
  panel.append(head);

  const note = div('sheet-note');
  note.textContent = `Writes ${sheet.entry.file}. A .mcp-console.bak copy stays beside it, and OpenCode reloads the server when the file changes.`;
  panel.append(note);

  if (sheet.error) {
    mountBanner(panel, { tone: 'error', title: 'Could not save', body: sheet.error });
  }

  const grid = div('sheet-grid');
  panel.append(grid);

  if (sheet.entry.type === 'remote') {
    mountTextField(grid, {
      label: 'URL',
      value: sheet.url,
      placeholder: 'https://mcp.example.com',
      mono: true,
      onChange: (value) => { if (sheet) sheet.url = value; },
    });
  } else {
    mountTextField(grid, {
      label: 'Command',
      helper: 'One argument per line, starting with the program.',
      value: sheet.command,
      multiline: true,
      rows: 3,
      mono: true,
      onChange: (value) => { if (sheet) sheet.command = value; },
    });
    mountTextField(grid, {
      label: 'Environment',
      helper: 'One KEY=VALUE per line. Use {env:NAME} for secrets.',
      value: sheet.environment,
      multiline: true,
      rows: 3,
      mono: true,
      onChange: (value) => { if (sheet) sheet.environment = value; },
    });
  }

  if (sheet.entry.type === 'remote') {
    mountTextField(grid, {
      label: 'Headers',
      helper: 'One KEY=VALUE per line. Use {env:NAME} for secrets.',
      value: sheet.headers,
      multiline: true,
      rows: 3,
      mono: true,
      onChange: (value) => { if (sheet) sheet.headers = value; },
    });
  }

  mountSwitch(grid, {
    label: 'Disabled',
    description: 'Keeps the entry but disconnects the server.',
    checked: sheet.disabled,
    onChange: (checked) => { if (sheet) sheet.disabled = checked; },
  });
  mountSwitch(grid, {
    label: 'Code Mode',
    description: 'Off exposes the tools directly to the model.',
    checked: sheet.codemode,
    onChange: (checked) => { if (sheet) sheet.codemode = checked; },
  });

  const foot = div('sheet-foot');
  if (sheet.entry.type === 'remote' && sheet.entry.authed) {
    const authNote = div('sheet-note');
    authNote.textContent = 'This server signs in through OAuth. Use Settings → MCP to sign in again or disconnect.';
    foot.append(authNote);
  }
  const saveHost = div();
  mountButton(saveHost, {
    label: sheet.saving ? 'Saving…' : 'Save',
    variant: 'default',
    size: 'sm',
    disabled: sheet.saving,
    onClick: () => void saveSheet(),
  });
  foot.append(saveHost);
  panel.append(foot);

  overlay.append(panel);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closeSheet();
  });
  document.body.append(overlay);
  sheetOverlay = overlay;

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      window.removeEventListener('keydown', onKey);
      closeSheet();
    }
  };
  window.addEventListener('keydown', onKey, { once: true });
  window.setTimeout(() => {
    const input = panel.querySelector<HTMLInputElement>('input, textarea');
    input?.focus();
  }, 30);
};

const saveSheet = async (): Promise<void> => {
  if (!sheet) return;
  const draft = sheet;
  draft.saving = true;
  draft.error = '';
  renderSheet();
  const patch: ConfigPatch = {
    disabled: draft.disabled,
    codemode: draft.codemode,
  };
  if (draft.entry.type === 'remote') {
    patch.url = draft.url.trim();
    patch.headers = parseLines(draft.headers);
  } else {
    patch.command = draft.command
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    patch.environment = parseLines(draft.environment);
  }

  try {
    await service<{ ok: true }>('/config/server', {
      directory: currentDirectory,
      server: draft.entry.name,
      file: draft.entry.file,
      revision: draft.entry.revision,
      patch,
    });
    closeSheet();
    await host.toast({ kind: 'success', message: `${draft.entry.name} saved.` });
    await reload();
  } catch (error) {
    if (!sheet) return;
    sheet.saving = false;
    sheet.error = error instanceof Error ? error.message : 'Could not save the server.';
    renderSheet();
  }
};

/* ---------------------------------------------------------------------- run a tool */

type FieldKind = 'string' | 'number' | 'boolean' | 'enum' | 'string-array' | 'json';

interface SchemaField {
  name: string;
  kind: FieldKind;
  /** The schema type, for the JSON placeholder and the numeric step. */
  type: string;
  description: string;
  required: boolean;
  hasDefault: boolean;
  defaultValue: unknown;
  /** Enum values keep their real type; the control only tracks the option id. */
  options: { id: string; label: string; value: unknown }[];
  integer: boolean;
}

const schemaField = (name: string, property: Record<string, unknown>, required: boolean): SchemaField => {
  const rawType = property.type;
  const type = Array.isArray(rawType)
    ? rawType.find((item) => typeof item === 'string' && item !== 'null') ?? 'any'
    : typeof rawType === 'string'
      ? rawType
      : 'any';
  const enumValues = Array.isArray(property.enum) ? property.enum : [];
  const items = property.items as Record<string, unknown> | undefined;
  let kind: FieldKind = 'string';
  if (enumValues.length > 0) kind = 'enum';
  else if (type === 'boolean') kind = 'boolean';
  else if (type === 'number' || type === 'integer') kind = 'number';
  else if (type === 'array' && items?.type === 'string') kind = 'string-array';
  else if (type !== 'string') kind = 'json';
  return {
    name,
    kind,
    type: typeof type === 'string' ? type : 'any',
    description: typeof property.description === 'string' ? property.description : '',
    required,
    hasDefault: property.default !== undefined,
    defaultValue: property.default,
    options: enumValues.map((value, index) => ({ id: String(index), label: String(value), value })),
    integer: type === 'integer',
  };
};

const schemaFields = (schema: unknown): SchemaField[] => {
  const value = schema as { properties?: Record<string, unknown>; required?: unknown } | null;
  if (!value?.properties || typeof value.properties !== 'object') return [];
  const required = Array.isArray(value.required) ? value.required.map(String) : [];
  return Object.entries(value.properties).map(([name, property]) =>
    schemaField(name, (property ?? {}) as Record<string, unknown>, required.includes(name)),
  );
};

/** What a field's control shows for a value that came from the schema default or from raw JSON. */
const controlFor = (field: SchemaField, value: unknown): string | boolean => {
  if (value === undefined || value === null) return field.kind === 'boolean' ? false : '';
  switch (field.kind) {
    case 'boolean':
      return value === true;
    case 'enum': {
      const match = field.options.find(
        (option) => option.value === value || String(option.value) === String(value),
      );
      return match?.id ?? '';
    }
    case 'number':
      return typeof value === 'number' || typeof value === 'string' ? String(value) : '';
    case 'string-array':
      return Array.isArray(value) ? value.map((item) => String(item)).join('\n') : '';
    case 'json':
      try {
        return JSON.stringify(value, null, 2);
      } catch {
        return '';
      }
    default:
      return typeof value === 'string' ? value : String(value);
  }
};

const initialValues = (fields: SchemaField[]): Record<string, string | boolean> => {
  const values: Record<string, string | boolean> = {};
  for (const field of fields) values[field.name] = controlFor(field, field.hasDefault ? field.defaultValue : undefined);
  return values;
};

/**
 * Turn the controls into the argument object the tool expects, and say which fields block the
 * call. An optional field nobody touched stays out of the payload instead of arriving as "" or
 * false, which several MCP servers treat as a real value.
 */
const collectArgs = (draft: RunDraft): { args: Record<string, unknown>; errors: Record<string, string> } => {
  const args: Record<string, unknown> = { ...draft.extras };
  const errors: Record<string, string> = {};
  for (const field of schemaFields(draft.schema)) {
    const control = draft.values[field.name];
    let missing = false;
    let invalid = '';
    let value: unknown;
    switch (field.kind) {
      case 'boolean': {
        const checked = control === true;
        if (checked || field.required || (field.hasDefault && field.defaultValue === true)) {
          args[field.name] = checked;
        }
        break;
      }
      case 'number': {
        const text = typeof control === 'string' ? control.trim() : '';
        if (!text) missing = true;
        else {
          const parsed = Number(text);
          if (!Number.isFinite(parsed)) invalid = 'Enter a number.';
          else if (field.integer && !Number.isInteger(parsed)) invalid = 'Enter a whole number.';
          else value = parsed;
        }
        break;
      }
      case 'enum': {
        const id = typeof control === 'string' ? control : '';
        const option = field.options.find((item) => item.id === id);
        if (!option) missing = true;
        else value = option.value;
        break;
      }
      case 'string-array': {
        const lines = (typeof control === 'string' ? control : '')
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean);
        if (lines.length === 0) missing = true;
        else value = lines;
        break;
      }
      case 'json': {
        const text = typeof control === 'string' ? control.trim() : '';
        if (!text) missing = true;
        else {
          try {
            value = JSON.parse(text);
          } catch {
            invalid = 'Not valid JSON.';
          }
        }
        break;
      }
      default: {
        const text = typeof control === 'string' ? control : '';
        if (!text.trim()) missing = true;
        else value = text;
        break;
      }
    }
    if (invalid) errors[field.name] = invalid;
    else if (missing) {
      if (field.required) errors[field.name] = 'Required.';
    } else if (value !== undefined) {
      args[field.name] = value;
    }
  }
  return { args, errors };
};

const closeRun = (): void => {
  runDraft = null;
  runOverlay?.remove();
  runOverlay = null;
};

interface RunSeed {
  /** Arguments to prefill the form with, for a replay of a recorded call. */
  args?: Record<string, unknown>;
  /** Start in the JSON editor with this text, when the schema is unknown or the arguments are partial. */
  raw?: string;
}

const openRun = (tool: McpToolInfo, seed?: RunSeed): void => {
  const fields = schemaFields(tool.inputSchema);
  const values = initialValues(fields);
  const extras: Record<string, unknown> = {};
  if (seed?.args) {
    for (const field of fields) {
      if (seed.args[field.name] !== undefined) values[field.name] = controlFor(field, seed.args[field.name]);
    }
    for (const [key, value] of Object.entries(seed.args)) {
      if (!fields.some((field) => field.name === key)) extras[key] = value;
    }
  }
  runDraft = {
    server: tool.server,
    tool: tool.name,
    description: tool.description ?? '',
    schema: tool.inputSchema,
    mode: seed?.raw !== undefined ? 'raw' : 'form',
    values,
    extras,
    raw: seed?.raw ?? '',
    rawError: '',
    errors: {},
    running: false,
    error: '',
    result: '',
    isError: false,
    durationMs: null,
    startedAt: 0,
    via: null,
  };
  renderRun();
};

/**
 * A call from Usage reopens in the Run sheet. The tool's current schema fills the form; when the
 * tool is gone from the registry, or its recorded arguments were shortened, the JSON editor carries
 * whatever was kept so the call can still be made.
 */
const replayCall = (call: UsageCall): void => {
  const tool = toolsOf(inventory).find((item) => item.server === call.server && item.name === call.tool);
  const text = (call.input ?? '').trim();
  let args: Record<string, unknown> | null = null;
  try {
    const parsed = text ? JSON.parse(text) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
  } catch {
    args = null;
  }

  const fields = tool ? schemaFields(tool.inputSchema) : [];
  if (tool && args && (fields.length > 0 || Object.keys(args).length === 0)) {
    openRun(tool, { args });
    return;
  }
  const fallback: McpToolInfo = tool ?? {
    server: call.server,
    name: call.tool,
    id: call.toolID ?? `${call.server}_${call.tool}`,
    codemode: true,
    description: '',
  };
  openRun(fallback, { raw: args ? JSON.stringify(args, null, 2) : text || '{}' });
};

/** One control per schema property, in the order the schema lists them. */
const mountRunField = (host: HTMLElement, draft: RunDraft, field: SchemaField): HTMLElement => {
  const box = div('run-field');
  box.dataset.field = field.name;
  box.dataset.required = field.required ? 'true' : 'false';
  const error = draft.errors[field.name] ?? '';
  const control = draft.values[field.name];
  host.append(box);

  if (field.kind === 'boolean') {
    mountCheckbox(box, {
      label: field.name,
      description: field.description || undefined,
      checked: control === true,
      onChange: (checked) => {
        if (runDraft !== draft) return;
        draft.values[field.name] = checked;
      },
    });
    return box;
  }

  if (field.kind === 'enum') {
    box.dataset.invalid = error ? 'true' : 'false';
    let errorNote: HTMLElement | null = null;
    mountSelect(box, {
      label: field.name,
      value: typeof control === 'string' && control ? control : null,
      placeholder: 'Choose…',
      options: field.options.map((option) => ({ id: option.id, label: option.label })),
      onChange: (id) => {
        if (runDraft !== draft) return;
        draft.values[field.name] = id;
        delete draft.errors[field.name];
        box.dataset.invalid = 'false';
        errorNote?.remove();
        errorNote = null;
      },
    });
    const caption = box.querySelector('.oc-sdk-field-label');
    if (field.description && caption) caption.after(div('run-desc', field.description));
    if (error) {
      errorNote = div('run-error', error);
      box.append(errorNote);
    }
    return box;
  }

  const multiline = field.kind === 'string-array' || field.kind === 'json';
  mountTextField(box, {
    label: field.name,
    value: typeof control === 'string' ? control : '',
    multiline,
    rows: field.kind === 'string-array' ? 3 : 4,
    mono: field.kind === 'json',
    placeholder:
      field.kind === 'json'
        ? field.type === 'array'
          ? '[]'
          : '{}'
        : field.kind === 'string-array'
          ? 'One per line'
          : undefined,
    error: error || undefined,
    onChange: (text) => {
      if (runDraft !== draft) return;
      draft.values[field.name] = text;
      if (!draft.errors[field.name]) return;
      delete draft.errors[field.name];
      // Clear the note without repainting through the handle: a repaint resets the input type,
      // which would take the steppers off a number field mid-edit.
      const label = box.querySelector<HTMLElement>('.oc-sdk-field');
      const note = box.querySelector<HTMLElement>('.oc-sdk-field-note');
      if (label) label.dataset.invalid = 'false';
      if (note) note.hidden = true;
    },
  });
  if (field.kind === 'number') {
    const input = box.querySelector<HTMLInputElement>('input.oc-sdk-input');
    if (input) {
      input.type = 'number';
      input.step = field.integer ? '1' : 'any';
      input.value = typeof control === 'string' ? control : '';
    }
  }
  const caption = box.querySelector('.oc-sdk-field-label');
  if (field.description && caption) caption.after(div('run-desc', field.description));
  return box;
};

const switchRunMode = (raw: boolean): void => {
  const draft = runDraft;
  if (!draft || raw === (draft.mode === 'raw')) return;
  if (raw) {
    draft.raw = JSON.stringify(collectArgs(draft).args, null, 2);
    draft.rawError = '';
    draft.errors = {};
    draft.mode = 'raw';
    renderRun();
    return;
  }

  let parsed: unknown = {};
  try {
    parsed = draft.raw.trim() ? JSON.parse(draft.raw) : {};
  } catch {
    draft.rawError = 'The arguments are not valid JSON.';
    renderRun();
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    draft.rawError = 'The arguments must be a JSON object, like { "query": "text" }.';
    renderRun();
    return;
  }
  const fields = schemaFields(draft.schema);
  const record = parsed as Record<string, unknown>;
  const values = initialValues(fields);
  for (const field of fields) {
    if (record[field.name] !== undefined) values[field.name] = controlFor(field, record[field.name]);
  }
  const extras: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (!fields.some((field) => field.name === key)) extras[key] = entry;
  }
  draft.values = values;
  draft.extras = extras;
  draft.errors = {};
  draft.rawError = '';
  draft.mode = 'form';
  renderRun();
};

const renderRun = (): void => {
  runOverlay?.remove();
  runOverlay = null;
  const draft = runDraft;
  if (!draft) return;

  const overlay = div('sheet-overlay');
  const panel = document.createElement('div');
  panel.className = 'sheet';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');

  const head = div('sheet-head');
  const titleBox = div('run-title');
  const heading = document.createElement('h2');
  heading.textContent = draft.tool;
  titleBox.append(heading, div('run-server', draft.server));
  head.append(titleBox);
  mountButton(head, { label: 'Close', variant: 'ghost', size: 'sm', onClick: closeRun });
  panel.append(head);

  if (draft.description) panel.append(div('sheet-note', draft.description));

  const fields = schemaFields(draft.schema);

  const modeRow = div('run-mode');
  modeRow.append(div('run-mode-label', 'Arguments'), div('spacer'));
  const modeHost = div();
  mountSwitch(modeHost, {
    label: 'Edit as JSON',
    checked: draft.mode === 'raw',
    onChange: (checked) => switchRunMode(checked),
  });
  modeRow.append(modeHost);
  panel.append(modeRow);

  if (draft.mode === 'raw') {
    const argsHost = div('run-args');
    const label = document.createElement('label');
    label.className = 'run-label';
    label.textContent = 'Arguments (JSON)';
    const area = document.createElement('textarea');
    area.className = 'run-area mono';
    area.rows = Math.min(12, Math.max(5, draft.raw.split('\n').length));
    area.value = draft.raw;
    area.spellcheck = false;
    area.addEventListener('input', () => {
      if (runDraft === draft) draft.raw = area.value;
    });
    label.append(area);
    argsHost.append(label);
    if (draft.rawError) argsHost.append(div('run-error', draft.rawError));
    panel.append(argsHost);
  } else if (fields.length === 0) {
    panel.append(div('sheet-note', 'This tool takes no arguments.'));
  } else {
    const form = div('run-form');
    let firstInvalid: HTMLElement | null = null;
    for (const field of fields) {
      const box = mountRunField(form, draft, field);
      if (!firstInvalid && draft.errors[field.name]) firstInvalid = box;
    }
    panel.append(form);

    const extraKeys = Object.keys(draft.extras);
    if (extraKeys.length > 0) {
      const extra = div('run-extras');
      extra.append(div('run-extras-text', `Also sending from JSON: ${extraKeys.join(', ')}`));
      const removeHost = div();
      mountButton(removeHost, {
        label: 'Remove',
        variant: 'ghost',
        size: 'xs',
        onClick: () => {
          draft.extras = {};
          renderRun();
        },
      });
      extra.append(removeHost);
      panel.append(extra);
    }

    if (firstInvalid) {
      const focusable = firstInvalid.querySelector<HTMLElement>('input, textarea, .oc-sdk-trigger');
      window.setTimeout(() => focusable?.focus(), 0);
    }
  }

  if (draft.error) {
    mountBanner(panel, { tone: 'error', title: 'The call did not go through', body: draft.error });
  }

  if (draft.result) {
    const result = div('run-result');
    const title = div('run-result-head');
    const tone = document.createElement('span');
    tone.className = 'run-result-tone';
    tone.dataset.tone = draft.isError ? 'error' : 'success';
    tone.textContent = draft.isError ? 'tool reported an error' : 'ok';
    const meta = document.createElement('span');
    meta.className = 'muted';
    meta.textContent = [
      draft.durationMs !== null ? `${draft.durationMs} ms` : '',
      draft.via === 'opencode' ? 'via OpenCode' : draft.via === 'direct' ? 'direct connection' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    title.append(tone, meta, div('spacer'));
    mountButton(title, {
      label: 'Copy',
      variant: 'ghost',
      size: 'xs',
      onClick: () => void copyText(draft.result, 'result'),
    });
    result.append(title, div('run-result-body mono', draft.result));
    panel.append(result);
  }

  const foot = div('sheet-foot');
  const footNote = div('sheet-note');
  footNote.textContent =
    'Runs as you through the live OpenCode runtime, so it shares the agent’s connection; the service starts the server itself only when no runtime is loaded. Either way it appears under Usage.';
  foot.append(footNote);
  const runHost = div();
  mountButton(runHost, {
    label: draft.running ? 'Running…' : 'Run',
    variant: 'default',
    size: 'sm',
    disabled: draft.running,
    onClick: () => void executeRun(),
  });
  foot.append(runHost);
  panel.append(foot);

  overlay.append(panel);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) closeRun();
  });
  document.body.append(overlay);
  runOverlay = overlay;

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      window.removeEventListener('keydown', onKey);
      closeRun();
    }
  };
  window.addEventListener('keydown', onKey, { once: true });
};

const executeRun = async (): Promise<void> => {
  const draft = runDraft;
  if (!draft || draft.running) return;
  let args: Record<string, unknown> = {};
  if (draft.mode === 'raw') {
    let parsed: unknown;
    try {
      parsed = draft.raw.trim() ? JSON.parse(draft.raw) : {};
    } catch {
      draft.error = 'The arguments are not valid JSON.';
      renderRun();
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      draft.error = 'The arguments must be a JSON object, like { "query": "text" }.';
      renderRun();
      return;
    }
    args = parsed as Record<string, unknown>;
  } else {
    const collected = collectArgs(draft);
    if (Object.keys(collected.errors).length > 0) {
      draft.errors = collected.errors;
      draft.error = '';
      renderRun();
      return;
    }
    args = collected.args;
  }
  draft.errors = {};

  draft.running = true;
  draft.error = '';
  draft.result = '';
  draft.via = null;
  draft.startedAt = Date.now();
  renderRun();
  try {
    const answer = await service<{
      ok: boolean;
      text: string;
      isError: boolean;
      durationMs: number;
      via?: 'opencode' | 'direct';
    }>('/tools/call', {
      directory: currentDirectory,
      server: draft.server,
      tool: draft.tool,
      arguments: args,
      sessionID: currentSessionId,
    });
    if (runDraft !== draft) return;
    draft.result = pretty(answer.text || 'The tool answered with no text.');
    draft.isError = answer.isError === true;
    draft.durationMs = answer.durationMs;
    draft.via = answer.via === 'opencode' ? 'opencode' : answer.via === 'direct' ? 'direct' : null;
  } catch (error) {
    if (runDraft !== draft) return;
    draft.error = error instanceof Error ? error.message : 'The call failed.';
  }
  draft.running = false;
  renderRun();
  void reload();
};

/* ----------------------------------------------------------------------- bootstrap */

interface FocusTarget {
  callId: string;
  sessionID?: string;
  directory?: string;
}

/** A status-widget click leaves a focus request; open the panel on that call. */
const applyFocus = async (): Promise<void> => {
  let focus: FocusTarget | null = null;
  try {
    const answer = await service<{ focus: FocusTarget | null }>(`/focus${queryString()}`);
    focus = answer.focus ?? null;
  } catch {
    return;
  }
  if (!focus) return;
  activeTab = 'usage';
  if (focus.sessionID) expandedSessions.add(focus.sessionID);
  expandedCalls.add(focus.callId);
  await reload();
  document.getElementById(`call-${focus.callId}`)?.scrollIntoView({ block: 'center' });
};

/** A reload must not wipe what the user is typing or a sheet they are filling in. */
const mayReload = (): boolean => {
  if (sheet || runDraft) return false;
  const active = document.activeElement as HTMLElement | null;
  if (!active) return true;
  return !['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName);
};

const sessionIdFromItem = (item: Record<string, unknown> | null | undefined): string | null => {
  if (!item || item.kind !== 'session') return null;
  return typeof item.sessionId === 'string' ? item.sessionId : null;
};

const currentKey = (): string => `${currentDirectory ?? ''}|${currentSessionId ?? ''}`;

/**
 * Re-read when the project or session moved, otherwise repaint. Comparing against the key of the
 * last completed load keeps `ready` and the follow-up `directory` / `session` pushes from firing
 * a second load for the same context.
 */
const syncContext = (): void => {
  if (currentKey() !== loadKey) {
    void reload();
    return;
  }
  render();
};

host.onReady((context) => {
  applyHostReady(context, document.documentElement);
  surfaceContext = context as unknown as Record<string, unknown>;
  currentDirectory = context.directory ?? null;
  const session = context.session as { id?: string; title?: string } | null;
  currentSessionId = session?.id ?? null;
  currentSessionTitle = session?.title ?? '';

  const itemSession = sessionIdFromItem(context.item as unknown as Record<string, unknown> | null);
  if (itemSession) {
    currentSessionId = itemSession;
    activeTab = 'usage';
    expandedSessions.add(itemSession);
  }

  syncContext();
  void applyFocus();
});

/* The open project and the selected session arrive on their own pushes, often after `ready`
   (a panel can load before the window has settled on a project). Follow them, or the panel
   keeps reading the project it was opened in while the user works somewhere else. */
host.onDirectory((next) => {
  const directory = next ?? null;
  if (directory === currentDirectory) return;
  currentDirectory = directory;
  syncContext();
});

host.onSession((next) => {
  const id = next?.id ?? null;
  const title = next?.title ?? '';
  if (id === currentSessionId && title === currentSessionTitle) return;
  currentSessionId = id;
  currentSessionTitle = title;
  syncContext();
});

host.onItem((item) => {
  const itemSession = sessionIdFromItem(item as unknown as Record<string, unknown> | null);
  if (itemSession) {
    currentSessionId = itemSession;
    activeTab = 'usage';
    expandedSessions.add(itemSession);
    render();
  }
});

host.onSessionLifecycle(() => {
  if (activeTab === 'usage') void pollUsage();
});

/* The panel stays open while servers connect or a session runs elsewhere, so keep reading. The
   host header is not extensible, which is why there is no Refresh button. */
window.addEventListener('focus', () => {
  if (mayReload()) void reload();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (mayReload()) void reload();
  void applyFocus();
});

window.setInterval(() => {
  if (document.visibilityState !== 'visible' || !mayReload()) return;
  if (activeTab === 'servers' || activeTab === 'favorites') void reload();
}, 15_000);

window.setInterval(() => {
  void pollUsage();
}, 6_000);

window.setInterval(() => {
  if (document.visibilityState === 'visible') void applyFocus();
}, 5_000);

window.addEventListener('pagehide', () => {
  if (surfaceContext) host.dispose();
});

render();

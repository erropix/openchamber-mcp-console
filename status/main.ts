import { connectHost } from '@openchamber/sdk';
import type { GuestStatusControl } from '@openchamber/sdk';
import { applyHostReady, mountButton } from '@openchamber/sdk/ui';

import type { UsageCall, UsageResponse, UsageSession } from '../shared/types';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('MCP Console status: missing #root');

/** The host draws this in the section header, beside the section title. */
const OPEN_CONTROL = 'open-console';
const OPEN_CONTROLS: GuestStatusControl[] = [{ kind: 'button', id: OPEN_CONTROL, label: 'Open' }];

let directory: string | null = null;
let sessionId: string | null = null;
let loading = false;
let errorText = '';
let usage: UsageResponse | null = null;
let rendered = false;
let requestId = 0;
let loadKey = '';
/** True once the host accepted the header control; until then the body keeps its own Open. */
let headerControls = false;

/** The section shows the session's latest calls; the builtin MCP section owns server status. */
const RECENT_MAX = 10;
const POLL_MS = 15_000;

const div = (className?: string, text?: string): HTMLDivElement => {
  const node = document.createElement('div');
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const dot = (tone: string): HTMLElement => {
  const node = document.createElement('span');
  node.className = 'dot';
  node.dataset.tone = tone;
  return node;
};

const clock = (time: number): string => {
  try {
    return new Date(time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
};

/** The host hands back the service body as text; parse it before a view reads it. */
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

const setHeight = (): void => {
  const height = Math.max(72, Math.min(480, Math.ceil(root.getBoundingClientRect().height) + 2));
  void host.setHeight(height).catch(() => undefined);
};

const currentSession = (): UsageSession | null => {
  if (!usage || !sessionId) return null;
  const sessions = Array.isArray(usage.sessions) ? usage.sessions : [];
  return sessions.find((session) => session.sessionID === sessionId) ?? null;
};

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

const load = async (): Promise<void> => {
  const id = ++requestId;
  const key = `${directory ?? ''}|${sessionId ?? ''}`;
  loading = true;
  try {
    const params = new URLSearchParams();
    if (directory) params.set('directory', directory);
    const query = params.toString() ? `?${params.toString()}` : '';
    const next = await withRetry(() => service<UsageResponse>(`/usage${query}`));
    if (id !== requestId) return;
    usage = next;
    errorText = '';
  } catch (error) {
    if (id !== requestId) return;
    errorText = error instanceof Error ? error.message : 'The MCP Console service did not answer.';
  }
  loading = false;
  loadKey = key;
  render();
  // A project or session chosen while the read was in flight needs its own read.
  if (key !== `${directory ?? ''}|${sessionId ?? ''}`) void load();
};

/**
 * The rail surface is `plugin:<extension id>`. Older builds used the bare id, so try each in turn
 * and remember nothing: an id the host rejects costs one round trip.
 */
const SURFACE_IDS = ['plugin:mcp-console', 'mcp-console', 'extension:mcp-console'];

const openPanel = (call?: UsageCall): void => {
  const attempt = async (): Promise<void> => {
    if (call) {
      await service('/focus', {
        callId: call.id,
        sessionID: call.sessionID,
        directory: call.directory || directory,
      }).catch(() => undefined);
    }
    for (const id of SURFACE_IDS) {
      try {
        await host.openSurface(id);
        return;
      } catch {
        // Try the next shape of the id.
      }
    }
    await host.toast({ kind: 'info', message: 'Open MCP Console from the rail.' }).catch(() => undefined);
  };
  void attempt();
};

/**
 * Put Open in the section header, the row the host draws. A host that does not advertise status
 * controls rejects this, and the body keeps its own button; a project change clears the header
 * controls, so they are published again from `onDirectory`.
 */
const publishControls = async (): Promise<void> => {
  try {
    await host.setStatusControls(OPEN_CONTROLS);
    headerControls = true;
    if (rendered) render();
  } catch {
    headerControls = false;
  }
};

host.onStatusControl((event) => {
  if (event.id === OPEN_CONTROL) openPanel();
});

const recentRow = (call: UsageCall): HTMLElement => {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'recent-row';
  row.title = `${call.server} · ${call.tool} · ${call.status} · ${clock(call.startedAt)}`;
  row.append(dot(call.status === 'error' ? 'error' : call.status === 'running' ? 'warning' : 'success'));
  const tool = document.createElement('span');
  tool.className = 'recent-tool';
  tool.textContent = call.tool;
  row.append(tool);
  const meta = document.createElement('span');
  meta.className = 'recent-meta';
  meta.textContent = `${call.server} · ${clock(call.startedAt)}`;
  row.append(meta);
  row.addEventListener('click', () => openPanel(call));
  return row;
};

const actionNote = (text: string): HTMLElement => {
  const note = div('note action', text);
  note.addEventListener('click', () => openPanel());
  return note;
};

const render = (): void => {
  root.replaceChildren();
  const status = div('status-root');
  const session = currentSession();
  const calls = session && Array.isArray(session.calls) ? session.calls : [];

  // One line per state: the count when there are calls, the empty line when not. Never both.
  const top = div('top');
  if (errorText) {
    const note = div('note error', 'Calls unavailable.');
    note.title = errorText;
    note.addEventListener('click', () => openPanel());
    top.append(note);
  } else if (!sessionId) {
    top.append(actionNote('Open a session to see its MCP calls.'));
  } else if (loading && !usage) {
    top.append(div('note', 'Reading…'));
  } else if (calls.length === 0) {
    top.append(actionNote('No MCP calls in this session yet.'));
  } else {
    top.append(div('top-count', `${calls.length} ${calls.length === 1 ? 'call' : 'calls'} in this session`));
  }
  if (!headerControls) {
    top.append(div('spacer'));
    const openHost = div();
    mountButton(openHost, { label: 'Open', variant: 'ghost', size: 'xs', onClick: () => openPanel() });
    top.append(openHost);
  }
  status.append(top);

  if (calls.length > 0) {
    const recent = div('recent');
    for (const call of calls.slice(0, RECENT_MAX)) recent.append(recentRow(call));
    status.append(recent);
  }

  root.append(status);
  rendered = true;
  window.setTimeout(setHeight, 0);
  document.documentElement.dataset.rendered = 'true';
};

const follow = (nextDirectory: string | null, nextSession: string | null): void => {
  directory = nextDirectory;
  sessionId = nextSession;
  const key = `${nextDirectory ?? ''}|${nextSession ?? ''}`;
  if (key !== loadKey || !rendered) {
    if (!loading) void load();
    return;
  }
  render();
};

host.onReady((context) => {
  applyHostReady(context, document.documentElement);
  const session = context.session as { id?: string } | null;
  void publishControls();
  follow(context.directory ?? null, session?.id ?? null);
});

/* A project and a session can be chosen after the section loads; follow them. */
host.onDirectory((next) => {
  // A project change clears the host's header controls; publish them again.
  headerControls = false;
  void publishControls();
  follow(next ?? null, sessionId);
});
host.onSession((next) => follow(directory, next?.id ?? null));

host.onSessionLifecycle(() => {
  if (rendered) void load();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && rendered) void load();
});

window.setInterval(() => {
  if (document.visibilityState === 'visible' && rendered) void load();
}, POLL_MS);

root.replaceChildren();
const placeholder = div('loading', 'Reading MCP calls…');
root.append(placeholder);
window.setTimeout(() => {
  if (!rendered) render();
}, 2500);

// Minimal MCP client for the panel's Run sheet: one initialize, one tools/call, then hang up.
// Remote servers speak JSON-RPC over HTTP (Streamable HTTP, JSON or SSE answers); local servers
// speak newline-delimited JSON-RPC over stdio. Node built-ins only; this file ships in the bundle.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export interface McpLaunchConfig {
  name: string;
  type: 'local' | 'remote';
  url?: string;
  command?: string[];
  cwd?: string;
  environment?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface McpCallResult {
  ok: boolean;
  text: string;
  isError: boolean;
  durationMs: number;
}

const DEFAULT_TIMEOUT_MS = 45_000;
const PROTOCOL_VERSION = '2025-06-18';

type RpcMessage = {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
};

/** Config values may name a variable as `{env:NAME}`; the service runs with the user's env. */
const resolveEnv = (value: string): string =>
  value.replace(/\{env:([^}]+)\}/g, (_match, name: string) => process.env[name.trim()] ?? '');

const resolveMap = (map?: Record<string, string>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(map ?? {})) {
    out[key] = resolveEnv(String(value));
  }
  return out;
};

const textOf = (value: unknown): string => {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

/** MCP answers with content parts; show their text and keep anything else as JSON. */
const contentText = (result: unknown): string => {
  const value = result as {
    content?: unknown;
    structuredContent?: unknown;
    toolResult?: unknown;
  } | null;
  const parts = value?.content;
  if (Array.isArray(parts)) {
    const lines: string[] = [];
    for (const part of parts) {
      const item = part as { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown };
      if (typeof item?.text === 'string') {
        lines.push(item.text);
      } else if (item?.type === 'image' || item?.type === 'audio') {
        lines.push(`[${String(item.type)} ${String(item.mimeType ?? 'binary')}]`);
      } else if (item?.data !== undefined) {
        lines.push(textOf(item));
      }
    }
    if (lines.length > 0) return lines.join('\n');
  }
  if (value?.structuredContent !== undefined) return textOf(value.structuredContent);
  if (typeof parts === 'string' && parts) return parts;
  if (value?.toolResult !== undefined) return textOf(value.toolResult);
  return textOf(result);
};

const withTimeout = async <T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
};

const initializeParams = (): Record<string, unknown> => ({
  protocolVersion: PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: { name: 'mcp-console', version: '0.4.0' },
});

/* --------------------------------------------------------------------- remote (HTTP) */

const readSse = (text: string, id: number): RpcMessage | null => {
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) continue;
    try {
      const message = JSON.parse(data) as RpcMessage;
      if (message.id === id && (message.result !== undefined || message.error !== undefined)) {
        return message;
      }
    } catch {
      // A comment or a partial event; keep reading.
    }
  }
  return null;
};

const remoteCall = async (
  config: McpLaunchConfig,
  tool: string,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<McpCallResult> => {
  const url = config.url?.trim();
  if (!url) throw new Error('This server has no URL.');
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...resolveMap(config.headers),
  };
  let sessionId: string | null = null;

  const post = async (payload: RpcMessage): Promise<{ status: number; text: string; session: string | null }> => {
    const response = await fetch(url, {
      method: 'POST',
      headers: sessionId ? { ...headers, 'mcp-session-id': sessionId } : headers,
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    const session = response.headers.get('mcp-session-id');
    if (response.status === 401 || response.status === 403) {
      throw new Error(`The server refused the call (${response.status}). Sign in under Settings → MCP.`);
    }
    return { status: response.status, text, session };
  };

  const started = Date.now();
  return withTimeout(async () => {
    const init = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initializeParams() });
    sessionId = init.session;
    const initMessage = (init.text.trim().startsWith('event:') || init.text.includes('data:'))
      ? readSse(init.text, 1)
      : (safeParse(init.text) as RpcMessage | null);
    if (initMessage?.error) {
      throw new Error(initMessage.error.message ?? 'The server refused to start a session.');
    }
    if (init.status >= 400) {
      throw new Error(`The server answered ${init.status} to initialize.`);
    }
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => undefined);

    const answer = await post({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } });
    const message = (answer.text.trim().startsWith('event:') || answer.text.includes('data:'))
      ? readSse(answer.text, 2)
      : (safeParse(answer.text) as RpcMessage | null);
    if (!message) {
      throw new Error(answer.status >= 400 ? `The server answered ${answer.status}.` : 'The server sent no answer.');
    }
    if (message.error) throw new Error(message.error.message ?? 'The tool failed.');
    const result = message.result as { isError?: unknown } | undefined;
    const text = contentText(result);
    return {
      ok: true,
      text,
      isError: result?.isError === true || /\b(isError"?\s*:\s*true)\b/.test(text.slice(0, 200)),
      durationMs: Date.now() - started,
    };
  }, timeoutMs).catch((error: unknown) => {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`The server did not answer in ${Math.round(timeoutMs / 1000)}s.`);
    }
    throw error;
  });
};

const safeParse = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

/* ---------------------------------------------------------------------- local (stdio) */

const quote = (value: string): string => (/^[\w@%+=:,./\\-]+$/.test(value) ? value : `"${value.replace(/"/g, '\\"')}"`);

const localCall = async (
  config: McpLaunchConfig,
  tool: string,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<McpCallResult> => {
  const command = (config.command ?? []).filter((part) => part.length > 0);
  if (command.length === 0) throw new Error('This server has no command.');
  const env = { ...process.env, ...resolveMap(config.environment) };
  const started = Date.now();

  const win = process.platform === 'win32';
  const program = command[0] ?? '';
  const line = command.map(quote).join(' ');
  const child: ChildProcessWithoutNullStreams = win
    ? (spawn(line, { shell: true, windowsHide: true, env, cwd: config.cwd }) as ChildProcessWithoutNullStreams)
    : (spawn(program, command.slice(1), { windowsHide: true, env, cwd: config.cwd }) as ChildProcessWithoutNullStreams);

  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString('utf8')}`.slice(-2000);
  });

  const pending = new Map<number, (message: RpcMessage | null) => void>();
  let buffer = '';
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const lineText = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
      if (!lineText) continue;
      const message = safeParse(lineText) as RpcMessage | null;
      if (!message) continue;
      const waiter = typeof message.id === 'number' ? pending.get(message.id) : undefined;
      if (waiter) {
        pending.delete(message.id as number);
        waiter(message);
      }
    }
  });

  const exited = new Promise<never>((_resolve, reject) => {
    child.on('error', (error: Error) => reject(new Error(`Could not start ${command[0]}: ${error.message}`)));
    child.on('exit', (code: number | null) => {
      const tail = stderr.trim();
      reject(new Error(`${command[0]} exited with code ${code ?? 'unknown'}${tail ? `: ${tail.slice(-300)}` : ''}`));
    });
  });

  const send = (message: RpcMessage, id?: number): Promise<RpcMessage | null> =>
    new Promise<RpcMessage | null>((resolve, reject) => {
      if (id !== undefined) pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
        if (error) reject(new Error(`Could not talk to ${command[0]}: ${error.message}`));
      });
      if (id === undefined) resolve(null);
    });

  const fail = (message: string): never => {
    throw new Error(message);
  };

  try {
    const result = await Promise.race([
      (async () => {
        const init = await send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initializeParams() }, 1);
        if (init?.error) fail(init.error.message ?? 'The server refused to start a session.');
        await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        const answer = await send(
          { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } },
          2,
        );
        if (!answer) {
          fail('The server sent no answer.');
        }
        if (answer?.error) fail(answer.error.message ?? 'The tool failed.');
        const payload = answer?.result as { isError?: unknown } | undefined;
        return {
          ok: true,
          text: contentText(payload),
          isError: payload?.isError === true,
          durationMs: Date.now() - started,
        } satisfies McpCallResult;
      })(),
      exited,
      new Promise<never>((_resolve, reject) => {
        setTimeout(() => reject(new Error(`The server did not answer in ${Math.round(timeoutMs / 1000)}s.`)), timeoutMs);
      }),
    ]);
    return result;
  } finally {
    pending.clear();
    child.stdin.end();
    child.kill();
  }
};

export const callMcpTool = async (
  config: McpLaunchConfig,
  tool: string,
  args: Record<string, unknown>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<McpCallResult> =>
  config.type === 'remote' ? remoteCall(config, tool, args, timeoutMs) : localCall(config, tool, args, timeoutMs);

/* ------------------------------------------------------- through the OpenCode runtime */

export interface RuntimeRunner {
  port: number;
  token: string;
}

export interface RuntimeCallResult extends McpCallResult {
  /** Set when the runtime reached the tool but the tool failed. */
  message?: string;
  /** True when no answer arrived, so the caller may start the server itself instead. */
  unreachable?: boolean;
}

const RUNTIME_TIMEOUT_MS = 180_000;

/**
 * A panel run through the live runtime uses the same tool registry and MCP client the agent does,
 * so it shares the open browser, remote session and OAuth tokens instead of starting a second copy.
 * Several OpenCode servers can run on one machine; the one that does not serve the session answers
 * 409 and the caller moves on to the next, so the call lands on the connection the agent holds.
 */
export const callToolThroughRuntime = async (
  runner: RuntimeRunner,
  server: string,
  tool: string,
  args: Record<string, unknown>,
  sessionID?: string,
): Promise<RuntimeCallResult> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RUNTIME_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${runner.port}/call`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${runner.token}`,
      },
      body: JSON.stringify({ server, tool, arguments: args, sessionID }),
      signal: controller.signal,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failure = new Error(
      controller.signal.aborted
        ? `The OpenCode runtime did not answer in ${Math.round(RUNTIME_TIMEOUT_MS / 1000)}s.`
        : `Could not reach the OpenCode runtime: ${message}`,
    );
    (failure as Error & { unreachable?: boolean }).unreachable = true;
    throw failure;
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  const answer = safeParse(text) as {
    ok?: unknown;
    text?: unknown;
    isError?: unknown;
    durationMs?: unknown;
    message?: unknown;
  } | null;
  if (!response.ok) {
    const failure = new Error(
      typeof answer?.message === 'string' ? answer.message : `The OpenCode runtime answered ${response.status}.`,
    ) as Error & { unreachable?: boolean; notSession?: boolean };
    // 404/401 mean the runtime went away or its snapshot is stale; 409 means another runtime owns
    // the session. Both are worth asking the next runtime.
    failure.unreachable = response.status === 404 || response.status === 401 || response.status === 409;
    failure.notSession = response.status === 409;
    throw failure;
  }
  if (!answer || typeof answer !== 'object') throw new Error('The OpenCode runtime sent no answer.');
  const durationMs = typeof answer.durationMs === 'number' ? answer.durationMs : 0;
  if (answer.ok !== true) {
    return {
      ok: false,
      text: '',
      isError: true,
      durationMs,
      message: typeof answer.message === 'string' ? answer.message : 'The tool failed.',
    };
  }
  return {
    ok: true,
    text: typeof answer.text === 'string' ? answer.text : '',
    isError: answer.isError === true,
    durationMs,
  };
};

// plugin/index.ts
var CALLS_MAX = 600;
var REFRESH_MS = 20000;
var unwrapList = (value) => {
  if (Array.isArray(value))
    return value;
  const data = value?.data;
  return Array.isArray(data) ? data : [];
};
var unwrap = (value) => {
  const data = value?.data;
  if (data && typeof data === "object")
    return data;
  return value && typeof value === "object" ? value : undefined;
};
var normalize = (name) => name.replace(/[^a-zA-Z0-9_-]/g, "_");
var hash = (value) => {
  let h = 2166136261;
  for (let i = 0;i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
};
var preview = (value, max = 280) => {
  if (value === undefined || value === null)
    return;
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (!text)
      return;
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  } catch {
    return;
  }
};
var resultText = (value) => {
  const result = value;
  const parts = result?.content;
  if (Array.isArray(parts)) {
    const text = parts.map((part) => {
      const item = part;
      if (typeof item?.text === "string")
        return item.text;
      return item?.type === "text" ? "" : preview(part) ?? "";
    }).filter(Boolean).join(`
`);
    if (text)
      return text;
  } else if (typeof parts === "string" && parts) {
    return parts;
  }
  const output = result?.output;
  if (typeof output === "string")
    return output;
  return preview(output);
};
var schemaOf = (tool) => {
  const schema = tool.input ?? tool.inputSchema ?? tool.parameters ?? tool.schema;
  if (!schema || typeof schema !== "object")
    return;
  try {
    const text = JSON.stringify(schema);
    if (text === "{}" || text.length > 8000)
      return;
    return schema;
  } catch {
    return;
  }
};
var statusOf = (server) => {
  const status = server.status;
  if (typeof status === "string")
    return status;
  if (status && typeof status === "object") {
    const value = status.status;
    if (typeof value === "string")
      return value;
  }
  return "unknown";
};
var plugin_default = {
  id: "mcp-console",
  setup: async (ctx) => {
    const fs = await import("node:fs/promises");
    const http = await import("node:http");
    const crypto = await import("node:crypto");
    const os = await import("node:os");
    const path = await import("node:path");
    const locationDir = ctx.location?.directory ?? process.cwd();
    const root = path.join(os.homedir(), ".openmcp-console");
    const instancesDir = path.join(root, "instances");
    try {
      await fs.mkdir(instancesDir, { recursive: true });
    } catch {
      return;
    }
    const id = `${hash(locationDir.toLowerCase())}-${process.pid}`;
    const file = path.join(instancesDir, `${id}.json`);
    const state = {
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
      calls: []
    };
    let toolByEffectiveName = new Map;
    let serverNamespaces = [];
    let liveTools = [];
    let runner = null;
    let timer = null;
    let writing = false;
    let dirty = false;
    let lastRefresh = 0;
    let stopped = false;
    const writeNow = async () => {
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
      } catch {} finally {
        writing = false;
        if (dirty)
          schedule();
      }
    };
    const schedule = () => {
      dirty = true;
      if (timer)
        return;
      timer = setTimeout(() => {
        timer = null;
        writeNow();
      }, 350);
    };
    const pruneCalls = () => {
      if (state.calls.length <= CALLS_MAX)
        return;
      const keep = new Set;
      const running = state.calls.filter((call) => call.status === "running");
      for (const call of running)
        keep.add(call.id);
      const done = state.calls.filter((call) => call.status !== "running").sort((a, b) => a.startedAt - b.startedAt);
      for (const call of done.slice(-Math.max(0, CALLS_MAX - running.length)))
        keep.add(call.id);
      state.calls = state.calls.filter((call) => keep.has(call.id));
    };
    const refresh = async () => {
      if (stopped)
        return;
      lastRefresh = Date.now();
      let servers = [];
      try {
        servers = unwrapList(await ctx.mcp.list());
      } catch {
        servers = [];
      }
      let tools = [];
      let toolsOk = false;
      try {
        tools = unwrapList(await ctx.tool.list());
        toolsOk = true;
      } catch {
        tools = [];
      }
      const byNamespace = new Map;
      for (const server of servers) {
        if (typeof server.name !== "string")
          continue;
        byNamespace.set(normalize(server.name), server.name);
      }
      const nextTools = [];
      const nextLive = [];
      for (const tool of tools) {
        const options = tool.options ?? {};
        const namespace = typeof options.namespace === "string" ? options.namespace : "";
        const server = byNamespace.get(namespace);
        if (!server || typeof tool.name !== "string")
          continue;
        const effective = typeof tool.id === "string" ? tool.id : `${namespace}_${normalize(tool.name)}`;
        nextTools.push({
          server,
          name: tool.name,
          id: effective,
          description: typeof tool.description === "string" ? tool.description.slice(0, 400) : undefined,
          codemode: options.codemode === false ? false : true,
          inputSchema: schemaOf(tool)
        });
        if (typeof tool.execute === "function") {
          nextLive.push({
            server,
            name: tool.name,
            id: effective,
            execute: tool.execute
          });
        }
      }
      if (toolsOk)
        liveTools = nextLive;
      state.servers = servers.filter((server) => typeof server.name === "string").map((server) => {
        const status = statusOf(server);
        const error = server.status?.error;
        return {
          name: server.name,
          status,
          error: typeof error === "string" ? error : undefined,
          title: typeof server.title === "string" ? server.title : undefined,
          integrationID: typeof server.integrationID === "string" ? server.integrationID : undefined,
          tools: nextTools.filter((tool) => tool.server === server.name).length
        };
      });
      state.tools = nextTools;
      toolByEffectiveName = new Map;
      for (const tool of nextTools) {
        toolByEffectiveName.set(tool.id, { server: tool.server, tool: tool.name });
        toolByEffectiveName.set(`${normalize(tool.server)}_${normalize(tool.name)}`, {
          server: tool.server,
          tool: tool.name
        });
      }
      serverNamespaces = state.servers.map((server) => ({ namespace: normalize(server.name), server: server.name })).sort((a, b) => b.namespace.length - a.namespace.length);
      schedule();
    };
    const startRunner = async () => {
      const token = crypto.randomBytes(24).toString("hex");
      const answer = (response, status, body) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      const server = http.createServer((request, response) => {
        if (request.headers.authorization !== `Bearer ${token}`) {
          answer(response, 401, { message: "Unauthorized." });
          return;
        }
        if (request.method === "GET" && request.url === "/health") {
          answer(response, 200, { ok: true, directory: locationDir, tools: liveTools.length });
          return;
        }
        if (request.method !== "POST" || request.url !== "/call") {
          answer(response, 404, { message: "Not found." });
          return;
        }
        let body = "";
        request.on("data", (chunk) => {
          body += chunk;
          if (body.length > 200000)
            request.destroy();
        });
        request.on("end", () => {
          (async () => {
            let parsed;
            try {
              parsed = JSON.parse(body || "{}");
            } catch {
              answer(response, 400, { message: "Send JSON." });
              return;
            }
            const serverName = typeof parsed.server === "string" ? parsed.server : "";
            const toolName = typeof parsed.tool === "string" ? parsed.tool : "";
            const sessionID = typeof parsed.sessionID === "string" ? parsed.sessionID : "";
            const input = parsed.arguments && typeof parsed.arguments === "object" && !Array.isArray(parsed.arguments) ? parsed.arguments : {};
            if (!serverName || !toolName) {
              answer(response, 400, { message: "Send a server and a tool." });
              return;
            }
            if (sessionID) {
              let mine = false;
              try {
                const found = unwrap(await ctx.session.get({ sessionID }));
                mine = Boolean(found && (("id" in found) || ("sessionID" in found) || ("title" in found)));
              } catch {
                mine = false;
              }
              if (!mine) {
                answer(response, 409, { message: "That session belongs to another OpenCode runtime." });
                return;
              }
            }
            const entry = liveTools.find((tool) => tool.server === serverName && tool.name === toolName);
            if (!entry) {
              answer(response, 404, { message: `This runtime has no ${serverName} · ${toolName} tool loaded.` });
              return;
            }
            const startedAt = Date.now();
            const controller = new AbortController;
            const stop = setTimeout(() => controller.abort(), 120000);
            try {
              const result = await entry.execute(input, {
                sessionID,
                signal: controller.signal,
                progress: () => {
                  return;
                }
              });
              const text = resultText(result) ?? "";
              const isError = result?.isError === true;
              answer(response, 200, {
                ok: true,
                text,
                isError,
                durationMs: Date.now() - startedAt
              });
            } catch (error) {
              answer(response, 200, {
                ok: false,
                message: error instanceof Error ? error.message : String(error),
                durationMs: Date.now() - startedAt
              });
            } finally {
              clearTimeout(stop);
            }
          })();
        });
      });
      try {
        await new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => {
            server.off("error", reject);
            resolve();
          });
        });
      } catch {
        return;
      }
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        return;
      }
      runner = { close: () => server.close() };
      server.unref?.();
      state.runner = { port: address.port, token };
      schedule();
    };
    const identify = (toolName) => {
      if (!toolName)
        return null;
      const direct = toolByEffectiveName.get(toolName);
      if (direct)
        return direct;
      for (const entry of serverNamespaces) {
        if (toolName.startsWith(`${entry.namespace}_`)) {
          return { server: entry.server, tool: toolName.slice(entry.namespace.length + 1) };
        }
      }
      return null;
    };
    const identifyFromInfo = (info) => {
      const tool = info;
      const namespace = tool?.options?.namespace;
      if (typeof namespace !== "string" || typeof tool?.name !== "string")
        return null;
      const entry = serverNamespaces.find((item) => item.namespace === namespace);
      return entry ? { server: entry.server, tool: tool.name } : null;
    };
    const ensureSession = (sessionId) => {
      if (!sessionId || state.sessions[sessionId])
        return;
      state.sessions[sessionId] = { updatedAt: Date.now() };
      (async () => {
        try {
          const session = unwrap(await ctx.session.get({ sessionID: sessionId }));
          const title = session?.title;
          if (typeof title === "string" && title) {
            const entry = state.sessions[sessionId];
            if (entry)
              entry.title = title;
            for (const call of state.calls) {
              if (call.sessionID === sessionId)
                call.sessionTitle = title;
            }
            schedule();
          }
        } catch {}
      })();
    };
    try {
      await ctx.tool.hook("execute.before", (event) => {
        if (stopped)
          return;
        const toolName = String(event.tool ?? "");
        const match = identify(toolName) ?? identifyFromInfo(event.info);
        if (!match)
          return;
        if (Date.now() - lastRefresh > 15000)
          refresh();
        const sessionId = String(event.sessionID ?? "");
        ensureSession(sessionId);
        state.calls.push({
          id: String(event.id ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`),
          sessionID: sessionId,
          sessionTitle: state.sessions[sessionId]?.title,
          server: match.server,
          tool: match.tool,
          startedAt: Date.now(),
          status: "running",
          input: preview(event.input, 4000)
        });
        pruneCalls();
        schedule();
      });
      await ctx.tool.hook("execute.after", (event) => {
        if (stopped)
          return;
        const callId = String(event.id ?? "");
        const call = state.calls.find((item) => item.id === callId && item.status === "running");
        if (!call)
          return;
        call.endedAt = Date.now();
        call.status = event.status === "error" ? "error" : "completed";
        if (event.status === "error") {
          const error = event.error;
          const message = typeof error === "string" ? error : String(error?.message ?? "");
          call.error = message.slice(0, 300);
        } else {
          const text = resultText(event.result);
          if (text)
            call.output = text.length > 2000 ? `${text.slice(0, 1999)}…` : text;
        }
        schedule();
      });
    } catch {}
    await refresh();
    await startRunner();
    const interval = setInterval(() => {
      refresh();
    }, REFRESH_MS);
    interval.unref?.();
    return async () => {
      stopped = true;
      clearInterval(interval);
      if (timer)
        clearTimeout(timer);
      timer = null;
      state.stoppedAt = Date.now();
      delete state.runner;
      await writeNow();
      runner?.close();
    };
  }
};
export {
  plugin_default as default
};

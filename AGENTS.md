# MCP Console extension

OpenChamber extension in this folder. Read `README.md` first.

## Architecture

- `plugin/index.ts` → `plugin/index.js`: an OpenCode 2 plugin. It must import nothing at module
  level (OpenCode loads it with a bare `import()`); Node built-ins are imported inside `setup`.
  It records MCP servers/tools and tool calls to `~/.openmcp-console/instances/<hash>-<pid>.json`.
- `service/main.ts` → `service/main.js`: local HTTP service (bearer token from
  `OPENCHAMBER_SERVICE_TOKEN`). Merges snapshots, serves `/inventory`, `/usage`, `/favorites`,
  `/config`, `/tools/call`, `/focus`, and writes MCP server entries with `jsonc-parser`.
- `service/mcp.ts`: the fallback MCP client — Streamable HTTP for `remote` entries,
  newline-delimited JSON-RPC over stdio for `local` ones. It is bundled into `service/main.js`.
  `/tools/call` uses it only when no live runtime reports the tool.
- `panel/` and `status/`: sandboxed pages; they only talk to the service through
  `host.serviceRequest`. Everything is bundled; pages load `.js`, never `.ts`.
- `shared/types.ts`: wire shapes.

## Gotchas

- `host.serviceRequest` answers `{ status, body }` where `body` is the response **text**: a JSON
  answer arrives as a string and has to be `JSON.parse`d in the page. Treating it as an object
  throws `reading 'servers'` and leaves the panel half drawn.
- The first `serviceRequest` of a run starts the service process, and the requests sent alongside
  it can answer 500 before it listens. Retry a few times in the page before showing an error.
- A guest panel's `ready.directory` is the **session's** folder, which OpenChamber puts under
  `~/.config/openchamber/chats/<date>/session-<id>`; it is not the project. The MCP servers belong
  to the OpenCode runtime, so the service merges every snapshot and lets a matching one win.
- A recorded call is keyed by `sessionID` (capital D) in `shared/types.ts`; the plugin wrote
  `sessionId` for a while, so the service accepts both. Keep the plugin's `CallInfo` on
  `sessionID`.
- A rebuilt plugin starts with an empty call log: OpenCode reloads the plugin code in place, so the
  snapshot for that runtime is rewritten from scratch.
- A tool's JSON Schema is `input` on a `ctx.tool.list()` entry (`inputSchema` on the wire to the
  model). The plugin stores it as `inputSchema`; the Run sheet reads `properties` and `required`
  from it and picks one control per property: enum → select, boolean → checkbox, number/integer →
  number input (set `type` **after** `mountTextField`, whose paint resets it to text), string array
  → one item per line, any other array/object → a JSON textarea.
- In the Run sheet an optional field nobody touched is left out of the payload, never sent as `""`,
  `false` or `[]`; required fields mark the label with a red `*` (CSS on `.run-field[data-required]`)
  and block the call with `Required.`. Field descriptions sit between the label and the input, so
  the SDK note stays free for the error.
- `execute.after` carries `event.result` (`output`, `content` parts) and `event.error.message`; the
  plugin keeps a trimmed `output` per call.
- A panel run goes through the plugin's loopback runner: `snapshot.runner` (`port`, `token`) and
  `entry.execute` from `ctx.tool.list()`, the same registry and MCP client the agent uses. Calling
  the tool from the service instead starts a second MCP process, which fails on a browser profile
  the agent already holds ("already running"). `service/mcp.ts` stays only for the case where no
  live runtime reports the tool; its calls record `via: 'direct'`, runtime calls `via: 'opencode'`.
- Several OpenCode servers load the same MCP config and all of them know the same sessions, so a
  session check does **not** identify who owns the browser. The service asks runtimes in order
  (latest successful call for that server, then the folder's own, then newest) and moves on only
  when a runtime reports a launch failure (`already running`, `not connected`, …). A tool's own
  error stops the run there: retrying it elsewhere could repeat a side effect.
- `host.setStatusControls` puts a control in the Work Status section header (the row with the
  title), which is why **Open** lives there instead of the body. Guest controls take a text label
  (1–60 chars), not an icon; the host clears them on a project change, so publish again from
  `onDirectory`, and keep a body control as the fallback until the call succeeds (older hosts
  reject it with `UNSUPPORTED`).
- The rail surface id is `plugin:mcp-console` (the bare id is not enough). The status widget posts
  `/focus` and the panel consumes it through GET `/focus`; a focus is one-shot and scoped by
  directory.
- The host draws the panel header and has no extension action slot, so there is no Refresh button.
  Data refreshes on focus/visibility, a 15 s reload of the servers/favorites tabs, and a quiet
  usage poll that repaints only when the call list changed (repainting would drop a selection).
- A call row's header toggles it; the body must stay outside that click handler and be
  `user-select: text`, or a drag-selection on a result collapses the row. Copy uses
  `host.writeClipboard`, which is capped at 32,000 characters.
- **Run again** on an open call feeds the recorded `input` into the same Run sheet: the tool's current
  schema fills the form (`openRun(tool, { args })`), and JSON mode carries the text when the tool is
  gone from the registry or the arguments do not parse. The plugin keeps 4,000 characters of a call's
  input so a replay is usually whole; a shortened one ends in `…` and opens as JSON to be completed.
- The status section is titled **MCP Calls** and lists only calls. The builtin MCP section already
  shows server status, so do not add a server or favorites list to the widget.
- On Windows a local MCP command is a `.cmd` shim (`npx`), so `service/mcp.ts` runs the joined
  command line through a shell there and quotes arguments; POSIX spawns the program directly.
- Import jsonc-parser from `jsonc-parser/lib/esm/main.js`. The package's main entry is UMD and its
  runtime `require()` calls break a bundle that ships without `node_modules`.
- OpenCode MCP tools register with `options.namespace = <server name, non-alnum → _>`; the effective
  tool name is `<namespace>_<tool>`. The plugin identifies calls by that, with `event.info` as a
  fallback.
- The plugin writes one snapshot per runtime (pid in the filename) because several OpenCode servers
  can serve the same directory; the service merges them.
- The extension cannot open Settings → MCP (`openSurface` only reaches host panel surfaces and
  `openUrl` accepts http(s)). The pencil edits the server entry in place instead.
- `openchamber://extensions/install` takes `path=` (a folder or a `.zip`) or `url=` (an https git
  URL, `#ref` allowed, or a `.zip`). The host copies the package into its own guest folder and
  unwraps a single top directory, so the repo root must hold `package.json` with the `openchamber`
  key and the committed bundles; an install from git builds nothing. The published repo is
  github.com/erropix/openchamber-mcp-console (public, tag `v0.4.0`).
- Every page/script must be bundled and `bunx openchamber-guest-check` must pass before handover.

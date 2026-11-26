# MCP Console

An OpenChamber extension that shows the MCP servers OpenCode is running, their tools, the calls an
agent made in each session, and lets you favorite what you use and edit a server's settings without
hunting through config files.

## What you get

- **MCP Console**, a rail panel with three tabs:
  - **Servers** — every configured server, its connection state, its URL or command, and its tools.
    Star a server or a tool; the pencil edits the entry in the OpenCode config file that holds it;
    the ▶ on a tool opens a Run sheet with a form built from the tool's own argument schema: text,
    number, checkbox, a select for a fixed set of values, and a line-per-item box for a list.
    Required fields are marked, defaults start filled, and an optional field left alone is not sent.
    **Edit as JSON** switches to the raw object and back; the call is sent and its answer printed
    with its duration and whether it went through OpenCode or a direct connection.
  - **Favorites** — the servers and tools you starred, with their state.
  - **Usage** — MCP calls grouped by session, current session first, with the arguments a call was
    made with and what the tool answered. Open a call to read both and copy either; text stays
    selectable, and **Run again** reopens the Run sheet with the arguments that call recorded — the
    form when the tool is still there, the JSON editor when it is not. Your own runs from the panel
    appear under **Run from MCP Console** and say whether they went through the live runtime or a
    direct connection.
- **Work Status → MCP Calls** — this session's last ten MCP calls, newest first, with **Open** in the
  section header. Click a call to open the console on it, with its arguments and the answer it gave.
- **Session action → MCP calls in this session** — opens the console on that session's calls.

## Install

Add the folder in Settings → Extensions, or use the install link below. The approval dialog names
the local service and the OpenCode plugin; both are part of the same package.

From this repository (clones it, builds nothing — the bundles are committed):

```
openchamber://extensions/install?url=https%3A%2F%2Fgithub.com%2Ferropix%2Fopenchamber-mcp-console
```

From a checkout on disk:

```
openchamber://extensions/install?path=C%3A%5CProjects%5Copenchamber-mcp-console
```

Settings → Extensions → install a folder works the same way.

After enabling, the status line reads **plugin running** once OpenCode has loaded the plugin. If it
stays **plugin idle**, open Settings → Plugins and check that `mcp-console` is listed; the OpenCode
server may need a reload.

## Where it lives

- Panel: the MCP Console icon on the rail.
- Work Status: the **MCP Calls** section in the chat's Work Status panel (also shown on the phone).
- Session menu: **MCP calls in this session**.

## How it works

- `plugin/index.js` runs inside the OpenCode server. It records the effective MCP server list, the
  tools each server contributed, and every MCP tool call through OpenCode's tool hooks. It also
  opens a loopback runner (127.0.0.1, random port, a token only its snapshot names), so a run from
  the panel uses the same tool registry and MCP connection the agent uses: an already-open browser,
  remote session or OAuth sign-in is shared, never started twice.
- `service/main.js` is a local service. It merges the per-runtime snapshots, answers the panel and
  the status section, stores favorites, reads or writes MCP server entries in `opencode.json(c)`
  with comments and unrelated fields preserved, and sends a tool run through the live runtime. A
  machine can run several OpenCode servers that load the same MCP config, but only one of them holds
  the live connection (one browser profile, one remote session), so the service asks them in order —
  the one that lately ran this server, then the one in this folder — and moves on when a runtime
  reports that it could not start its copy. Only when no runtime reports that tool does it fall back
  to its own MCP client (`service/mcp.ts`, over the entry's own URL or command).
- Snapshots, favorites, panel runs, and the config backups live under `~/.openmcp-console`. Nothing
  leaves the machine except the MCP calls themselves, which go to the server they name. Call
  arguments and results are local and trimmed in the panel.

Counting starts when the extension is enabled; MCP calls made before that are not backfilled.

## Editing a server

The pencil edits the file where the server is defined (project config first, then the global one)
and leaves a `.mcp-console.bak` copy beside it. OAuth tokens and fields the sheet does not show are
kept as they are. Creating a server, signing in to OAuth and removing a server stay in **Settings →
MCP**; OpenChamber reloads MCP servers when the config file changes.

## Development

```bash
bun install
bun run build        # plugin, service, panel, status
bun run check        # openchamber-guest-check
bunx tsc --noEmit    # types
```

The service smoke test:

```bash
OPENCHAMBER_SERVICE_PORT=4599 OPENCHAMBER_SERVICE_TOKEN=t node service/main.js
curl -H 'Authorization: Bearer t' localhost:4599/health
```

Rebuild after changing sources; the app reloads an installed folder extension on its own.

## Limits

- Counts are capture-only and per machine; there is no history import.
- The panel is desktop/web; the Work Status section also appears on the phone.
- VS Code does not load extensions, and this package adds no VS Code fallback.

r2 tiles
========

A minimal, keyboard driven tiling frontend for radare2, in the spirit of dwm.

    make -C www/t build && r2 -e http.root=$PWD/dist -e http.ui=t -c=H /bin/ls

Panes are r2 commands. `$R` expands to the pane height in rows, and commands
without `@` use the pane's own address. Layout, pane addresses and command
history persist in localStorage. Click the circled **?** button, or press `?` or
`F1`, for the keys; `alt` is the window manager modifier.

Click **+ New frame**, press `o`, or press `Alt+P` to open a frame. Type any r2
command, such as `pd $R`, `px 256 @ main`, or `aflj`, then press Enter. Use the
arrow keys or click to choose a preset instead. Press `c` to edit the focused
frame's command.

The wheel and trackpad seek by instructions over disassembly and by data rows
over hex dumps, refreshing only that pane at its new address. Each pane has
independent navigation and seek undo/redo history. New panes inherit the focused
pane's address. Scrolling focuses the pane under the pointer. Lists, console
output, filtered results and commands with an explicit `@` use ordinary
scrolling. Horizontal scrolling and browser zoom gestures remain available.

Drag bytes in a hex dump or the instruction byte column to select a range.
Disassembly panes show instruction bytes using a temporary display setting.
Hex and ASCII highlights stay in sync. Shift-click extends the selection,
Cmd/Ctrl+C copies hex bytes, and Escape clears it. Drag past the top or bottom
edge to keep selecting as the pane scrolls. Each pane keeps its own selection.

Click the layout symbol to cycle tile, monocle, grid and fibonacci (spiral) modes. Drag the gaps
between panels to resize columns or individual rows; sizes persist with the
layout.

    alt+j/k   focus        alt+enter  zoom        alt+p   new pane
    alt+h/l   master size  alt+t/m/g  layouts     alt+1-9 tags
    j/k       step / move  :          command     g       goto
    enter     follow       u/U        seek undo   /       filter

`e` opens the eval-variable picker from `ej`. Filter keys or values, press
Enter, edit `key=value`, and press Enter to apply. Values are read back from r2.

`|` splits the focused frame side by side; `-` splits it top and bottom. The
new frame inherits its command and address. Splits can be nested and resized.
The title's `↻` button cycles print modes; Shift-click cycles backwards.
The `⇄` button links or unlinks a frame's seek. Linked frames follow seeks
from any frame; unlinked frames keep independent offsets.

`y` yanks the byte selection, or one byte without a selection, into r2's yank
buffer. `Y` pastes that buffer at the byte cursor. `m` followed by a key sets
a native visual mark; `'` followed by its key seeks to it.

The decompiler preset is `pdco`, with offsets beside code. Its selectors list
the backends reported by `e cmd.pdc=?` and their options, using the same config
prefixes as iaito. Decompiler choices are independent for each frame.

**Projects** lists binary projects in a filterable HTML dialog. Select a file
and open it, or save the session to a `.r2prj` file. This uses `prj open` and
`prj save`, with no legacy script-project fallback. Notes, frame layout,
addresses, seek links, decompiler choices and visual marks travel inside the
binary project. Custom commands loaded from a project require review before
execution. **Notes** (or `N`) opens the notes editor; drafts are kept locally,
and **Save notes and project** persists them in the binary project file.

**Open file** (or `O`) accepts a local path and lists opened files from `oj`.
It checks the new file, then uses `o--` to close the previous files and clear
their flags and analysis before opening a fresh session. A failed initial open
preserves the existing files.

**r2pm** searches package names and descriptions, filters installed packages,
and provides install, uninstall and database-update actions with command output
and failures. Newly installed native plugins may require restarting r2.

**[r2ai]** appears when the native r2ai plugin is loaded. It opens a tiled chat
frame; click it again or use **+ Chat frame** for another frame. Each frame has
tabs for all conversations and keeps its own selected tab. **+ Conversation**
or `/new name` starts a conversation; `/chat id` (or its name) switches tabs.
Several conversations can run in parallel using r2ai's background task queue.
Each follow-up includes only that conversation's previous messages. Frames can
also show the same conversation. Closing a frame leaves its conversations and
tasks available in the other frames.

**Settings** reads option types and descriptions from r2 and offers the provider,
API type and HTTP backend choices reported by the plugin. **Fetch models** asks
the current provider for model names; custom identifiers remain editable. Save
options individually, including the system and decompiler prompts. Config values
must be a single line. Settings and API keys apply to the current r2 process;
keys are never stored in browser storage. Existing r2ai key files and environment
variables continue to work.

**Prompts** lists templates from `r2ai -qj`, shows their commands and text, and
can edit and save the original `.r2ai.md` file. Saving reports filesystem or HTTP
sandbox failures and detects files changed since opening the editor. Running a
template uses the native `r2ai -q` command at the chat frame's address, with
optional extra instructions. The plugin runs named templates synchronously, so
these can hold up other r2 commands until the response arrives.

Use `/auto message` for tool-assisted work, `/query message` for ordinary chat,
and `/help` for all commands. Pending tools show their name and arguments with
**Approve** and **Decline** controls; `/stop` cancels only the selected task.
The UI reads `r2ai -sj` without purging results and also shows tasks started from
the r2 console. Older plugins without the async queue support ordinary chat but
require an update for parallel requests and auto mode. Conversation history and
drafts last until the page reloads; backend tasks remain owned by r2. Provider
settings apply to new requests. Parallel HTTP tasks need an r2ai build that
snapshots the request configuration; older workers can pick up the console's
provider settings between HTTP requests.

**[r2mcp]** appears when `Lc~r2mcp` reports the native plugin. Its dialog
generates a POSIX shell command and `mcpServers` JSON for an agent to connect to
this r2 HTTP session. The endpoint includes the current host, port and `/cmd`
path; edit it if the agent uses a different route to the server. Choose the
`r2pm -r r2mcp` launcher or an executable path on the agent's machine, such as
`../radare2-mcp/src/r2mcp`.

Feature checkboxes select read-only, raw execution, session and mini tool modes,
prompt loading and analysis behavior. Expand **Tools** to enable or disable
individual tools. The catalog follows r2mcp's mode rules and is refreshed from
the plugin when its output is available; use matching r2mcp versions on both
machines. The generated command keeps the existing session and decompiler.
**Copy instruction** supplies a single-line agent prompt with a `curl -d`
example against the same endpoint. Copy buttons select the text for manual
copying when the browser does not permit clipboard access over HTTP.

r2's default HTTP sandbox blocks opening arbitrary local files, running r2pm
and some binary-project operations. The UI reports these backend errors instead
of pretending the command succeeded. For a trusted local desktop session with
these features enabled, start a loopback-only server explicitly:

    r2 -e http.bind=127.0.0.1 -e http.sandbox=false -e http.root=$PWD/dist -e http.ui=t -c=H /bin/ls

HTTP sandbox permissions are fixed when the server starts; a browser command
cannot change them.

Run `npm test` in `www/t` for the interaction tests. `npm run test:integration`
starts temporary loopback r2 servers to check file replacement, binary project
round trips and r2pm output; it requires a local r2 with binary-project support.
Set `R2AI_PLUGIN=/absolute/path/to/r2ai.dylib` (or `.so`) when running that script
to also test r2ai against a local mock provider. The plugin must match the r2 ABI.
Set `R2MCP_BIN=/absolute/path/to/r2mcp` with the native r2mcp plugin installed to
also test the generated configuration and tool selections against the CLI and
make an MCP call through the running HTTP session.

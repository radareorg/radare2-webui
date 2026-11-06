'use strict';
/* global $, ROOT, r2, strip, esc, uiTools */

// Fallback catalog from radare2-mcp/src/tools.c; mode letters match r2mcp -t.
// The loaded plugin can refresh names, modes and descriptions when stdout capture is available.
const mcpCatalog = [
  ['open_file', 'MN', 'Opens a binary file with radare2 for analysis'],
  ['run_javascript', 'MHXN', "Executes JavaScript code using radare2's qjs runtime"],
  ['run_command', 'MHXN', 'Executes a raw radare2 command directly'],
  ['sql', 'MN', 'Runs one SQL statement through a loaded SQL core plugin such as r2xsql; supports reads and writes'],
  ['run_script', 'MFXN', "Runs a local radare2 command script file through r2's command-file API. The path must satisfy MCP path policy and the active r2 sandbox."],
  ['list_sessions', 'S', 'Lists available r2agent sessions in JSON format'],
  ['open_session', 'S', 'Connects to a remote r2 instance using r2pipe API'],
  ['close_session', 'S', 'Close the currently open remote session'],
  ['list_functions', 'MHRN', 'Lists all functions discovered during analysis'],
  ['list_functions_tree', 'MHRN', 'Lists functions and successors (aflmu)'],
  ['list_libraries', 'MHFRN', 'Lists all shared libraries linked to the binary'],
  ['list_imports', 'MHFRN', 'Lists imported symbols (note: use list_symbols for addresses with sym.imp. prefix)'],
  ['list_exports', 'MHFRN', 'Lists exported symbols from the binary or process'],
  ['list_sections', 'HFRN', 'Displays memory sections and segments from the binary'],
  ['list_memory_maps', 'HFN', 'Lists memory regions of the process with addresses and permissions'],
  ['show_function_details', 'RN', 'Displays detailed information about the current function'],
  ['get_current_address', 'RN', 'Shows the current position and function name'],
  ['show_info', 'MHFRN', 'Displays information about the binary or target process'],
  ['list_symbols', 'MHFRN', 'Shows all symbols (functions, variables, imports) with addresses'],
  ['list_entrypoints', 'MHFRN', 'Displays program entrypoints, constructors and main function'],
  ['list_methods', 'FRN', 'Lists all methods belonging to the specified class'],
  ['list_classes', 'FRN', 'Lists class names from various languages (C++, ObjC, Swift, Java, Dalvik)'],
  ['list_decompilers', 'RN', 'Shows all available decompiler backends'],
  ['rename_flag', 'HN', 'Renames a local variable or data reference within the specified address'],
  ['get_function_prototype', 'RN', 'Retrieves the function signature at the specified address'],
  ['set_comment', 'HN', 'Adds a comment at the specified address'],
  ['list_strings', 'MHFRN', 'Lists strings from data sections with optional regex filter'],
  ['list_all_strings', 'RN', 'Scans the entire binary for strings with optional regex filter'],
  ['analyze', 'MHFN', 'Runs binary analysis with optional depth level'],
  ['xrefs_to', 'MHRN', 'Finds all code references to the specified address'],
  ['decompile_function', 'MHRN', 'Show C-like pseudocode of the function in the given address.'],
  ['list_files', 'MHRN', "Lists files in the specified path using radare2's ls -q command. Files ending with / are directories, otherwise they are files."],
  ['disassemble_function', 'RN', 'Shows assembly listing of the function at the specified address'],
  ['disassemble', 'FRN', 'Disassembles a specific number of instructions from an address'],
  ['calculate', 'MFRN', 'Evaluate a math expression using core->num (r_num_math). Usecases: do proper 64-bit math, resolve addresses for flag names/symbols, and avoid hallucinated results.'],
  ['hexdump', 'FRN', 'Print memory contents in hexdump style at the given address'],
  ['lookup_address', 'FRN', 'Describe what is at a given address (flag name, symbol, module)'],
  ['lookup_export', 'FRN', 'Resolve an export name to its implementation address'],
  ['lookup_symbol', 'FRN', 'Resolve an address to its symbol name']
].map(([name, modes, description]) => ({ name, modes, description }));

const mcp = { available: false, tools: mcpCatalog, excluded: new Set(), initialized: false };
const mcpQuote = (s) => /^[a-zA-Z0-9_./:@=+-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\"'\"'") + "'";
const mcpEndpoint = () => window.location.origin + ROOT + '/cmd';

async function detectMCP () {
  try { mcp.available = /^\s*r2mcp(?:\s|$)/m.test(strip(await r2('Lc~r2mcp'))); } catch (e) { mcp.available = false; }
  $('r2mcpbutton').hidden = !mcp.available;
  return mcp.available;
}

function mcpParseTools (text) {
  return strip(text).split('\n').flatMap((line) => {
    const match = /^\s*(\w+)\s+([MHFRSXN]+)\s+(.+)$/.exec(line);
    return match ? [{ name: match[1], modes: match[2], description: match[3].split('<think>')[0].trim() }] : [];
  });
}

function mcpOptions () {
  const options = {};
  for (const key of ['readonly', 'run', 'sessions', 'mini', 'prompts', 'ignore']) options[key] = $('mcp' + key).checked;
  for (const key of ['launcher', 'executable', 'endpoint', 'content', 'promptdir']) options[key] = $('mcp' + key).value.trim();
  return options;
}

function mcpEligible (options) {
  const modes = (options.readonly ? 'R' : 'H' + (options.mini ? 'M' : '')) + (options.sessions ? 'S' : '');
  return mcp.tools.filter((t) => (!t.modes.includes('X') || options.run) && [...modes].some((mode) => t.modes.includes(mode)));
}

function mcpBuild (options) {
  if (Object.values(options).some((v) => typeof v === 'string' && /[\r\n\0]/.test(v))) throw new Error('Use single-line values');
  const url = new URL(options.endpoint);
  if (!['http:', 'https:'].includes(url.protocol) || url.hash || url.search || !url.pathname.endsWith('/cmd')) throw new Error('Use the HTTP command endpoint, ending in /cmd');
  if (url.username || url.password) throw new Error('Use an endpoint without embedded credentials');
  const command = options.launcher === 'r2pm' ? 'r2pm' : options.executable;
  if (!command) throw new Error('Enter the r2mcp executable path on the agent’s machine');
  const args = options.launcher === 'r2pm' ? ['-r', 'r2mcp'] : [];
  args.push('-u', options.endpoint);
  for (const [key, flag] of [['readonly', '-R'], ['run', '-r'], ['sessions', '-L'], ['mini', '-m'], ['ignore', '-i']]) if (options[key]) args.push(flag);
  if (!options.prompts) args.push('-N');
  else if (options.promptdir) args.push('-P', options.promptdir);
  args.push('-C', options.content || 'text');
  const eligible = mcpEligible(options);
  const excluded = eligible.filter((t) => mcp.excluded.has(t.name));
  // An explicitly empty allowlist entry matches no tool, unlike no -e flags.
  if (!eligible.length || excluded.length === eligible.length) args.push('-e', '');
  else for (const t of excluded) args.push('-E', t.name);
  return {
    command: [command, ...args].map(mcpQuote).join(' '),
    json: JSON.stringify({ mcpServers: { radare2: { command, args } } }, null, 2),
    prompt: 'Use the existing radare2 session at ' + options.endpoint + '. Run commands with curl -sS -d \'ij\' ' + mcpQuote(options.endpoint) + ' (replace ij with the r2 command; use --data-raw for commands beginning with @). Start with ij for context, prefer JSON output commands, and use explicit @ addresses to avoid changing the shared seek. Work on the current session; do not open another binary unless asked.'
  };
}

function mcpRender (drawTools = true) {
  const options = mcpOptions();
  const eligible = mcpEligible(options);
  if (drawTools) $('mcptools').innerHTML = eligible.map((t) => `<label title="${esc(t.description)}"><input type="checkbox" data-mcp-tool="${esc(t.name)}"${mcp.excluded.has(t.name) ? '' : ' checked'}><span>${esc(t.name)}<small>${esc(t.description)}</small></span></label>`).join('');
  $('mcptoolcount').textContent = eligible.filter((t) => !mcp.excluded.has(t.name)).length + ' / ' + eligible.length + ' tools enabled';
  $('mcpexecutable').disabled = options.launcher === 'r2pm';
  $('mcppromptdir').disabled = !options.prompts;
  try {
    const result = mcpBuild(options);
    for (const key of ['command', 'json', 'prompt']) $('mcp' + key).value = result[key];
    $('mcpstatus').textContent = 'Run the command on the agent’s machine, or merge the JSON into its MCP configuration. The server must be reachable from there.';
  } catch (e) {
    for (const key of ['command', 'json', 'prompt']) $('mcp' + key).value = '';
    $('mcpstatus').textContent = e.message;
  }
}

async function mcpCopy (key) {
  const field = $('mcp' + key);
  if (!field.value) return;
  try {
    await window.navigator.clipboard.writeText(field.value);
    $('mcpstatus').textContent = 'Copied ' + (key === 'json' ? 'JSON configuration' : key === 'prompt' ? 'agent instruction' : 'command') + '.';
  } catch (e) {
    field.focus();
    field.select();
    $('mcpstatus').textContent = 'Text selected. Press Ctrl+C or Cmd+C to copy.';
  }
}

async function openMCP () {
  if (!await detectMCP()) return;
  if (!$('notes').hidden) uiTools.rememberNotes();
  for (const id of ['notes', 'manager', 'menu', 'help', 'ai']) $(id).hidden = true;
  uiTools.cancelMark();
  if (!mcp.initialized) {
    $('mcpendpoint').value = mcpEndpoint();
    $('mcplauncher').value = 'r2pm';
    $('mcpexecutable').value = 'r2mcp';
    $('mcpcontent').value = 'text';
    $('mcpprompts').checked = true;
    mcp.initialized = true;
  }
  $('mcp').hidden = false;
  mcpRender();
  $('mcpendpoint').focus();
  try {
    // Empty r2 pipe captures the plugin's stdout without launching a shell.
    const rows = mcpParseTools(await r2('r2mcp |'));
    const catalog = new Map(mcpCatalog.map((t) => [t.name, t]));
    for (const t of rows) catalog.set(t.name, t);
    mcp.tools = [...catalog.values()];
    $('mcpcatalog').textContent = rows.length ? 'Tool catalog refreshed from the plugin; optional tools use the bundled catalog. Match the agent’s r2mcp version to this server.' : 'Using the bundled r2mcp tool catalog. Match the agent’s r2mcp version to this server.';
    mcpRender();
  } catch (e) { $('mcpcatalog').textContent = 'Using the bundled r2mcp tool catalog.'; }
}

$('mcpclose').onclick = () => { $('mcp').hidden = true; $('r2mcpbutton').focus(); };
$('mcpsettings').oninput = mcpRender;
$('mcptools').onchange = (e) => {
  const name = e.target.dataset.mcpTool;
  if (!name) return;
  if (e.target.checked) mcp.excluded.delete(name);
  else mcp.excluded.add(name);
  mcpRender(false);
};
for (const key of ['all', 'none']) {
  $('mcp' + key).onclick = () => {
    for (const t of mcpEligible(mcpOptions())) {
      if (key === 'all') mcp.excluded.delete(t.name);
      else mcp.excluded.add(t.name);
    }
    mcpRender();
  };
}
for (const key of ['command', 'json', 'prompt']) $('mcpcopy' + key).onclick = () => mcpCopy(key);
$('mcpcurrent').onclick = () => { $('mcpendpoint').value = mcpEndpoint(); mcpRender(); };
Object.assign(uiTools, {
  detectMCP,
  openMCP,
  mcpKey: (e) => {
    if ($('mcp').hidden) return false;
    if (e.key === 'Escape') { $('mcpclose').onclick(); e.preventDefault(); }
    return true;
  }
});

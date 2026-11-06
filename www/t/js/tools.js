'use strict';
/* global $, S, PRESETS, PRINT, stepOf, firstAddr, quote, selectionText, functionAction, editComment, renameFunction, xrefsMenu, evalMenu, paneKey, cyclePrint, splitFrame, toggleTie, closePane, motions, byteDrag, endByteDrag, panes, cur:writable, initializing:writable, lastSeek:writable, newPane, seek, setFocus, vis, arrange, r2, runConsole, resetFile, refreshAll, toast, save, strip, file, esc, request, refresh, selectionRange, r2At, address, seekPane, menu, uiTools */

/* Project metadata travels inside the binary project's flag/comment records. */
let activeProject = '';
let projectDirectory = '';
let notesText = '';
let projectEntries = [];
let selectedProject = '';
let packages = [];
let installedPackages = new Set();
let markMode = null;
let projectMarks = [];

const encodeText = (s) => btoa(Array.from(new TextEncoder().encode(s), (n) => String.fromCharCode(n)).join(''));
const r2Arg = (s) => {
  if (/[\r\n\0;|`<>]/.test(s)) throw new Error('Unsupported characters in path');
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
};
const utilityPath = (s) => {
  s = s.replace(/\\/g, '/');
  if (/[\r\n\0;|`<>"#]/.test(s)) throw new Error('Unsupported characters in directory path');
  return s;
};
const cleanOutput = (s) => strip(s).replace(/^(?:WARN|INFO|ERROR|HINT|DEBUG):[^\n]*\n?/gm, '').trim();
const notesKey = () => 'r2t.notes:' + (activeProject || file || 'session');

async function openFileDialog () {
  showManager('files', 'Open file', '<form id="fileopen"><label>Path <input id="filepath" placeholder="/bin/ls" spellcheck="false" autocomplete="off" required></label><button type="submit">Open and replace session</button></form><p>The current files, flags and analysis are replaced after the new path is checked.</p><h3>Opened files</h3><div id="openedfiles" class="managerlist"></div>');
  $('managerstatus').textContent = 'Loading opened files…';
  $('fileopen').onsubmit = (e) => { e.preventDefault(); replaceFile($('filepath').value); };
  $('openedfiles').onclick = (e) => { const b = e.target.closest('[data-file]'); if (b) $('filepath').value = b.dataset.file; };
  try {
    const files = JSON.parse(await r2('oj'));
    $('openedfiles').innerHTML = files.map((f) => `<button type="button" data-file="${esc(f.uri || '')}"><strong>${esc(f.uri || '')}${f.raised ? ' · active' : ''}</strong><span class="detail">fd ${f.fd} · ${f.size} bytes · ${f.writable ? 'read/write' : 'read only'}</span></button>`).join('');
    $('filepath').value = (files.find((f) => f.uri === file) || files.find((f) => f.raised) || {}).uri || '';
    const sandbox = (await r2('e http.sandbox')).trim() === 'true';
    $('managerstatus').textContent = sandbox ? 'r2 HTTP sandbox is enabled and may block opening new files. Server permissions are fixed at startup.' : 'Enter a local path, or click an opened file to use its path.';
    $('filepath').focus();
  } catch (e) { $('managerstatus').textContent = e.message; }
}

async function replaceFile (path) {
  try {
    path = path.trim();
    if (!path) throw new Error('Enter a file path');
    const argument = r2Arg(path);
    const previous = JSON.parse(await r2('oj'));
    $('managerstatus').textContent = 'Checking ' + path + '…';
    const checked = await runConsole(cur, 'o ' + argument, cur && ++cur.navigation);
    const checkedFiles = JSON.parse(await r2('oj'));
    if (!openedTarget(checked, checkedFiles, path, previous)) throw new Error(checked.error || 'r2 did not open the requested file');
    $('managerstatus').textContent = 'Opening a fresh session…';
    const opened = await runConsole(null, 'o--;o ' + argument, null);
    const openedFiles = JSON.parse(await r2('oj'));
    if (!openedTarget(opened, openedFiles, path, [])) throw new Error(opened.error || 'r2 did not reopen the requested file');
    resetFile(opened.addr, opened.info);
    await r2('fv-*');
    await restoreSessionProject();
    await refreshAll();
    $('manager').hidden = true;
    toast('Opened ' + path);
    return true;
  } catch (e) {
    $('managerstatus').textContent = e.message;
    return false;
  }
}

function openedTarget (result, files, path, previous) {
  const core = result.info && result.info.core;
  const descriptor = core && files.find((f) => f.fd === core.fd);
  const fresh = descriptor && !previous.some((f) => f.fd === descriptor.fd && f.uri === descriptor.uri);
  return !!descriptor && (descriptor.uri === path || core.file === path) && (fresh || !result.error);
}

/* A shell command must be the request's first command for r2's HTTP stdout
 * capture to include child-process output. Keep logging and exit-status reads
 * in one queue transaction without adding a seek/color prefix. */
function runShell (command) {
  return r2('e log.cons;e log.quiet', async (state) => {
    const logging = state.trim().split('\n').map((v) => v === 'true' ? 'true' : 'false');
    try {
      await request('e log.cons=true');
      const raw = await request('!' + command + ' 2>&1\n?e __r2pm_exit__;?v $?');
      const marker = raw.lastIndexOf('__r2pm_exit__\n');
      const out = marker < 0 ? raw : raw.slice(0, marker);
      const code = marker < 0 ? 1n : BigInt(raw.slice(marker + '__r2pm_exit__\n'.length).trim());
      const error = (strip(out).match(/^(?:ERROR|FATAL):[^\n]*/m) || [])[0] || (code ? `Command failed (exit ${code}); see output` : '');
      return { out, error };
    } finally {
      await request(`e log.cons=${logging[0]};e log.quiet=${logging[1]}`);
    }
  });
}

function showManager (mode, title, html) {
  $('ai').hidden = true;
  $('mcp').hidden = true;
  markMode = null;
  if (!$('notes').hidden) rememberNotes();
  $('notes').hidden = true;
  $('manager').setAttribute('data-mode', mode);
  $('menu').hidden = true;
  $('help').hidden = true;
  $('managertitle').textContent = title;
  $('managerbody').innerHTML = html;
  $('manager').hidden = false;
}

function rememberNotes () {
  notesText = $('notestext').value;
  try { window.localStorage.setItem(notesKey(), notesText); } catch (e) {}
  $('notesstatus').textContent = 'Draft saved locally. Save the project to keep it in the binary project file.';
}

function openNotes () {
  $('ai').hidden = true;
  $('mcp').hidden = true;
  markMode = null;
  $('manager').hidden = true;
  $('menu').hidden = true;
  $('help').hidden = true;
  try { notesText = window.localStorage.getItem(notesKey()) ?? notesText; } catch (e) {}
  $('notestext').value = notesText;
  $('noteslabel').textContent = activeProject || file || 'Current session';
  $('notesstatus').textContent = activeProject ? 'Notes are included when you save this binary project.' : 'Save a binary project to persist these notes.';
  $('notes').hidden = false;
  $('notestext').focus();
}

function metadataCommand (path) {
  save();
  const data = encodeText(JSON.stringify({ version: 1, path, notes: notesText, layout: S, marks: projectMarks }));
  return `fs+ r2webui;f r2webui.project 0 @ 0;fC r2webui.project base64:${data};fs-`;
}

async function readProjectMetadata () {
  const text = await r2('fs+ r2webui;fC r2webui.project;fs-');
  try { return JSON.parse(text); } catch (e) { return null; }
}

async function restoreSessionProject () {
  const data = await readProjectMetadata();
  if (!data || !data.path || !data.layout || data.layout.file !== file) return;
  activeProject = data.path;
  notesText = typeof data.notes === 'string' ? data.notes : '';
  try { notesText = window.localStorage.getItem(notesKey()) ?? notesText; } catch (e) {}
  restoreWorkspace(data.layout);
}

function restoreWorkspace (layout) {
  if (!layout || !Array.isArray(layout.panes) || !layout.panes.length) return;
  const saved = layout.panes.slice();
  motions.length = 0;
  if (byteDrag) endByteDrag({ pointerId: byteDrag.pointer });
  panes.splice(0).forEach((p) => p.el.remove());
  cur = null;
  const wasInitializing = initializing;
  lastSeek = address(layout.seek || '') || lastSeek;
  initializing = true;
  for (const key of ['tag', 'lay', 'mfact', 'nmaster', 'gcols', 'grows', 'fib', 'splits', 'hist']) {
    if (Object.hasOwn(layout, key)) S[key] = layout[key];
  }
  const tag = S.tag;
  for (const p of saved) {
    if (!p || typeof p.cmd !== 'string') continue;
    S.tag = Number.isInteger(p.tag) && p.tag > 0 && p.tag < 10 ? p.tag : tag;
    const safe = safeProjectCommand(p.cmd);
    const backend = ['pdc', 'pdd', 'pdg', 'pdz', 'r2jadx', 'pd:j'].includes(p.decompiler) ? p.decompiler : 'pdc';
    const pane = newPane(safe ? p.cmd === 'pdc' ? 'pdco' : p.cmd : 'console', false, typeof p.addr === 'string' ? p.addr : seek, p.weight || 1, p.id || 0, 'x', backend, !!p.tied);
    if (!safe) pane.out = 'Saved custom command: ' + p.cmd + '\nPress c to review and run a command.';
  }
  S.tag = tag;
  initializing = wasInitializing;
  setFocus(vis()[0]);
  arrange();
}

/* Presets that open, map or set something when given arguments are only
 * restored verbatim; the rest may carry a size/address argument. */
const VERBATIM = new Set(['o', 'om', 'db', 'CC', 'dpt']);
function safeProjectCommand (command) {
  if (command === 'r2ai') return true;
  const match = /^([\w=]+)(?:\s+[\w.$*()+/-]+)?(?:\s*@\s*[\w.]+)?$/.exec(command.trim());
  if (PRESETS.includes(command.trim())) return true;
  return !!match && !VERBATIM.has(match[1]) && new Set(PRESETS.map((c) => c.split(' ')[0]).concat(['pdc', 'pdf', 'pdi', 'pi'])).has(match[1]);
}

async function loadBinaryProject (path) {
  $('managerstatus').textContent = 'Opening ' + path + '…';
  try {
    const result = await runConsole(cur, 'prj open ' + r2Arg(path), cur && ++cur.navigation);
    if (result.error) throw new Error(result.error);
    resetFile(result.addr, result.info);
    activeProject = path;
    const data = await readProjectMetadata();
    notesText = data && typeof data.notes === 'string' ? data.notes : '';
    if (data && Array.isArray(data.marks)) {
      const commands = data.marks.filter((m) => Number.isInteger(m.key) && m.key >= 0 && m.key < 256 && /^0x[0-9a-f]+$/i.test(m.addr)).map((m) => `fv ${m.key} ${m.addr}`);
      await r2('fv-*' + (commands.length ? ';' + commands.join(';') : ''));
    }
    try { notesText = window.localStorage.getItem(notesKey()) ?? notesText; } catch (e) {}
    if (data) restoreWorkspace(data.layout);
    await refreshAll();
    $('manager').hidden = true;
    toast('Opened ' + path);
  } catch (e) {
    $('managerstatus').textContent = e.message;
  }
}

async function saveBinaryProject (path) {
  try {
    if (!$('notes').hidden) rememberNotes();
    path = path.trim();
    if (!path) throw new Error('Enter a project filename');
    if (!/[\\/]/.test(path)) path = projectDirectory.replace(/\/$/, '') + '/' + path;
    if (!/\.(?:r2prj|rprj|prj|bin)$/i.test(path)) path += '.r2prj';
    $('managerstatus').textContent = 'Saving ' + path + '…';
    projectMarks = (await r2('fv*')).split('\n').map((line) => /^fv (0x[\da-f]+) (0x[\da-f]+)$/i.exec(line)).filter(Boolean).map((m) => ({ key: Number(m[1]), addr: m[2] }));
    const parent = path.slice(0, path.lastIndexOf('/'));
    // Serialize the session's logging settings, rather than runConsole's
    // temporary error capture. Native @e restores capture after saving.
    const logging = (await r2('e log.cons;e log.quiet')).trim().split('\n').map((v) => v.trim() === 'true' ? 'true' : 'false');
    const result = await runConsole(cur, (parent ? 'mkdir -p ' + utilityPath(parent) + ';' : '') + metadataCommand(path) + ';prj save ' + r2Arg(path) + ` @e:log.cons=${logging[0]},log.quiet=${logging[1]}`, cur && ++cur.navigation);
    if (result.error) throw new Error(result.error);
    const info = cleanOutput(await r2('prj info ' + r2Arg(path)));
    if (!info) throw new Error('r2 did not create a binary project. Check the server filesystem permissions.');
    activeProject = path;
    try { window.localStorage.setItem(notesKey(), notesText); } catch (e) {}
    $('notesstatus').textContent = 'Saved notes and layout in ' + path;
    $('managerstatus').textContent = 'Saved ' + path;
    toast('Project saved');
    await listBinaryProjects();
  } catch (e) {
    $('managerstatus').textContent = e.message;
    $('notesstatus').textContent = e.message;
  }
}

async function listBinaryProjects () {
  try {
    projectDirectory = $('projectdir').value.trim() || projectDirectory;
    const entries = await readDirectory(projectDirectory);
    projectEntries = [];
    for (const entry of entries) {
      const name = entry.name;
      if (!name || name === '.' || name === '..') continue;
      const path = projectDirectory.replace(/\/$/, '') + '/' + name;
      if (entry.isdir || entry.type === 'd') {
        const children = await readDirectory(path);
        if (children.some((e) => e.name === 'prj.bin') && cleanOutput(await r2('prj info ' + r2Arg(path + '/prj.bin'))).startsWith('Project {')) projectEntries.push({ name, path: path + '/prj.bin' });
      } else if ((/\.(?:r2prj|rprj|prj)$/i.test(name) || name === 'prj.bin') && cleanOutput(await r2('prj info ' + r2Arg(path))).startsWith('Project {')) projectEntries.push({ name, path });
    }
    projectEntries.sort((a, b) => a.name.localeCompare(b.name));
    drawProjects();
    $('managerstatus').textContent = projectEntries.length ? `${projectEntries.length} binary project${projectEntries.length === 1 ? '' : 's'}` : 'No binary projects here. Enter a filename below to save the current session.';
  } catch (e) {
    $('managerstatus').textContent = 'Cannot list projects: ' + e.message;
  }
}

async function readDirectory (path) {
  const result = await runConsole(cur, 'ls -j ' + utilityPath(path), cur && ++cur.navigation);
  if (result.error) throw new Error(result.error);
  const text = cleanOutput(result.out);
  if (!text) throw new Error('r2 returned no directory listing; check HTTP filesystem permissions');
  return JSON.parse(text);
}

function drawProjects () {
  const query = $('projectfilter').value.toLowerCase();
  $('projectlist').innerHTML = projectEntries.filter((p) => (p.name + ' ' + p.path).toLowerCase().includes(query))
    .map((p) => `<button type="button" class="${p.path === selectedProject ? 'selected' : ''}" data-project="${esc(p.path)}"><strong>${esc(p.name)}</strong><span class="detail">${esc(p.path)}</span></button>`).join('');
}

async function openProjects () {
  selectedProject = '';
  showManager('projects', 'Binary projects', '<label>Directory <input id="projectdir" spellcheck="false"></label><button id="projectreload" type="button">Refresh</button><input id="projectfilter" placeholder="Filter projects" aria-label="Filter projects"><div id="projectlist" class="managerlist"></div><button id="projectopen" type="button" disabled>Open selected project</button><form id="projectsave"><label>Save as <input id="projectname" placeholder="name.r2prj or an absolute path" required spellcheck="false"></label><button type="submit">Save binary project</button></form>');
  $('managerstatus').textContent = 'Loading binary projects…';
  if (!projectDirectory) projectDirectory = (await r2('e dir.projects')).trim();
  $('projectdir').value = projectDirectory;
  $('projectname').value = activeProject;
  $('projectreload').onclick = listBinaryProjects;
  $('projectfilter').oninput = drawProjects;
  $('projectlist').onclick = (e) => {
    const button = e.target.closest('[data-project]');
    if (button) { selectedProject = button.dataset.project; $('projectopen').disabled = false; drawProjects(); }
  };
  $('projectopen').onclick = () => selectedProject && loadBinaryProject(selectedProject);
  $('projectlist').ondblclick = (e) => { const b = e.target.closest('[data-project]'); if (b) loadBinaryProject(b.dataset.project); };
  $('projectsave').onsubmit = (e) => { e.preventDefault(); saveBinaryProject($('projectname').value); };
  await listBinaryProjects();
}

async function saveNotes () {
  rememberNotes();
  if (!activeProject) return openProjects();
  return saveBinaryProject(activeProject);
}

function drawPackages () {
  const words = $('packagefilter').value.toLowerCase().split(/\s+/).filter(Boolean);
  const installedOnly = $('installedonly').checked;
  $('packagelist').innerHTML = packages.filter((p) => (!installedOnly || installedPackages.has(p.name)) && words.every((w) => (p.name + ' ' + p.desc).toLowerCase().includes(w)))
    .map((p) => `<div><span><strong>${esc(p.name)}</strong><span class="detail">${esc(p.desc)}</span></span><button type="button" data-package="${esc(p.name)}" data-action="${installedPackages.has(p.name) ? 'u' : 'i'}">${installedPackages.has(p.name) ? 'Uninstall' : 'Install'}</button></div>`).join('');
}

/* GUI-launched hosts (Finder, Dock, desktop menus) get a minimal PATH, so
 * run r2pm from r2's own prefix and only fall back to a PATH lookup. */
let r2pmPath = '';
async function runR2pm (args) {
  if (!r2pmPath) {
    const prefix = (await r2('e dir.prefix')).trim();
    r2pmPath = prefix ? '"' + utilityPath(prefix) + '/bin/r2pm"' : 'r2pm';
  }
  const result = await runShell(r2pmPath + ' ' + args);
  if (!result.error || r2pmPath === 'r2pm' || !/not found|not recognized|no such file/i.test(strip(result.out))) return result;
  r2pmPath = 'r2pm';
  return runShell('r2pm ' + args);
}

/* The built-in r2pm command needs no shell or PATH; older r2 lacks it. */
async function r2pmList (flag) {
  const builtin = cleanOutput(await r2('r2pm ' + flag));
  if (builtin) return JSON.parse(builtin);
  const result = await runR2pm(flag);
  if (result.error) {
    $('packageoutput').textContent = strip(result.out).trim();
    throw new Error(result.error);
  }
  return JSON.parse(cleanOutput(result.out));
}

async function refreshPackages () {
  $('managerstatus').textContent = 'Loading package database…';
  try {
    packages = await r2pmList('-sj');
    installedPackages = new Set(await r2pmList('-lj'));
    drawPackages();
    $('managerstatus').textContent = `${packages.length} packages · ${installedPackages.size} installed`;
  } catch (e) {
    const sandboxed = (await r2('e http.sandbox').catch(() => '')).trim() === 'true';
    $('managerstatus').textContent = sandboxed
      ? 'r2pm is blocked by the HTTP sandbox. Restart r2 with -e http.sandbox=false to manage packages.'
      : 'Cannot load r2pm: ' + e.message;
  }
}

async function packageAction (action, name = '') {
  if (!['i', 'u', 'U'].includes(action) || (action !== 'U' && !/^[\w.+-]+$/.test(name))) return;
  $('managerstatus').textContent = (action === 'i' ? 'Installing ' : action === 'u' ? 'Uninstalling ' : 'Updating database') + name + '…';
  $('packageoutput').textContent = 'Running r2pm…';
  $('managerbody').querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try {
    const result = await runR2pm(`-${action}${name ? ' ' + name : ''}`);
    $('packageoutput').textContent = strip(result.out).slice(-1000000);
    if (result.error) throw new Error(result.error);
    await refreshPackages();
    decompilerNames = null;
    if (uiTools.detectAI) await uiTools.detectAI();
    if (uiTools.detectMCP) await uiTools.detectMCP();
    $('managerstatus').textContent = action === 'i' ? 'Installed. Restart r2 to load newly installed native plugins.' : 'r2pm operation completed';
  } catch (e) {
    $('managerstatus').textContent = e.message;
  } finally {
    $('managerbody').querySelectorAll('button').forEach((b) => { b.disabled = false; });
  }
}

function openPackages () {
  showManager('packages', 'r2pm packages', '<div class="toolrow"><input id="packagefilter" placeholder="Filter packages by name or description" aria-label="Filter packages"><label><input id="installedonly" type="checkbox"> Installed only</label><button id="packageupdate" type="button">Update database</button><button id="packagereload" type="button">Refresh</button></div><div id="packagelist" class="managerlist"></div><pre id="packageoutput"></pre>');
  $('packagefilter').oninput = drawPackages;
  $('installedonly').onchange = drawPackages;
  $('packagereload').onclick = refreshPackages;
  $('packageupdate').onclick = () => packageAction('U');
  $('packagelist').onclick = (e) => {
    const b = e.target.closest('[data-package]');
    if (b) packageAction(b.dataset.action, b.dataset.package);
  };
  return refreshPackages();
}

const DECOMPILERS = { pdc: 'pdc', pdd: 'r2dec', pdg: 'r2ghidra', pdz: 'retdec', r2ai: 'r2ai', decai: 'decai', r2jadx: 'r2jadx', 'pd:j': 'r2jadx' };
let decompilerNames = null;
const isDecompiler = (p) => /^pdc(?:o)?(?:\s|$)/.test(p.cmd.trim());

function decompilerCommand (p) {
  const backend = p.decompiler || 'pdc';
  const command = backend === 'pdc' ? 'pdco @e:cmd.pdc=pdc' : backend === 'decai' ? 'decai -d' : backend === 'r2ai' ? 'r2ai -d' : backend === 'r2jadx' || backend === 'pd:j' ? 'pd:j' : /^pd[gd]$/.test(backend) ? backend + 'o' : backend;
  return command + p.cmd.trim().replace(/^pdco?/, '');
}

async function updateDecompilerControls (p) {
  if (!p.decompilerBar) return;
  p.decompilerBar.hidden = !isDecompiler(p);
  if (!isDecompiler(p)) return;
  if (!decompilerNames) decompilerNames = r2('e cmd.pdc=?').then((s) => [...new Set(['pdc', ...strip(s).trim().split(/\s+/).filter((n) => /^[\w:.-]+$/.test(n))])]).catch((e) => { decompilerNames = null; throw e; });
  const names = await decompilerNames;
  if (!panes.includes(p) || !isDecompiler(p)) return;
  const backend = names.includes(p.decompiler) ? p.decompiler : 'pdc';
  p.decompiler = backend;
  p.decompilerSelect.innerHTML = names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  p.decompilerSelect.value = backend;
  await updateDecompilerOptions(p);
}

async function updateDecompilerOptions (p) {
  const backend = p.decompiler || 'pdc';
  let values;
  if (backend === 'decai') {
    const script = '(function(){var old=console.log,lines=[];console.log=function(){lines.push(Array.prototype.join.call(arguments,\' \'));};try{var out=r2.cmd(\'decai -e\');if(out)lines.push(out);}finally{console.log=old;}r2.log(lines.join(String.fromCharCode(10)));})()';
    const output = await r2('js base64:' + encodeText(script));
    values = Object.fromEntries(output.split('\n').filter((l) => l.startsWith('decai -e ') && l.includes('=')).map((l) => { const at = l.indexOf('='); return [l.slice(9, at), l.slice(at + 1)]; }));
  } else {
    const all = JSON.parse(await r2('ej'));
    const prefix = (DECOMPILERS[backend] || backend) + '.';
    values = Object.fromEntries(Object.entries(all).filter(([key]) => key.startsWith(prefix)));
  }
  if (p.decompiler !== backend || !panes.includes(p)) return;
  p.decompilerValues = values;
  const keys = Object.keys(values).sort();
  p.decompilerOptions.innerHTML = '<option value="">Options…</option>' + keys.map((k) => `<option value="${esc(k)}">${esc(k)}=${esc(String(values[k]))}</option>`).join('');
  p.decompilerOptions.disabled = !keys.length;
  p.decompilerOptions.title = keys.length ? 'Select an option to edit its value' : 'No options for this decompiler';
}

const byteCursor = (p) => p.selection ? p.selection.head : p.addr;

async function yankBytes (p) {
  if (!p) return;
  const range = selectionRange(p);
  const from = range ? '0x' + range[0].toString(16) : p.addr;
  const length = range ? range[1] - range[0] + 1n : 1n;
  try {
    const result = await runConsole(p, `y ${length} ${from}`, ++p.navigation);
    if (result.error) throw new Error(result.error);
    toast(`Yanked ${length} byte${length === 1n ? '' : 's'} from ${from}`);
  } catch (e) { toast(e.message); }
}

async function pasteBytes (p) {
  if (!p) return;
  try {
    const buffer = JSON.parse(await r2('yj'));
    if (!buffer.bytes) throw new Error('Yank buffer is empty');
    const at = byteCursor(p);
    const result = await runConsole(p, 'yy ' + at, ++p.navigation);
    if (result.error) throw new Error(result.error);
    toast('Pasted ' + buffer.bytes.length / 2 + ' bytes at ' + at);
    await refreshAll();
  } catch (e) { toast(e.message); }
}

function beginMark (p, mode) {
  if (!p) return;
  markMode = { p, mode };
  toast(mode === 'set' ? 'Set visual mark: press a key (Esc cancels)' : 'Jump to visual mark: press its key (Esc cancels)');
}

async function finishMark (key) {
  const pending = markMode;
  markMode = null;
  if (!pending || key === 'Escape' || key.length !== 1 || key.charCodeAt(0) > 255 || !panes.includes(pending.p)) return;
  const { p, mode } = pending;
  const code = key.charCodeAt(0);
  try {
    if (mode === 'set') {
      await r2At(p, `fv ${code} ${byteCursor(p)}`);
      toast(`Mark ${key} set at ${byteCursor(p)}`);
    } else {
      const addr = address(await r2('fv ' + code));
      if (!addr) throw new Error('No visual mark for ' + key);
      await seekPane(p, addr);
    }
  } catch (e) { toast(e.message); }
}

function editDecompilerOption (p) {
  const key = p.decompilerOptions.value;
  p.decompilerOptions.value = '';
  if (!key) return;
  const previous = p.decompilerValues[key];
  menu(key, [], async (value) => {
    try {
      if (/[\r\n\0]/.test(value)) throw new Error('Use a single-line value');
      if (p.decompiler === 'decai') await r2("'decai -e " + key + '=' + value);
      else await r2("'e " + key + '=' + value);
      await updateDecompilerOptions(p);
      toast(`${key}=${p.decompilerValues[key]}`);
      await refresh(p);
    } catch (e) { toast(e.message); }
  }, { raw: true, value: String(previous), selectFrom: 0, hint: 'Enter saves the decompiler option · Esc cancels' });
}

/* Right-click menu: the common actions at the clicked line or byte first, the
 * rest grouped in submenus. Shift+right-click (or any input) keeps the native
 * browser menu. Option toggles keep the menu open so several can be flipped. */
const ctx = { levels: [], row: null };
const hexAddr = (n) => '0x' + n.toString(16);
const paneKind = (p) => !p ? '' : p.cmd === 'console' ? 'console' : isDecompiler(p) ? 'code' : /^\s*(p[di]|agf)/.test(p.cmd) ? 'disasm' : /^\s*px/.test(p.cmd) ? 'hex' : 'list';
const copyText = (s) => window.navigator.clipboard.writeText(s).then(() => toast('Copied ' + (s.length > 40 ? s.slice(0, 40) + '…' : s)), () => toast('Clipboard unavailable'));

function contextTarget (p, e) {
  const range = selectionRange(p);
  const cell = e.target.closest('[data-byte]');
  const link = e.target.closest('a[data-a]');
  const row = e.target.closest('pre > div');
  const t = { link: link && link.dataset.a, row };
  if (cell && range && BigInt(cell.dataset.byte) >= range[0] && BigInt(cell.dataset.byte) <= range[1]) return { ...t, addr: hexAddr(range[0]), size: range[1] - range[0] + 1n };
  if (cell) return { ...t, addr: cell.dataset.byte, byte: cell.dataset.hex };
  const first = row && firstAddr(row.innerHTML);
  return { ...t, addr: first || (paneKind(p) === 'list' || paneKind(p) === 'console' ? t.link : p.addr) };
}

function askWrite (label, hint, write, value = '') {
  menu(label, [], (v) => { if (v) write(v); }, { raw: true, value, hint: hint + ' · Enter writes · Esc cancels' });
}

function writeHex (addr, value) {
  const hex = value.replace(/0x|[^0-9a-f]/gi, '');
  if (!hex || hex.length % 2) toast('Use an even number of hex digits');
  else functionAction('wx ' + hex, addr);
}

const SEP = { sep: true };
const submenu = (label, sub) => ({ label, sub });
const toggle = (key, label) => ({ label, toggle: key, keep: true, run: () => r2('e!' + key).then(refreshAll) });
const choice = (key, value, label) => ({ label, choice: [key, String(value)], keep: true, run: () => r2(`e ${key}=${value}`).then(refreshAll) });

function frameItems (p) {
  return [
    { label: 'Change command…', key: 'c', run: () => paneKey('c') },
    (stepOf(p.cmd) || PRINT.includes(p.cmd)) && { label: 'Next print mode', key: 'p', run: () => cyclePrint(p) },
    { label: 'Filter lines…', key: '/', run: () => paneKey('/') },
    SEP,
    { label: 'Split right', key: '|', run: () => splitFrame('x') },
    { label: 'Split down', key: '-', run: () => splitFrame('y') },
    { label: 'Follow other frames\' seek', check: p.tied, run: () => toggleTie(p) },
    SEP,
    { label: 'All r2 options…', key: 'e', run: () => evalMenu() },
    { label: 'Refresh', key: 'r', run: refreshAll },
    { label: 'Close frame', key: 'q', run: () => closePane(p) }
  ];
}

function contextItems (p, t, header) {
  const kind = paneKind(p);
  const a = t.addr;
  if (header || !a) return frameItems(p);
  const at = (cmd, label) => p.cmd !== cmd && { label, run: () => newPane(cmd, true, a) };
  const flag = { label: 'Add flag…', run: () => menu('Flag name at ' + a, [], (v) => v && functionAction(`f ${v.replace(/[^\w.]/g, '_')} ${t.size || 1}`, a), { raw: true }) };
  const copy = submenu('Copy', [
    { label: 'Address', run: () => copyText(a) },
    t.size ? { label: 'Selected bytes', key: 'copy', run: () => copyText(selectionText(p)) } : t.byte && { label: 'Byte value', run: () => copyText(t.byte) },
    t.row && kind !== 'hex' && { label: kind === 'disasm' ? 'Instruction line' : 'Line', run: () => copyText(t.row.textContent.trim()) }
  ]);
  const patch = submenu('Patch', [
    kind === 'disasm' && { label: 'Assemble…', run: async () => askWrite('Assemble at ' + a, 'Separate instructions with ;', (v) => functionAction(quote('wa ' + v), a), strip(await r2At({ addr: a }, 'pi 1')).trim()) },
    kind === 'disasm' && { label: 'NOP instruction', run: () => functionAction('wao nop', a) },
    kind === 'disasm' && SEP,
    { label: 'Hex bytes…', run: () => askWrite('Hex bytes at ' + a, 'Example: 90 90 cc', (v) => writeHex(a, v), t.size ? selectionText(p) : t.byte || '') },
    { label: 'String…', run: () => askWrite('String at ' + a, 'Writes UTF-8 bytes, no terminator', (v) => functionAction('w6d ' + encodeText(v), a)) },
    { label: 'Wide string…', run: () => askWrite('Wide string at ' + a, 'Writes UTF-16LE', (v) => functionAction(quote('ww ' + v), a)) },
    SEP,
    t.size && t.size <= 65536n && { label: 'Fill selection…', run: () => askWrite(`Fill ${t.size} bytes at ${a}`, 'Hex pattern repeated over the selection', (v) => writeHex(a, v.replace(/[^0-9a-f]/gi, '').repeat(Number(t.size)).slice(0, Number(t.size) * 2))) },
    t.size && { label: 'Zero selection', run: () => functionAction('w0 ' + t.size, a) },
    kind === 'hex' && { label: 'Yank', key: 'y', run: () => yankBytes(p) },
    kind === 'hex' && { label: 'Paste yank', key: 'Y', run: () => pasteBytes(p) },
    SEP,
    toggle('io.cache', 'Keep patches in memory (io.cache)')
  ]);
  const analysis = submenu('Analysis', [
    { label: 'Analyze function', run: () => functionAction('af', a) },
    { label: 'Remove function', run: () => functionAction('af-', a) },
    flag
  ]);
  const open = { label: 'Open at ' + a, sub: [at('pd $R', 'Disassembly'), at('px $R*16', 'Hex dump'), at('agf', 'Function graph'), at('pdco', 'Decompiler')] };
  const frame = { label: 'Frame', sub: frameItems(p) };
  const follow = t.link && t.link !== a && { label: 'Go to ' + t.link, run: () => seekPane(p, t.link) };
  const comment = { label: 'Comment…', key: ';', run: () => editComment(a) };
  const rename = { label: 'Rename function…', key: 'n', run: () => renameFunction(a) };
  const xrefs = { label: 'Xrefs to here', key: 'x', run: () => xrefsMenu(p, a) };
  const head = { header: t.size ? `${a} · ${t.size} bytes` : a };
  if (kind === 'disasm') {
    return [head, follow, comment, rename, xrefs, SEP, copy, patch, analysis, open, SEP,
      submenu('Display', [
        toggle('asm.pseudo', 'Pseudo code syntax'), toggle('asm.emu', 'Emulated values'), toggle('asm.describe', 'Describe opcodes'),
        toggle('asm.comments', 'Comments'), toggle('asm.xrefs', 'Xrefs'), toggle('asm.lines', 'Jump arrows'),
        SEP, choice('asm.syntax', 'intel', 'Intel syntax'), choice('asm.syntax', 'att', 'AT&T syntax'),
        SEP, { label: 'More asm options…', run: () => evalMenu('asm.') }
      ]), frame];
  }
  if (kind === 'hex') {
    return [head, follow, comment, flag, SEP, copy, patch, open, SEP,
      submenu('Display', [
        choice('hex.cols', 8, '8 columns'), choice('hex.cols', 16, '16 columns'), choice('hex.cols', 32, '32 columns'),
        SEP, toggle('hex.pairs', 'Group bytes in pairs'), toggle('hex.header', 'Column header'), toggle('cfg.bigendian', 'Big endian words'),
        SEP, { label: 'More hex options…', run: () => evalMenu('hex.') }
      ]), frame];
  }
  return [head, follow, kind === 'list' && at('pd $R', 'Disassemble here'), comment, rename, xrefs, SEP, copy, analysis, open, SEP, frame];
}

/* Visible rows of a level: known eval keys, without dangling separators. */
function visibleRows (items) {
  const rows = items.map((it, i) => [it, i]).filter(([it]) => it && !it.hidden && !(it.sub && !visibleRows(it.sub).some(([s]) => !s.sep)));
  return rows.filter(([it], j) => !(it.sep && (j === 0 || j === rows.length - 1 || rows[j + 1][0].sep || rows[j - 1][0].sep)));
}
const actionRows = (level) => visibleRows(level.items).filter(([it]) => it.run || it.sub).map(([, i]) => i);

function applyValues (items, values) {
  for (const it of items) {
    if (!it) continue;
    if (it.sub) applyValues(it.sub, values);
    const key = it.toggle || (it.choice && it.choice[0]);
    if (!key) continue;
    it.hidden = !Object.hasOwn(values, key);
    it.check = it.toggle ? values[key] === true || values[key] === 'true' : String(values[key]) === it.choice[1];
  }
}

function drawLevel (l) {
  const level = ctx.levels[l];
  level.el.innerHTML = visibleRows(level.items).map(([it, i]) => {
    if (it.sep) return '<hr>';
    if (it.header) return `<div class="head">${esc(it.header)}</div>`;
    return `<div role="menuitem" data-i="${i}"${it.sub ? ' aria-haspopup="true"' : ''}><span class="chk">${it.check ? '✓' : ''}</span><span>${esc(it.label)}</span><span class="detail">${it.sub ? '▸' : esc(it.key || '')}</span></div>`;
  }).join('');
  markLevel(l);
}

/* Highlight without rebuilding rows, so a click never loses its target. */
function markLevel (l) {
  const level = ctx.levels[l];
  const next = ctx.levels[l + 1];
  level.el.querySelectorAll('[data-i]').forEach((row) => {
    row.classList.toggle('c', +row.dataset.i === level.sel);
    row.classList.toggle('open', !!next && next.parent === +row.dataset.i);
  });
}

function placeLevel (el, x, y, flipX) {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  el.style.left = Math.max(0, x + w > window.innerWidth - 4 ? flipX - w : x) + 'px';
  el.style.top = Math.max(0, Math.min(y, window.innerHeight - h - 4)) + 'px';
}

function openLevel (items, parent, select) {
  const el = document.createElement('div');
  el.className = 'ctxmenu';
  el.dataset.l = ctx.levels.length;
  const level = { items, sel: -1, el, parent };
  ctx.levels.push(level);
  if (select) level.sel = actionRows(level)[0];
  $('ctx').appendChild(el);
  drawLevel(ctx.levels.length - 1);
  return el;
}

function closeLevels (n) {
  while (ctx.levels.length > n) ctx.levels.pop().el.remove();
}

function openSub (l, i, select) {
  const level = ctx.levels[l];
  if (ctx.levels[l + 1] && ctx.levels[l + 1].parent === i) return;
  closeLevels(l + 1);
  const row = level.el.querySelector(`[data-i="${i}"]`);
  const el = openLevel(level.items[i].sub, i, select);
  markLevel(l);
  const r = row.getBoundingClientRect();
  const m = level.el.getBoundingClientRect();
  placeLevel(el, m.right - 2, r.top - 4, m.left + 2);
}

function closeContext () {
  if ($('ctx').hidden) return;
  $('ctx').hidden = true;
  closeLevels(0);
  if (ctx.row) ctx.row.classList.remove('ctx');
  ctx.row = null;
}

function refreshValues () {
  const root = ctx.levels[0];
  return r2('ej').then((out) => {
    if (!root || ctx.levels[0] !== root) return;
    applyValues(root.items, JSON.parse(out));
    ctx.levels.forEach((_, l) => drawLevel(l));
  }).catch(() => {});
}

function openContextMenu (e) {
  const el = e.target.closest && e.target.closest('#wm .pane');
  const p = el && panes.find((q) => q.el === el);
  if (!p || e.shiftKey || e.target.closest('input, select, textarea')) return;
  e.preventDefault();
  closeContext();
  setFocus(p);
  const t = contextTarget(p, e);
  ctx.row = t.row;
  if (ctx.row) ctx.row.classList.add('ctx');
  $('ctx').hidden = false;
  const root = openLevel(contextItems(p, t, !!e.target.closest('header, .decompiler')), -1, false);
  placeLevel(root, e.clientX, e.clientY, e.clientX);
  refreshValues();
}

function activate (l, i) {
  const it = ctx.levels[l].items[i];
  if (!it) return;
  if (it.sub) { openSub(l, i, true); return; }
  if (!it.run) return;
  if (!it.keep) closeContext();
  Promise.resolve().then(it.run).then(() => it.keep && refreshValues()).catch((e) => toast(e.message));
}

function contextKey (e) {
  if ($('ctx').hidden) return false;
  e.preventDefault();
  const l = ctx.levels.length - 1;
  const level = ctx.levels[l];
  const actions = actionRows(level);
  const at = actions.indexOf(level.sel);
  const it = level.items[level.sel];
  if (e.key === 'Escape' || (e.key === 'ArrowLeft' && l > 0)) {
    if (l > 0) { closeLevels(l); markLevel(l - 1); } else closeContext();
  } else if (e.key === 'Enter' || e.key === ' ' || (e.key === 'ArrowRight' && it && it.sub)) {
    activate(l, level.sel);
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Tab') {
    const d = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) ? -1 : 1;
    level.sel = actions[(at < 0 && d < 0 ? actions.length - 1 : at + d + actions.length) % actions.length];
    markLevel(l);
  }
  return true;
}

function contextRow (e) {
  const row = e.target.closest('[data-i]');
  return row ? [+row.closest('.ctxmenu').dataset.l, +row.dataset.i] : null;
}

document.addEventListener('contextmenu', openContextMenu);
document.addEventListener('mousedown', (e) => { if (!e.target.closest || !e.target.closest('#ctx')) closeContext(); }, true);
document.addEventListener('wheel', (e) => { if (!e.target.closest || !e.target.closest('#ctx')) closeContext(); }, true);
$('ctx').onmousedown = (e) => e.preventDefault();
$('ctx').onmouseup = (e) => { const r = e.button === 0 && contextRow(e); if (r) activate(...r); };
$('ctx').onmouseover = (e) => {
  const r = contextRow(e);
  if (!r) return;
  const [l, i] = r;
  const level = ctx.levels[l];
  if (level.sel === i && (ctx.levels.length === l + 1 || ctx.levels[l + 1].parent === i)) return;
  level.sel = i;
  if (level.items[i].sub) openSub(l, i, false);
  else { closeLevels(l + 1); markLevel(l); }
};

Object.assign(uiTools, {
  contextKey,
  openFileDialog,
  openProjects,
  openNotes,
  openPackages,
  rememberNotes,
  saveNotes,
  isDecompiler,
  decompilerCommand,
  updateDecompilerControls,
  editDecompilerOption,
  yankBytes,
  pasteBytes,
  beginMark,
  finishMark,
  restoreSessionProject,
  cancelMark: () => { markMode = null; }
});
uiTools.sessionChanged = () => {
  markMode = null;
  if (!$('notes').hidden) rememberNotes();
  $('notes').hidden = true;
  activeProject = '';
  notesText = '';
};
Object.defineProperty(uiTools, 'markMode', { get: () => markMode });

'use strict';
/* global $, r2, strip, esc, encodeText, uiTools, PANE_ACTIONS, cur, seek, panes, newPane, setFocus, paneTitle */

const ai = { available: false, async: false, options: [], prompts: [], chats: [], selected: 0, next: 1, timer: null, polling: null, view: 'chat' };
const aiChatIds = new Set(['aiconversations', 'aimessages', 'aitool', 'aitooltext', 'aiapprove', 'aidecline', 'aicomposer', 'aiinput', 'aimode', 'aisend', 'aistop', 'aihelp', 'airefresh', 'ainew']);
const aiElement = (id) => ai.frame && aiChatIds.has(id) ? ai.frame.aiElements[id] : $(id);
const aiLive = (state) => ['pending', 'running', 'wait-approve', 'wait-input'].includes(state);
const aiCurrent = () => ai.chats.find((c) => c.id === (ai.frame ? ai.frame.aiChatId : ai.selected));
const aiStatus = (text) => { aiElement('aistatus').textContent = text; if (ai.frame) ai.frame.aiStatus.textContent = text; };
const aiError = (out) => (strip(out).match(/^(?:ERROR|FATAL):[^\n]*/m) || [])[0];
const aiHelp = `/new [name]        Create a conversation
/chats             List conversations
/chat <id or name> Switch conversation
/rename <name>     Rename this conversation
/clear             Clear this conversation (when idle)
/stop              Stop this conversation's task
/auto [message]    Use auto mode with tool approvals
/query [message]   Use ordinary chat mode
/approve /decline  Answer the displayed tool request
/settings          Providers, models, options and system prompts
/prompts           Browse named prompt templates
/prompt <name> [instructions]  Run a named template
/help              Show these commands
//text             Send a message beginning with /

Conversations live in this page until it is reloaded. Each follow-up includes
that conversation's previous messages. Background tasks run in parallel;
named prompt templates use r2ai's synchronous template runner.`;

/* Send arbitrary prose through a base64 JS envelope and a raw r2 command.
 * The leading apostrophe bypasses r2's pipes, substitutions and separators.
 * Keep temporary config, seek and error capture in one queued transaction. */
function aiCommand (command, settings = {}, at = '') {
  if (command.includes('\0')) throw new Error('NUL characters are not supported');
  const script = `(function () {
    var settings = ${JSON.stringify({ 'log.cons': 'true', 'log.quiet': 'false', ...settings })};
    var old = {}, position = r2.cmd('?v $$').trim(), out;
    try {
      Object.keys(settings).forEach(function (key) {
        old[key] = r2.cmd('e ' + key).trim();
        r2.cmd("'e " + key + '=' + settings[key]);
      });
      ${at ? `r2.cmd('ss ' + ${JSON.stringify(at)});` : ''}
      out = r2.cmd(${JSON.stringify("'" + command)});
    } finally {
      r2.cmd('ss ' + position);
      Object.keys(old).reverse().forEach(function (key) { r2.cmd("'e " + key + '=' + old[key]); });
    }
    r2.log(JSON.stringify({out: out}));
  })()`;
  return 'js base64:' + encodeText(script);
}

async function aiRun (command, settings, at) {
  const raw = await r2(aiCommand(command, settings, at));
  let result;
  try { result = JSON.parse(raw); } catch (e) { throw new Error('r2ai command failed: ' + (strip(raw).trim() || 'r2 JavaScript support is required')); }
  if (typeof result.out !== 'string') throw new Error('Invalid r2ai command response');
  const error = aiError(result.out);
  if (error) throw new Error(error);
  return strip(result.out).trim();
}

async function detectAI () {
  try {
    const options = JSON.parse(await r2('e??j r2ai.'));
    ai.options = Array.isArray(options) ? options.filter((o) => /^r2ai\.[\w.]+$/.test(o.name)) : [];
    ai.available = ai.options.some((o) => o.name === 'r2ai.api');
    ai.async = ai.options.some((o) => o.name === 'r2ai.async') && ai.options.some((o) => o.name === 'r2ai.async.purge');
    aiElement('r2aibutton').hidden = !ai.available;
    const entry = PANE_ACTIONS.findIndex((p) => p.value === 'r2ai');
    if (ai.available && entry < 0) PANE_ACTIONS.push({ value: 'r2ai', detail: 'AI conversations, providers, options and prompts' });
    if (!ai.available && entry >= 0) PANE_ACTIONS.splice(entry, 1);
    aiModelLabel();
  } catch (e) { aiElement('r2aibutton').hidden = true; ai.available = false; }
  return ai.available;
}

function aiModelLabel () {
  aiElement('aimodel').textContent = ['r2ai.api', 'r2ai.model'].map((key) => ai.options.find((o) => o.name === key)?.value || '').join(' / ');
}

function aiNewChat (name = '') {
  const id = ai.next++;
  const chat = { id, name: name || 'Conversation ' + id, messages: [], mode: 'query', draft: '', task: null, busy: false };
  ai.chats.push(chat);
  aiSelect(chat.id);
  return chat;
}

function aiSelect (id) {
  const old = aiCurrent();
  if (old) old.draft = aiElement('aiinput').value;
  ai.selected = id;
  if (ai.frame) ai.frame.aiChatId = id;
  aiElement('aiinput').value = aiCurrent()?.draft || '';
  aiElement('aimode').value = aiCurrent()?.mode || 'query';
  aiDraw();
}

function aiDraw () {
  const active = ai.frame;
  ai.frame = null;
  aiDrawView();
  for (const p of panes.filter((p) => p.cmd === 'r2ai' && p.aiElements)) {
    ai.frame = p;
    aiDrawView();
    paneTitle(p);
  }
  ai.frame = active && panes.includes(active) && active.cmd === 'r2ai' ? active : null;
}

function aiDrawView () {
  const chat = aiCurrent();
  const tabs = ai.chats.map((c) => `<button type="button" data-chat="${c.id}" role="tab" aria-selected="${c.id === chat?.id}" class="${c.id === chat?.id ? 'selected' : ''}"><strong>${c.id} · ${esc(c.name)}</strong><span>${esc(c.task?.state || (c.busy ? 'sending' : 'ready'))}</span></button>`).join('');
  if (aiElement('aiconversations').innerHTML !== tabs) aiElement('aiconversations').innerHTML = tabs;
  const log = aiElement('aimessages');
  const bottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
  const html = chat?.messages.map((m) => `<article class="ai-${m.role}"><strong>${m.role === 'user' ? 'You' : m.role === 'assistant' ? 'r2ai' : 'Info'}</strong><pre>${esc(m.content || (chat.busy ? 'Waiting for r2ai…' : 'No output'))}</pre></article>`).join('') || '<p class="aiempty">Start a conversation. Use /new to work on another question in parallel, or /help for commands.</p>';
  if (log.innerHTML !== html) { log.innerHTML = html; if (bottom) log.scrollTop = log.scrollHeight; }
  aiElement('aisend').disabled = !!chat?.busy;
  aiElement('aistop').disabled = !chat?.task || !aiLive(chat.task.state);
  aiElement('aimode').disabled = !ai.async;
  aiElement('aimode').value = chat?.mode || 'query';
  const approval = chat?.task?.state === 'wait-approve';
  aiElement('aitool').hidden = !approval;
  aiElement('aitooltext').textContent = approval ? chat.task.pending_tool + '\n' + (chat.task.pending_tool_args || '') : '';
  aiElement('aiapprove').disabled = aiElement('aidecline').disabled = !!chat?.answering;
}

function aiShow (view) {
  ai.view = view;
  aiElement('aichat').hidden = view !== 'chat';
  aiElement('aiconfig').hidden = view !== 'settings';
  aiElement('aipromptpanel').hidden = view !== 'prompts';
  for (const [id, name] of [['aichattab', 'chat'], ['aisettings', 'settings'], ['aiprompts', 'prompts']]) aiElement('' + id).setAttribute('aria-pressed', String(view === name));
}

async function openAI () {
  if (!await detectAI()) return;
  if (!aiElement('notes').hidden) uiTools.rememberNotes();
  for (const id of ['notes', 'manager', 'menu', 'help', 'ai', 'mcp']) $(id).hidden = true;
  uiTools.cancelMark();
  const p = newPane('r2ai');
  ai.frame = p;
  aiElement('aiinput').focus();
  if (ai.async) await aiPoll();
}

function aiMount (p) {
  if (p.cmd !== 'r2ai') {
    if (p.aiRoot) p.aiRoot.hidden = true;
    p.pre.hidden = false;
    return false;
  }
  p.pre.hidden = true;
  p.decompilerBar.hidden = true;
  if (!p.aiRoot) {
    p.aiRoot = document.createElement('div');
    p.aiRoot.className = 'aiframe';
    p.aiRoot.innerHTML = '<div class="aitoolbar"><button type="button" data-ai="settings">Settings</button><button type="button" data-ai="prompts">Prompts</button><button type="button" data-ai="frame">+ Chat frame</button></div>' + $('aichat').innerHTML.replace(/id="([^"]+)"/g, 'data-ai="$1"') + '<p class="aiframestatus" role="status"></p>';
    p.el.appendChild(p.aiRoot);
    p.aiElements = Object.fromEntries([...aiChatIds].map((id) => [id, p.aiRoot.querySelector('[data-ai="' + id + '"]')]));
    p.aiStatus = p.aiRoot.querySelector('.aiframestatus');
    const activate = () => { setFocus(p); ai.frame = p; };
    p.aiRoot.addEventListener('focusin', activate);
    p.aiRoot.addEventListener('mousedown', activate);
    p.aiRoot.querySelector('[data-ai="settings"]').onclick = () => { activate(); aiSettings(); };
    p.aiRoot.querySelector('[data-ai="prompts"]').onclick = () => { activate(); aiPrompts(); };
    p.aiRoot.querySelector('[data-ai="frame"]').onclick = openAI;
    const active = ai.frame;
    ai.frame = p;
    aiBindChat(p);
    aiNewChat();
    ai.frame = active;
  }
  p.aiRoot.hidden = false;
  aiDraw();
  if (!ai.available) p.aiStatus.textContent = 'r2ai is not loaded in this session.';
  else if (!ai.async) p.aiStatus.textContent = 'Update r2ai for parallel chats and auto mode.';
  aiSchedule();
  return true;
}

function aiSchedule () {
  clearTimeout(ai.timer);
  if (ai.async && (!aiElement('ai').hidden || panes.some((p) => p.cmd === 'r2ai') || ai.chats.some((c) => c.task && aiLive(c.task.state)))) ai.timer = setTimeout(aiPoll, 1200);
}

async function aiPoll () {
  if (!ai.async) return;
  if (ai.polling) return ai.polling;
  ai.polling = (async () => {
    try {
      // Listing normally purges completed tasks. Retain them for other clients.
      const result = JSON.parse(await r2('r2ai -sj @e:r2ai.async.purge=false'));
      if (!Array.isArray(result.tasks)) throw new Error('r2ai returned no task list');
      const tasks = new Map(result.tasks.filter((t) => Number.isSafeInteger(t.id) && t.id > 0).map((t) => [t.id, t]));
      for (const c of ai.chats) {
        if (!c.task || !aiLive(c.task.state)) continue;
        if (!tasks.has(c.task.id)) { c.task.state = 'cancelled'; c.busy = false; c.reply.content += '\nTask is no longer available (removed by another client).'; }
      }
      for (const t of tasks.values()) {
        if (ai.retired.has(t.id)) continue;
        let chat = ai.chats.find((c) => c.task?.id === t.id);
        if (!chat) {
          chat = { id: ai.next++, name: 'Task ' + t.id + ' · ' + t.title.slice(0, 48), messages: [{ role: 'user', content: t.title }], mode: t.kind === 'auto' ? 'auto' : 'query', draft: '' };
          chat.reply = { role: 'assistant', content: '' };
          chat.messages.push(chat.reply);
          ai.chats.push(chat);
        }
        chat.task = t;
        chat.busy = aiLive(t.state);
        chat.reply.content = (t.output || '') + (t.error ? '\nError: ' + t.error : '') + (t.state === 'cancelled' ? '\nCancelled.' : '');
      }
      aiDraw();
    } catch (e) { aiStatus('Cannot refresh r2ai tasks: ' + e.message); }
  })();
  try { await ai.polling; } finally { ai.polling = null; aiSchedule(); }
}

/* Async query tasks have independent messages but no continuation API. Supply
 * only this chat's completed turns as context for each new task. */
function aiContext (chat, text) {
  const history = chat.messages.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: m.content }));
  return history.length ? 'Continue this conversation. Previous messages (JSON):\n' + JSON.stringify(history) + '\n\nUser message:\n' + text : 'User message:\n' + text;
}

async function aiSend (text, template = '', chat = aiCurrent() || aiNewChat(), at = ai.frame?.addr || cur?.addr || seek) {
  if (!ai.available) throw new Error('r2ai is not loaded');
  if (chat.busy) throw new Error('This conversation is busy. Use /new to start another.');
  const context = aiContext(chat, text);
  chat.addr = at;
  const previousTask = chat.task;
  // Retired tasks remain in r2 for other clients; do not reimport them.
  if (previousTask) ai.retired.add(previousTask.id);
  chat.task = null;
  chat.busy = true;
  chat.messages.push({ role: 'user', content: template ? '/prompt ' + template + (text ? ' ' + text : '') : text });
  const reply = { role: 'assistant', content: '' };
  chat.reply = reply;
  chat.messages.push(reply);
  aiDraw();
  aiStatus(template ? 'Running named prompt (the plugin runs templates synchronously)…' : 'Sending…');
  try {
    const command = template ? 'r2ai -q ' + template + (text ? ' ' + text : '') : 'r2ai ' + (chat.mode === 'auto' ? '-a ' : '') + context;
    const settings = { 'r2ai.markdown': 'false', 'r2ai.clippy': 'false' };
    if (ai.async) settings['r2ai.async'] = template ? 'false' : 'true';
    else settings['r2ai.history'] = 'false';
    const out = await aiRun(command, settings, at);
    const match = /^\[async\] task (\d+) queued/m.exec(out);
    if (!template && ai.async) {
      if (!match) throw new Error(out || 'r2ai did not queue a task');
      chat.task = { id: Number(match[1]), state: 'pending' };
      aiStatus('Task ' + chat.task.id + ' queued · /new starts another conversation');
    } else { reply.content = out; chat.busy = false; aiStatus('Ready'); }
  } catch (e) { reply.content = 'Error: ' + e.message; chat.busy = false; aiStatus(e.message); }
  aiDraw();
  if (chat.task) await aiPoll();
}
ai.retired = new Set();

async function aiTaskAction (action) {
  const chat = aiCurrent();
  const task = chat?.task;
  if (!task || !aiLive(task.state)) throw new Error('No active task in this conversation');
  if (action !== 'k' && task.state !== 'wait-approve') throw new Error('This task is not waiting for approval');
  if (chat.answering) return;
  chat.answering = true;
  aiDraw();
  try {
    const out = await aiRun('r2ai -s' + action + ' ' + task.id, {}, chat.addr || seek);
    if (!/^(Killed|Approved|Declined) task /.test(out)) throw new Error(out || 'Task action failed');
    if (action === 'k') { task.state = 'cancelled'; chat.busy = false; chat.reply.content += '\nCancelled.'; }
    aiStatus(out);
    await aiPoll();
  } finally { chat.answering = false; aiDraw(); }
}

async function aiSubmit (text = aiElement('aiinput').value) {
  const input = aiElement('aiinput');
  const at = ai.frame?.addr || cur?.addr || seek;
  text = text.trim();
  if (!text) return;
  try {
    if (text.startsWith('/') && !text.startsWith('//')) {
      const match = /^\/(\S+)\s*([\s\S]*)$/.exec(text);
      const cmd = match?.[1];
      const arg = match?.[2] || '';
      const chat = aiCurrent();
      switch (cmd) {
        case 'new': input.value = ''; aiNewChat(arg); break;
        case 'chat': {
          const found = ai.chats.find((c) => String(c.id) === arg || c.name === arg);
          if (!found) throw new Error('Unknown conversation. Use /chats to list them.');
          input.value = ''; aiSelect(found.id); break;
        }
        case 'chats': aiStatus(ai.chats.map((c) => `${c.id}: ${c.name}`).join('\n')); break;
        case 'rename': if (!arg) throw new Error('Usage: /rename <name>'); chat.name = arg; aiDraw(); break;
        case 'clear':
          if (chat.busy) throw new Error('Stop the task before clearing this conversation');
          if (chat.task) ai.retired.add(chat.task.id);
          chat.messages = []; chat.task = null; aiDraw(); break;
        case 'stop': await aiTaskAction('k'); break;
        case 'approve': await aiTaskAction('y'); break;
        case 'decline': await aiTaskAction('n'); break;
        case 'settings': await aiSettings(); break;
        case 'prompts': await aiPrompts(); break;
        case 'help': aiStatus(aiHelp); break;
        case 'auto': case 'query':
          if (cmd === 'auto' && !ai.async) throw new Error('Update r2ai to use background auto mode');
          chat.mode = cmd; aiElement('aimode').value = cmd;
          if (arg) { input.value = ''; await aiSend(arg); }
          break;
        case 'prompt': {
          const split = /^(\S+)(?:\s+([\s\S]*))?$/.exec(arg);
          if (!split) throw new Error('Usage: /prompt <name> [instructions]');
          if (!ai.prompts.length) await aiLoadPrompts();
          if (!ai.prompts.some((p) => p.name === split[1] && p.valid)) throw new Error('Unknown or invalid prompt');
          input.value = ''; await aiSend(split[2] || '', split[1], chat, at); break;
        }
        default: throw new Error('Unknown command. Use /help, or // to send a literal slash.');
      }
      if (input.value === text) input.value = '';
    } else {
      if (aiCurrent()?.busy) throw new Error('This conversation is busy. Use /new to start another.');
      input.value = '';
      await aiSend(text.startsWith('//') ? text.slice(1) : text);
    }
  } catch (e) { aiStatus(e.message); }
}

async function aiChoices (key) {
  // Only these plugin callbacks treat '?' as a read-only choice query.
  if (!['r2ai.api', 'r2ai.model', 'r2ai.apitype', 'r2ai.http.backend'].includes(key)) return [];
  const out = await aiRun('e ' + key + '=?');
  return [...new Set(out.split('\n').map((s) => s.trim()).filter((s) => s && !/^(?:WARN|INFO|HINT|DEBUG):/.test(s)))];
}

async function aiSettings () {
  $('mcp').hidden = true;
  $('ai').hidden = false;
  aiShow('settings');
  aiStatus('Loading options…');
  try {
    if (!await detectAI()) throw new Error('r2ai is no longer loaded');
    // Some r2 releases double-escape string values in config JSON. Read the
    // actual values separately, preserving quotes, Unicode and backslashes.
    const keys = ai.options.map((o) => o.name);
    const values = JSON.parse(await r2('js base64:' + encodeText(`r2.log(JSON.stringify(${JSON.stringify(keys)}.map(function (key) { return r2.cmd('e ' + key).trim(); })))`)));
    ai.options.forEach((o, i) => { o.value = values[i]; });
    for (const key of ['r2ai.api', 'r2ai.apitype', 'r2ai.http.backend']) {
      const option = ai.options.find((o) => o.name === key);
      if (option) option.options = await aiChoices(key);
    }
    aiDrawOptions();
    aiStatus('Save each changed option to apply it. Model suggestions are fetched on request.');
  } catch (e) { aiStatus(e.message); }
}

function aiDrawOptions () {
  const query = aiElement('aifilter').value.toLowerCase();
  aiElement('aioptions').innerHTML = ai.options.map((o, i) => {
    const choices = o.type === 'bool' ? ['true', 'false'] : o.options;
    const value = String(o.value);
    const id = 'aioption' + i;
    let control;
    if (choices?.length && o.name !== 'r2ai.model') {
      control = `<select id="${id}">${[...new Set([value, ...choices])].map((v) => `<option${v === value ? ' selected' : ''}>${esc(String(v))}</option>`).join('')}</select>`;
    } else if (/\.(system|prompt)$/.test(o.name)) {
      control = `<textarea id="${id}" rows="4" spellcheck="false">${esc(value)}</textarea>`;
    } else {
      control = `<input id="${id}" value="${esc(value)}" spellcheck="false"${o.name === 'r2ai.model' ? ' list="aimodels"' : ''}>`;
    }
    return `<form data-ai-option="${i}"${(o.name + ' ' + o.desc + ' ' + value).toLowerCase().includes(query) ? '' : ' hidden'}><label for="${id}">${esc(o.name)}</label><span class="aioptiondesc">${esc(o.desc || '')} (${esc(o.type)})</span><div>${control}<button type="submit"${o.ro ? ' disabled' : ''}>Save</button>${o.name === 'r2ai.model' ? '<button type="button" id="aimodelload">Fetch models</button><datalist id="aimodels"></datalist>' : ''}</div></form>`;
  }).join('');
  if (aiElement('aimodelload')) {
    aiElement('aimodelload').onclick = async () => {
      aiStatus('Fetching models from the current provider…');
      try {
        const models = await aiChoices('r2ai.model');
        aiElement('aimodels').innerHTML = models.map((m) => `<option value="${esc(m)}"></option>`).join('');
        aiStatus(models.length ? models.length + ' models available; type or choose a model and Save.' : 'No model list returned. You can enter a model identifier manually.');
      } catch (e) { aiStatus(e.message); }
    };
  }
}

async function aiSaveOption (index, value) {
  const option = ai.options[index];
  if (!option || option.ro) throw new Error('Option is read only');
  if (/[\r\n\0]/.test(value)) throw new Error('r2 config values must be a single line');
  if (value.startsWith('?')) throw new Error('Use the choice controls to list values');
  const out = await aiRun('e ' + option.name + '=' + value);
  const actual = (await r2('e ' + option.name)).trim();
  if (actual !== value.trim()) throw new Error(out || 'r2 rejected or normalized the value; reload options to inspect it');
  option.value = actual;
  aiModelLabel();
  if (option.name === 'r2ai.api' || option.name === 'r2ai.baseurl') aiElement('aimodels').innerHTML = '';
  aiStatus('Saved ' + option.name);
}

async function aiLoadPrompts () {
  const result = JSON.parse(await aiRun('r2ai -qj'));
  if (!Array.isArray(result)) throw new Error('This r2ai version does not provide prompt metadata');
  ai.prompts = result.filter((p) => typeof p.name === 'string' && /^[\w.-]+$/.test(p.name));
}

function aiPromptDetail () {
  aiElement('aiprompteditor').hidden = true;
  ai.editing = null;
  const prompt = ai.prompts.find((p) => p.name === aiElement('aipromptselect').value);
  aiElement('aipromptrun').disabled = !prompt?.valid;
  aiElement('aipromptdetail').textContent = prompt ? [prompt.title, prompt.description, 'File: ' + prompt.path, 'Command: ' + prompt.command, prompt.if_command && 'If nonempty: ' + prompt.if_command, prompt.if_empty && 'If empty: ' + prompt.if_empty, prompt.provider && 'Provider: ' + prompt.provider, prompt.model && 'Model: ' + prompt.model, '', prompt.prompt].filter((s) => s !== undefined && s !== false).join('\n') : 'No prompts found. Configure r2ai.promptdir in Settings.';
}

async function aiFile (path, content) {
  if (typeof path !== 'string' || !path.endsWith('.r2ai.md') || path.includes('\0')) throw new Error('Invalid prompt file');
  const script = `try {
    var path = ${JSON.stringify(path)};
    ${content === undefined ? '' : `if (!r2.fdump(${JSON.stringify(content)}, path)) throw new Error('Cannot save prompt; check HTTP filesystem permissions');`}
    r2.log(JSON.stringify({text: r2.fload(path)}));
  } catch (e) { r2.log(JSON.stringify({error: String(e)})); }`;
  const result = JSON.parse(await r2('js base64:' + encodeText(script)));
  if (result.error) throw new Error(result.error);
  if (typeof result.text !== 'string') throw new Error('Cannot read prompt file');
  return result.text;
}

async function aiEditPrompt () {
  const prompt = ai.prompts.find((p) => p.name === aiElement('aipromptselect').value);
  if (!prompt) throw new Error('Select a prompt');
  const original = await aiFile(prompt.path);
  ai.editing = { path: prompt.path, name: prompt.name, original };
  aiElement('aipromptsource').value = original;
  aiElement('aiprompteditor').hidden = false;
  aiStatus('Editing ' + prompt.path);
}

async function aiSavePrompt () {
  const edit = ai.editing;
  if (!edit) throw new Error('Open a template to edit first');
  const content = aiElement('aipromptsource').value.replace(/\r\n/g, '\n');
  if (!content.startsWith('---\n') || !content.slice(4).includes('\n---\n') || content.includes('\0')) throw new Error('Use r2ai Markdown format: --- frontmatter, --- and prompt text');
  if (await aiFile(edit.path) !== edit.original) throw new Error('This template changed on disk. Reopen it before saving.');
  const saved = await aiFile(edit.path, content);
  if (saved !== content) throw new Error('Prompt readback did not match the saved text');
  edit.original = saved;
  await aiLoadPrompts();
  aiStatus('Saved ' + edit.path);
}

async function aiPrompts () {
  $('mcp').hidden = true;
  $('ai').hidden = false;
  aiShow('prompts');
  aiStatus('Loading prompts…');
  try {
    await aiLoadPrompts();
    aiElement('aipromptselect').innerHTML = ai.prompts.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}${p.valid ? '' : ' (invalid)'}</option>`).join('');
    aiElement('aipromptselect').value = ai.prompts[0]?.name || '';
    aiPromptDetail();
    aiStatus('Named templates run their configured r2 commands at the focused frame address.');
  } catch (e) { aiStatus(e.message); }
}

function aiBind () {
  const action = (id, fn) => { $(id).onclick = () => Promise.resolve().then(fn).catch((e) => aiStatus(e.message)); };
  action('aiclose', () => { aiElement('ai').hidden = true; aiElement('r2aibutton').focus(); });
  action('aichattab', () => { $('ai').hidden = true; if (ai.frame) { setFocus(ai.frame); aiElement('aiinput').focus(); } else openAI(); });
  action('aisettings', aiSettings);
  action('aiprompts', aiPrompts);
  action('aiconfigreload', aiSettings);
  action('aipromptreload', aiPrompts);
  action('aipromptedit', aiEditPrompt);
  action('aipromptsave', aiSavePrompt);
  action('aipromptcancel', aiPromptDetail);
  action('aipromptrun', async () => {
    const prompt = ai.prompts.find((p) => p.name === aiElement('aipromptselect').value && p.valid);
    if (!prompt) throw new Error('Select a valid prompt');
    $('ai').hidden = true;
    await aiSend(aiElement('aipromptinstructions').value, prompt.name);
  });
  aiElement('aipromptselect').onchange = aiPromptDetail;
  aiElement('aifilter').oninput = () => {
    const query = aiElement('aifilter').value.toLowerCase();
    aiElement('aioptions').querySelectorAll('form').forEach((form) => { form.hidden = !form.textContent.toLowerCase().includes(query); });
  };
  aiElement('aioptions').onsubmit = async (e) => {
    e.preventDefault();
    const index = Number(e.target.dataset.aiOption);
    try { await aiSaveOption(index, aiElement('aioption' + index).value); } catch (e) { aiStatus(e.message); }
  };
  aiElement('aikeyform').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const provider = ai.options.find((o) => o.name === 'r2ai.api')?.value;
      const key = aiElement('aikey').value.trim();
      if (!/^[\w-]+$/.test(provider) || !key || /[\r\n\0]/.test(key)) throw new Error('Enter a single-line API key for the selected provider');
      const variable = provider.toUpperCase() + '_API_KEY';
      const script = `r2.cmd(${JSON.stringify("'%" + variable + '=' + key)}); r2.log(JSON.stringify(r2.cmd(${JSON.stringify('%' + variable)}).trim() === ${JSON.stringify(key)}));`;
      if (JSON.parse(await r2('js base64:' + encodeText(script))) !== true) throw new Error('r2 did not set the session API key');
      aiElement('aikey').value = '';
      aiStatus('API key set for this r2 process.');
    } catch (e) { aiStatus(e.message); }
  };
}

function aiBindChat (frame = null) {
  const activate = () => { ai.frame = frame; };
  const action = (id, fn) => { aiElement(id).onclick = () => { activate(); Promise.resolve().then(fn).catch((e) => aiStatus(e.message)); }; };
  action('ainew', () => aiNewChat());
  action('aihelp', () => aiStatus(aiHelp));
  action('airefresh', aiPoll);
  action('aistop', () => aiTaskAction('k'));
  action('aiapprove', () => aiTaskAction('y'));
  action('aidecline', () => aiTaskAction('n'));
  aiElement('aiconversations').onclick = (e) => { activate(); const button = e.target.closest('[data-chat]'); if (button) aiSelect(Number(button.dataset.chat)); };
  aiElement('aimode').onchange = () => { activate(); aiCurrent().mode = aiElement('aimode').value; };
  aiElement('aicomposer').onsubmit = (e) => { activate(); e.preventDefault(); aiSubmit(); };
  aiElement('aiinput').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { activate(); e.preventDefault(); aiSubmit(); } };
}

aiBind();
aiBindChat();
Object.assign(uiTools, {
  detectAI,
  openAI,
  aiMount,
  aiFocus: (p) => { if (p?.cmd === 'r2ai') ai.frame = p; },
  aiKey: (e) => {
    if (aiElement('ai').hidden) return false;
    if (e.key === 'Escape') { aiElement('ai').hidden = true; aiElement('r2aibutton').focus(); e.preventDefault(); }
    return true;
  }
});

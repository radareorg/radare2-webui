import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { request as httpRequest, createServer as httpServer } from 'node:http';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '');
const source = ['t.js', 'tools.js', 'r2ai.js', 'r2mcp.js'].map((n) => readFileSync(root + '/www/t/js/' + n, 'utf8')).join('\n');
const directory = mkdtempSync(join(tmpdir(), 'r2t-http-projects-'));
const children = new Set();
process.on('exit', () => { for (const child of children) child.kill('SIGTERM'); });

// r2 emits LF in Content-Type; match the browser's tolerant header parser.
function webFetch (url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: options.method || 'GET', headers: { ...options.headers, ...(options.body ? { 'Content-Length': Buffer.byteLength(options.body) } : {}) }, insecureHTTPParser: true }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, text: async () => body }));
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

async function start (grain, plugin = '') {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn('r2', ['-N', '-q', '-e', 'http.bind=127.0.0.1', '-e', 'http.port=' + port, '-e', 'http.maxport=' + port, '-e', grain === 'trusted' ? 'http.sandbox=false' : 'http.sandbox.grain=' + grain, '-e', 'dir.projects=' + directory, '-e', 'http.root=' + root + '/dist', '-e', 'http.ui=t', ...(plugin ? ['-c', 'L ' + plugin] : []), '-c', '=h', 'malloc://128'], { stdio: ['ignore', 'ignore', 'pipe'] });
  children.add(child);
  child.on('exit', () => children.delete(child));
  let logs = '';
  child.stderr.on('data', (b) => { logs = (logs + b.toString()).slice(-4000); });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(logs);
    try {
      const response = await webFetch(base + '/cmd', { method: 'POST', body: '?v $$' });
      if (response.ok) break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  const nodes = new Map();
  const node = () => ({ hidden: true, value: '', textContent: '', innerHTML: '', children: [], style: {}, focus () {}, classList: { add () {}, remove () {}, toggle () {} }, setAttribute () {}, querySelectorAll () { return []; } });
  const context = vm.createContext({
    window: { location: { pathname: '/t/index.html', origin: 'http://localhost:9090' }, localStorage: { getItem () { return null; }, setItem () {} } },
    document: { addEventListener () {}, getElementById (id) { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); } },
    fetch: (url, options) => webFetch(base + url, { ...options, headers: { Referer: base + '/' } }),
    setTimeout,
    clearTimeout,
    URL,
    TextEncoder,
    TextDecoder,
    btoa,
    atob
  });
  vm.runInContext(source + `
    seek = '0x0';
    lastSeek = seek;
    initializing = false;
    globalThis.api = { r2, runConsole, saveBinaryProject, loadBinaryProject, openProjects, readProjectMetadata, runShell, replaceFile, openFileDialog,
      mcp, detectMCP, openMCP, mcpOptions, mcpBuild, mcpEligible, mcpParseTools, mcpCopy, mcpEndpoint,
      ai, detectAI, aiRun, aiNewChat, aiSelect, aiSend, aiPoll, aiTaskAction, aiSaveOption, aiSettings, aiPrompts, aiChoices, aiFile, aiEditPrompt, aiSavePrompt,
      setNotes: (s) => { notesText = s; }, getNotes: () => notesText,
      state: () => ({ seek, file }) };
  `, context);
  return { child, api: context.api, nodes, base, el: (id) => context.document.getElementById(id), logs: () => logs };
}

const blocked = await start('none');
try {
  const result = await blocked.api.runConsole(null, 'o /bin/ls', null);
  assert.match(result.error, /sandbox|disabled|Cannot open/i);
  console.log('Default HTTP sandbox: file-open denial is returned to the UI.');
} finally { blocked.child.kill('SIGTERM'); }

const allowed = await start('trusted');
try {
  const result = await allowed.api.runConsole(null, 'o /bin/ls', null);
  assert.equal(result.error, '', result.out);
  assert.equal(allowed.api.state().file, '/bin/ls');
  assert.equal((await allowed.api.r2('?v $$')).trim(), allowed.api.state().seek);
  console.log('File open over HTTP: new file and restored backend seek verified.');
  await allowed.api.openProjects();
  allowed.api.setNotes('Project notes: café 🐈\nTODO: inspect sym.func.1000042ec');
  const path = directory + '/session.r2prj';
  const logging = await allowed.api.r2('e log.cons;e log.quiet');
  await allowed.api.saveBinaryProject(path);
  assert.match(allowed.nodes.get('notesstatus')?.textContent || '', /Saved /);
  assert.equal(readFileSync(path).subarray(0, 4).toString(), 'RPRJ', allowed.nodes.get('managerstatus')?.textContent);
  await allowed.api.r2('fs+ r2webui;f- r2webui.project;fs-');
  await allowed.api.loadBinaryProject(path);
  assert.equal(allowed.api.getNotes(), 'Project notes: café 🐈\nTODO: inspect sym.func.1000042ec', allowed.nodes.get('managerstatus')?.textContent);
  // Loading outside runConsole exposes settings actually serialized in the file.
  await allowed.api.r2('prj open "' + path + '"');
  assert.equal(await allowed.api.r2('e log.cons;e log.quiet'), logging);
  console.log('Binary project save/open over HTTP: Unicode notes survived in the native binary file.');
  const listing = await allowed.api.runShell('r2pm -lj');
  assert.equal(listing.error, '', listing.out);
  const cleaned = listing.out.replace(/^(?:WARN|INFO|ERROR|HINT|DEBUG):[^\n]*\n?/gm, '').trim();
  assert.ok(Array.isArray(JSON.parse(cleaned)));
  console.log('r2pm installed-package JSON is captured through the real HTTP command route.');
  await allowed.api.r2('f old_only 1 @ 0x100000960;af+ 0x100000960 old_function');
  const beforeFiles = await allowed.api.r2('oj');
  await allowed.api.replaceFile('/tmp/no-such-r2t-file');
  assert.equal(await allowed.api.r2('oj'), beforeFiles);
  assert.match(await allowed.api.r2('fj'), /old_only/);
  await allowed.api.replaceFile('/bin/cat');
  assert.equal(allowed.api.state().file, '/bin/cat', allowed.nodes.get('managerstatus')?.textContent);
  assert.doesNotMatch(await allowed.api.r2('oj'), /malloc:\/\/128|\/bin\/ls/);
  assert.doesNotMatch(await allowed.api.r2('fj'), /old_only/);
  assert.doesNotMatch(await allowed.api.r2('aflj'), /old_function/);
  console.log('Open-file replacement verified: failed paths preserve files; successful opens remove old files, flags and analysis.');
  if (process.env.R2MCP_BIN) {
    assert.equal(await allowed.api.detectMCP(), true, 'Load the native r2mcp plugin to test its UI');
    await allowed.api.openMCP();
    assert.match(allowed.el('mcpcommand').value, /\/cmd/);
    const options = { ...allowed.api.mcpOptions(), launcher: 'executable', executable: process.env.R2MCP_BIN, endpoint: allowed.base + '/cmd', prompts: false };
    const cli = (o, extra = [], input = '') => {
      const config = JSON.parse(allowed.api.mcpBuild(o).json).mcpServers.radare2;
      const result = spawnSync(config.command, [...config.args, ...extra], { input, encoding: 'utf8', timeout: 15000 });
      assert.equal(result.status, 0, result.stderr || result.error?.message);
      return result.stdout;
    };
    for (const flags of [{}, { run: true, sessions: true }, { readonly: true, run: true }, { mini: true, run: true }]) {
      const o = { ...options, ...flags };
      const actual = allowed.api.mcpParseTools(cli(o, ['-t'])).map((t) => t.name).sort();
      const expected = allowed.api.mcpEligible(o).map((t) => t.name).sort();
      assert.deepEqual([...actual], [...expected]);
    }
    allowed.api.mcp.excluded.add('set_comment');
    assert.doesNotMatch(cli(options, ['-t']), /^set_comment\s/m);
    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'r2t-test', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'show_info', arguments: {} } }
    ];
    const replies = cli(options, [], messages.map((m) => JSON.stringify(m)).join('\n') + '\n');
    const info = replies.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line)).find((reply) => reply.id === 2);
    assert.ok(info?.result && !info.result.isError, replies);
    assert.match(JSON.stringify(info.result), /\/bin\/cat/);
    for (const t of allowed.api.mcpEligible(options)) allowed.api.mcp.excluded.add(t.name);
    assert.equal(allowed.api.mcpParseTools(cli(options, ['-t'])).length, 0);
    console.log('r2mcp HTTP: generated config, tool modes/exclusions, disabling every tool and a real MCP show_info call verified.');
  }
  if (process.argv.includes('--serve')) {
    console.log('LIVE_UI=' + allowed.base + '/t/index.html');
    process.on('SIGINT', () => { allowed.child.kill('SIGTERM'); process.exit(0); });
    await new Promise(() => {});
  }
} finally { allowed.child.kill('SIGTERM'); }

// Opt in with a plugin built for this r2 ABI. All model traffic stays on loopback.
if (process.env.R2AI_PLUGIN) {
  const calls = [];
  const pending = [];
  const mock = httpServer({ insecureHTTPParser: true }, (req, res) => {
    if (req.url.endsWith('/models')) { res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] })); return; }
    let body = '';
    req.on('data', (b) => { body += b; });
    req.on('end', () => { calls.push(JSON.parse(body)); pending.push(res); });
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const h = await start('trusted', process.env.R2AI_PLUGIN);
  const waitFor = async (predicate) => {
    for (let i = 0; i < 150; i++) { if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 30)); }
    throw new Error('Timed out waiting for mock provider: ' + h.logs());
  };
  const answer = (content) => pending.shift().end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  const finish = async (chat) => {
    for (let i = 0; i < 150 && chat.busy; i++) { await new Promise((resolve) => setTimeout(resolve, 30)); await h.api.aiPoll(); }
    assert.equal(chat.busy, false, chat.reply.content);
  };
  try {
    assert.equal(await h.api.detectAI(), true, h.logs());
    const set = async (key, value) => h.api.aiSaveOption(h.api.ai.options.findIndex((o) => o.name === key), value);
    await set('r2ai.api', 'lmstudio');
    await set('r2ai.model', 'fixture-model');
    await set('r2ai.baseurl', 'http://127.0.0.1:' + mock.address().port + '/v1');
    await set('r2ai.http.backend', 'socket');
    await set('r2ai.http.max_retries', '0');
    await set('r2ai.system', 'Be helpful; do not execute `commands` | <html> "café"');
    assert.match(await h.api.r2('e r2ai.system'), /Be helpful; do not execute/);
    await assert.rejects(set('r2ai.api', 'not-a-provider'), /Invalid provider/);
    assert.ok((await h.api.aiChoices('r2ai.api')).includes('openapi'));
    assert.ok((await h.api.aiChoices('r2ai.model')).includes('fixture-model'));
    const a = h.api.aiNewChat('first');
    await h.api.aiSend('FIRST; f injected 1\n`?e unsafe` | !bad "café"');
    const b = h.api.aiNewChat('second');
    await h.api.aiSend('SECOND');
    await waitFor(() => calls.length === 2);
    assert.equal(a.busy, true);
    assert.equal(b.busy, true);
    assert.equal(JSON.parse(await h.api.r2('fj')).some((f) => f.name === 'injected'), false);
    answer('First answer'); answer('Second answer');
    await finish(a); await finish(b);
    assert.equal(a.reply.content.trim(), 'First answer');
    assert.equal(b.reply.content.trim(), 'Second answer');
    assert.equal((await h.api.r2('e r2ai.async')).trim(), 'false');
    assert.equal((await h.api.r2('e r2ai.async.purge')).trim(), 'true');
    h.api.aiSelect(a.id);
    await h.api.aiSend('FOLLOWUP');
    await waitFor(() => calls.length === 3);
    const continuation = JSON.stringify(calls[2].messages);
    assert.match(continuation, /First answer/);
    assert.doesNotMatch(continuation, /SECOND|Second answer/);
    answer('Follow-up answer'); await finish(a);
    assert.equal(h.api.ai.chats.length, 2);
    console.log('r2ai HTTP: parallel tasks, isolated follow-ups, Unicode and command quoting verified against a local provider.');
    await set('r2ai.promptdir', directory);
    writeFileSync(join(directory, 'fixture.r2ai.md'), '---\ntitle: Fixture\ncommand: ?e context\n---\nExplain this context.\n');
    await h.api.aiPrompts();
    assert.ok(h.api.ai.prompts.some((p) => p.name === 'fixture'));
    const prompting = h.api.aiSend('Extra instructions', 'fixture');
    await waitFor(() => calls.length === 4);
    answer('Prompt result'); await prompting;
    assert.equal(a.reply.content, 'Prompt result');
    assert.match(JSON.stringify(calls[3].messages), /context/);
    console.log('r2ai HTTP: dynamic options/model listing and native named prompt execution verified.');
    await h.api.aiEditPrompt();
    const edited = h.nodes.get('aipromptsource').value + 'Extra text: café; `literal` | <tag>\n';
    h.nodes.get('aipromptsource').value = edited;
    await h.api.aiSavePrompt();
    assert.equal(readFileSync(join(directory, 'fixture.r2ai.md'), 'utf8'), edited);
    writeFileSync(join(directory, 'fixture.r2ai.md'), edited + 'Changed externally\n');
    await assert.rejects(h.api.aiSavePrompt(), /changed on disk/);
    await h.api.aiSettings();
    assert.equal(h.api.ai.options.find((o) => o.name === 'r2ai.system').value, 'Be helpful; do not execute `commands` | <html> "café"');
    h.el('aikey').value = 'local-fixture-secret';
    await h.nodes.get('aikeyform').onsubmit({ preventDefault () {} });
    assert.equal(h.nodes.get('aikey').value, '', h.nodes.get('aistatus').textContent);
    assert.equal((await h.api.r2('%LMSTUDIO_API_KEY')).trim(), 'local-fixture-secret');
    console.log('r2ai HTTP: template editing, conflict detection, config readback and session-key setting verified.');
  } finally {
    h.api.ai.async = false;
    clearTimeout(h.api.ai.timer);
    h.child.kill('SIGTERM');
    for (const res of pending) res.destroy();
    await new Promise((resolve) => mock.close(resolve));
  }
}

import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const common = readFileSync(new URL('../lib/js/panels/common.js', import.meta.url), 'utf8');
const comments = readFileSync(new URL('../lib/js/panels/comments_panel.js', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../lib/js/panels/settings_panel.js', import.meta.url), 'utf8');
const decompiler = readFileSync(new URL('../lib/js/panels/decompiler_panel.js', import.meta.url), 'utf8');

function evaluate(code, values = {}, sources = [common]) {
	const context = vm.createContext({ URL, TextEncoder, TextDecoder, btoa, atob,
		location: { href: 'http://localhost:9090/p/' }, ...values });
	for (const source of sources) vm.runInContext(source, context);
	return vm.runInContext(code, context);
}

test('radare2 JSON preserves full-width integer addresses and leaves strings intact', () => {
	const payload = '{"addr":18446744073709551600,"size":128,"name":"literal 18446744073709551600"}';
	const result = evaluate('parseR2JSON(payload)', { payload });
	assert.equal(result.addr, '18446744073709551600');
	assert.equal(result.size, 128);
	assert.equal(result.name, 'literal 18446744073709551600');
	assert.equal(evaluate('hex(parseR2JSON(payload).addr)', { payload }), '0xfffffffffffffff0');
	assert.equal(evaluate('hex("18446744073709551615")'), '');
	const legacyJSON = { parse: (text, reviver) => JSON.parse(text, reviver ? (key, value) => reviver(key, value) : undefined) };
	assert.equal(evaluate('hex(parseR2JSON(payload).addr)', { payload, JSON: legacyJSON }), '0xfffffffffffffff0');
});

test('syntax colors preserve contrast without setting interface colors', () => {
	const styles = new Map([
		['--bg', '#14171c'], ['--raised', '#21262f'], ['--selection', '#243b58'], ['--text', '#e5eaf1']
	]);
	const values = {
		matchMedia: () => ({ addEventListener() {} }),
		root: { style: { setProperty: (key, value) => styles.set(key, value) } },
		getComputedStyle: () => ({ getPropertyValue: key => styles.get(key) }),
		state: { palette: { 'gui.background': [117, 191, 74], 'widget.bg': [117, 191, 74], addr: [0, 0, 0] } }
	};
	evaluate('applyPalette()', values, [common, settings]);
	assert.equal(styles.get('--bg'), '#14171c');
	assert.equal(styles.get('--raised'), '#21262f');
	assert.equal(styles.has('--syntax-gui-background'), false);
	assert.notEqual(styles.get('--syntax-addr'), '#000000');
});

test('decompiler annotations use byte offsets and escape returned code', () => {
	const code = 'café <x>';
	const data = { code, annotations: [{ start: 6, end: 9, type: 'offset', offset: '18446744073709551600' }] };
	const html = evaluate('decompilerText(data)', { data }, [common, decompiler]);
	assert.match(html, /^café <span [^>]+data-address="0xfffffffffffffff0"[^>]+>&lt;x&gt;<\/span>$/);
});

test('comments decode escaped UTF-8 while preserving literal backslashes', () => {
	const comment = String.raw`caf\xc3\xa9\npath\\x41`;
	assert.equal(evaluate('commentText(comment)', { comment }, [common, comments]), 'café\npath\\x41');
});

test('command requests are ordered and canceled reads do not reach the server', async () => {
	const seen = [];
	const controller = new AbortController();
	const fetch = async (endpoint, request) => {
		assert.equal(endpoint.href, 'http://localhost:9090/cmd');
		assert.equal(request.method, 'POST');
		seen.push(request.body);
		return { ok: true, text: async () => request.body };
	};
	const result = await evaluate(`(async () => {
		const first = command('first');
		const skipped = command('stale', controller.signal).catch(error => error.name);
		controller.abort();
		return Promise.all([first, skipped, command('third')]);
	})()`, { fetch, controller });
	assert.deepEqual(seen, ['first', 'third']);
	assert.deepEqual(Array.from(result), ['first', 'AbortError', 'third']);
});

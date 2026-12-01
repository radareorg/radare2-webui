import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const common = readFileSync(new URL('../lib/js/panels/common.js', import.meta.url), 'utf8');
const comments = readFileSync(new URL('../lib/js/panels/comments_panel.js', import.meta.url), 'utf8');
const settings = readFileSync(new URL('../lib/js/panels/settings_panel.js', import.meta.url), 'utf8');
const decompiler = readFileSync(new URL('../lib/js/panels/decompiler_panel.js', import.meta.url), 'utf8');
const decompilerColors = readFileSync(new URL('../lib/js/panels/decompiler_colors.js', import.meta.url), 'utf8');
const structs = readFileSync(new URL('../lib/js/panels/structs.js', import.meta.url), 'utf8');
const scrolling = readFileSync(new URL('../lib/js/panels/scroll.js', import.meta.url), 'utf8');
const entropy = readFileSync(new URL('../lib/js/panels/entropy_panel.js', import.meta.url), 'utf8');

function evaluate(code, values = {}, sources = [common]) {
	const context = vm.createContext({ URL, TextEncoder, TextDecoder, btoa, atob,
		localStorage: { getItem: () => null }, location: { href: 'http://localhost:9090/p/' }, ...values });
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
	const html = evaluate('decompilerText(data)', { data }, [common, decompilerColors, decompiler]);
	assert.match(html, /data-line-address="0xfffffffffffffff0"/);
	assert.match(html, /café <span [^>]+data-address="0xfffffffffffffff0"[^>]+>&lt;x&gt;<\/span>/);
});

test('native syntax annotations color source within clickable address ranges', () => {
	const data = { code: 'é <type>\nreturn 1', annotations: [
		{ start: 3, end: 9, type: 'syntax_highlight', syntax_highlight: 'datatype' },
		{ start: 3, end: 18, type: 'offset', offset: '0x4100' },
		{ start: 10, end: 16, type: 'syntax_highlight', syntax_highlight: 'keyword' }
	] };
	const html = evaluate('decompilerText(data)', { data }, [common, decompilerColors, decompiler]);
	assert.equal((html.match(/data-line-address="0x4100"/g) || []).length, 2);
	assert.match(html, /var\(--syntax-var-type, var\(--text\)\)">&lt;type&gt;<\/span>/);
	assert.match(html, /var\(--syntax-pop, var\(--text\)\)">return<\/span>/);
});

test('native terminal colors map to the active palette at UTF-8 byte offsets', () => {
	const output = 'é \x1b[38;2;12;34;56m1\x1b[39m + \x1b[38;5;196m2\x1b[0m';
	const result = evaluate('colorizedCode(output, { num:[12,34,56] }, color => color)', {
		output, matchMedia: () => ({ addEventListener() {} })
	}, [common, settings, decompilerColors]);
	assert.equal(result.code, 'é 1 + 2');
	assert.equal(result.styles[0].start, 3);
	assert.equal(result.styles[0].end, 4);
	assert.equal(result.styles[0].color, 'var(--syntax-num, var(--text))');
	assert.equal(result.styles[1].color, '#ff0000');
});

test('struct overlays preserve backend offsets, nested ranges and byte order', () => {
	const outer = { name: 'Header', fields: [
		{ name: 'kind', type: 'uint8_t', offset: 0, size: 1 },
		{ name: 'payload', type: 'struct Inner', offset: 4, size: 4 }
	] };
	const inner = { name: 'Inner', fields: [{ name: 'id', type: 'uint16_t', offset: 2, size: 2 }] };
	const result = evaluate(`(() => {
		const layout = structLayout(outer, new Map([['Inner', inner]]), '0xffffffffffffe000');
		const field = overlayFields(layout).at(-1);
		return { name: field.path, start: hex(field.start), end: hex(layout.end),
			little: formatField(field, () => [1, 2], false), big: formatField(field, () => [1, 2], true) };
	})()`, { outer, inner }, [common, structs]);
	assert.equal(result.name, 'payload.id');
	assert.equal(result.start, '0xffffffffffffe006');
	assert.equal(result.end, '0xffffffffffffe008');
	assert.equal(result.little, '513 (0x0201)');
	assert.equal(result.big, '258 (0x0102)');
});

test('scrolling preserves the viewport anchor while adding and evicting pages', async () => {
	const result = await evaluate(`(async () => {
		const children = [];
		const scroller = { scrollTop: 140, addEventListener() {} };
		const content = { prepend: node => children.unshift(node), append: node => children.push(node) };
		const draw = data => {
			const node = {
				data: data.number,
				getBoundingClientRect: () => ({ top: children.indexOf(node) * 100 - scroller.scrollTop }),
				remove: () => children.splice(children.indexOf(node), 1)
			};
			return node;
		};
		const pages = scrollingPages(scroller, content, signal,
			async (direction, adjacent) => ({ number: adjacent.number + direction }), draw);
		for (let i = 1; i <= 6; i++) pages.insert({ number: i }, 1);
		const before = children[0].getBoundingClientRect().top;
		await pages.extend(-1);
		const prepended = children[1].getBoundingClientRect().top;
		const anchor = children.at(-1);
		const bottom = anchor.getBoundingClientRect().top;
		await pages.extend(1);
		return [before, prepended, bottom, anchor.getBoundingClientRect().top,
			children.length, children[0].data, children.at(-1).data];
	})()`, { signal: new AbortController().signal }, [common, scrolling]);
	assert.deepEqual(Array.from(result), [-140, -140, 260, 260, 6, 1, 6]);
});

test('comments decode escaped UTF-8 while preserving literal backslashes', () => {
	const comment = String.raw`caf\xc3\xa9\npath\\x41`;
	assert.equal(evaluate('commentText(comment)', { comment }, [common, comments]), 'café\npath\\x41');
});

test('block charts request the selected algorithm and explicit region bounds', async () => {
	const requests = [];
	const fetch = async (_, { body }) => {
		requests.push(body);
		const payload = '{"blocksize":1,"jumps":[{"addr":18446744073709486080,"value":3},{"addr":0,"value":7}]}';
		return { ok: true, text: async () => payload };
	};
	const result = await evaluate("sampleAlgorithm('j', { start: 0xffffffffffff0000n, end: 0xffffffffffff0040n, mapped: true })",
		{ fetch }, [common, entropy]);
	assert.deepEqual(requests, ['p=jj 64 64 @ 0xffffffffffff0000 @e:zoom.in=io.map,zoom.from=0xffffffffffff0000,zoom.to=0xffffffffffff0040']);
	assert.equal(result.samples.length, 1);
	assert.equal(result.samples[0].value, 3);
	assert.equal(result.status, '1 byte per bar');
});

test('raw byte and signed word charts decode their native text output', () => {
	const bytes = evaluate("readBarText('0x100000000 000 00ff |####', false)", {}, [common, entropy]);
	const words = evaluate("readBarText('0x100000002 -128 49% [###] -256', true)", {}, [common, entropy]);
	assert.equal(bytes[0].addr, '0x100000000');
	assert.equal(bytes[0].value, 255);
	assert.equal(words[0].addr, '0x100000002');
	assert.equal(words[0].value, -128);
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

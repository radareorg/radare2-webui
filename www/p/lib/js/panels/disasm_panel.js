const disasmPage = 80;
let disasmWindow = [];
let disasmPages;
const opcodeTypes = new Map([
	['add', 'math'], ['sub', 'math'], ['mul', 'math'], ['div', 'math'], ['mod', 'math'],
	['xor', 'bin'], ['and', 'bin'], ['or', 'bin'], ['not', 'bin'], ['shl', 'bin'], ['shr', 'bin'],
	['load', 'mov'], ['store', 'mov'], ['lea', 'mov'], ['ujmp', 'jmp'], ['ucall', 'call'],
	['ill', 'invalid'], ['null', 'invalid']
]);
const syntaxTypes = new Set(['other', 'invalid', 'math', 'bin', 'mov', 'jmp', 'cjmp', 'call',
	'ret', 'push', 'pop', 'nop', 'trap', 'swi', 'cmp', 'crypto']);

function enabled(name) {
	const value = state.options.get(name)?.value;
	return value === true || value === 'true';
}

function instruction(op) {
	const address = hex(op.addr ?? op.offset);
	if (!address) return '';
	const jump = hex(op.jump);
	const pointer = hex(op.ptr);
	const current = op.disasm ?? op.opcode ?? '';
	const mnemonic = current.match(/^\S+/)?.[0] ?? '';
	const operands = current.slice(mnemonic.length);
	const type = opcodeTypes.get(op.type) || op.type;
	const color = syntaxTypes.has(type) ? type : 'other';
	const parts = operands.split(/(\b0x[\da-f]+\b|\b(?:sym|fcn|loc|entry|str|section|reloc)\.[\w.$:@]+)/i);
	const target = parts.findIndex(token => jump && /^0x/.test(token) && hex(token) === jump);
	const symbol = parts.findIndex(token => /^(?:sym|fcn|loc|entry|str|section|reloc)\./.test(token));
	const linkIndex = target >= 0 ? target : symbol;
	const operandHTML = parts.map((token, i) => {
		if (i === linkIndex && (jump || pointer)) return addressButton(jump || pointer, token, jump ? 'disasm' : 'hex');
		if (/^0x[\da-f]+$/i.test(token)) {
			if (pointer && hex(token) === pointer) return addressButton(pointer, token, 'hex');
			return '<span style="color:var(--syntax-num)">' + esc(token) + '</span>';
		}
		return esc(token);
	}).join('');
	const links = (enabled('asm.xrefs') ? list(op.xrefs) : []).map(ref =>
		addressButton(hex(ref.addr ?? ref.from), String(ref.type ?? 'XREF').toUpperCase() + ' ' + hex(ref.addr ?? ref.from))).join(' ');
	const flags = enabled('asm.flags') ? list(op.flags).join(' · ') : '';
	const comment = op.comment ? decodeText(op.comment) : '';
	const commentHTML = comment ? '<span class="instruction-note wrap">; ' + esc(comment) + '</span>' : '';
	const location = enabled('asm.addr')
		? `<button class="address-link" type="button" data-address="${address}" data-view="disasm" data-location="${address}">${address}</button>`
		: '';
	return (flags ? '<div class="instruction-note symbol">' + esc(flags) + '</div>' : '')
		+ (links ? '<div class="instruction-note">' + links + '</div>' : '')
		+ (!enabled('asm.cmt.right') ? commentHTML : '')
		+ `<div class="instruction" data-location="${address}">${location}`
		+ (enabled('asm.bytes') ? '<span class="ins-bytes">' + esc(op.bytes) + '</span>' : '')
		+ `<span class="opcode"><span style="color:var(--syntax-${color})">${esc(mnemonic)}</span>${operandHTML}</span>`
		+ (enabled('asm.cmt.right') ? commentHTML : '') + '</div>';
}

function drawFlows(container, ops) {
	container.querySelector('.flow-lines')?.remove();
	const rows = new Map([...container.querySelectorAll('.instruction')].map(row => [row.dataset.location, row]));
	const rect = container.getBoundingClientRect();
	const y = row => row.offsetTop + row.offsetHeight / 2;
	const edges = [];
	const targets = new Map();
	for (const op of ops) {
		const jump = hex(op.jump);
		const from = rows.get(hex(op.addr ?? op.offset));
		const to = rows.get(jump);
		if (!from || !jump || !['jmp', 'cjmp', 'ujmp'].includes(op.type)) continue;
		if (!targets.has(jump)) targets.set(jump, targets.size % 8);
		const lane = 8 + targets.get(jump) * 5;
		const start = y(from);
		const end = to ? y(to) : BigInt(jump) < BigInt(from.dataset.location) ? 2 : rect.height - 2;
		const path = `M 54 ${start} H ${lane} V ${end} H 54 M 49 ${end - 3} L 54 ${end} L 49 ${end + 3}`;
		edges.push(`<path class="${op.type === 'cjmp' ? 'conditional' : ''}" d="${path}"/>`);
	}
	container.insertAdjacentHTML('beforeend', '<svg aria-hidden="true" class="flow-lines">' + edges.join('') + '</svg>');
}

function disasmToolbar(container, signal) {
	container.innerHTML = '<div class="panel-bar"><button type="button" id="disasm-mode"></button>'
		+ '<button type="button" id="disasm-actions" aria-haspopup="true">Actions</button><span id="disasm-view-status" class="muted"></span></div>'
		+ '<div id="disasm-content"></div>';
	$('disasm-mode').textContent = state.disasmMode === 'graph' ? 'Linear view' : 'Graph view';
	$('disasm-mode').onclick = switchDisasm;
	$('disasm-actions').onclick = event => {
		event.stopPropagation();
		showMenu(menuEvent(event.currentTarget), disasmActions(state.address));
	};
	bindRowMenu(container, '[data-address], .instruction', row => disasmActions(row.dataset.address || row.dataset.location), signal);
}

async function renderDisasm(container, signal) {
	const address = state.address;
	if (!address) return;
	disasmPages = null;
	disasmToolbar(container, signal);
	const content = $('disasm-content');
	if (state.disasmMode === 'graph') {
		const graph = list(await json('agj @ ' + address, signal))[0];
		signal.throwIfAborted();
		const count = graph?.blocks?.length || 0;
		if (count && count <= 600 && window.dagre) {
			drawGraph(content, graph);
			disasmWindow = graph.blocks.flatMap(block => list(block.ops));
			highlightAddress(true);
			return;
		}
		$('disasm-view-status').textContent = count > 600 ? 'Graph has ' + count + ' blocks. Showing linear view.'
			: count ? 'Graph layout unavailable' : 'No function graph at this address';
	}
	const ranges = await memoryRanges(signal);
	signal.throwIfAborted();
	const seek = BigInt(address);
	const read = async (direction, boundary) => {
		let from = boundary;
		let region = containingRange(ranges, from + (direction < 0 ? -1n : 0n));
		if (!region && ranges.length) {
			region = adjacentRange(ranges, from, direction);
			if (!region) return;
			from = direction < 0 ? region.end : region.start;
		}
		if (!hex(from) || (direction < 0 && from === 0n)) return;
		const ops = list(await json('pdj ' + (direction * disasmPage) + ' @ ' + hex(from), signal));
		const unique = new Map();
		for (const op of ops) {
			const key = opAddress(op);
			if (!key) continue;
			const offset = BigInt(key);
			if (region && (offset < region.start || offset >= region.end)) continue;
			if (direction < 0 ? offset >= from : offset < from) continue;
			unique.set(key, op);
		}
		if (unique.size) return [...unique.values()];
		if (region) {
			const next = direction < 0 ? region.start : region.end;
			if (next !== boundary) return read(direction, next);
		}
	};
	const [before, after] = await Promise.all([read(-1, seek), read(1, seek)]);
	signal.throwIfAborted();
	if (!before && !after) {
		disasmWindow = [];
		content.innerHTML = message('No instructions at this address.');
		return;
	}
	const flow = enabled('asm.lines');
	const instructions = document.createElement('div');
	instructions.className = 'disasm-list' + (flow ? ' with-flow' : '');
	content.replaceChildren(instructions);
	const load = (direction, page) => {
		const edge = direction < 0 ? page[0] : page.at(-1);
		return read(direction, BigInt(opAddress(edge)) + (direction > 0 ? BigInt(Math.max(1, edge.size || 1)) : 0n));
	};
	const draw = ops => {
		const page = document.createElement('div');
		page.className = 'disasm-page';
		page.innerHTML = ops.map(instruction).join('');
		return page;
	};
	const pages = scrollingPages(container, instructions, signal, load, draw, pageData => {
		disasmWindow = pageData.flat();
		if (flow) drawFlows(instructions, disasmWindow);
		highlightAddress();
	});
	disasmPages = pages;
	if (before) pages.insert(before, 1);
	if (after) pages.insert(after, 1);
	highlightAddress(true);
	pages.start();
}

function switchDisasm() {
	state.disasmMode = state.disasmMode === 'linear' ? 'graph' : 'linear';
	renderView();
}

async function stepDisasm(direction) {
	if (!disasmWindow.length || center.getAttribute('aria-busy') === 'true') return;
	let origin = state.address;
	let index = disasmWindow.findIndex(op => opAddress(op) === origin);
	if (index < 0) {
		const top = center.getBoundingClientRect().top + 40;
		const row = [...center.querySelectorAll('.instruction')].find(item => item.getBoundingClientRect().bottom >= top);
		origin = row?.dataset.location || opAddress(disasmWindow[0]);
		index = disasmWindow.findIndex(op => opAddress(op) === origin);
	}
	if (!disasmWindow[index + direction] && await disasmPages?.extend(direction)) {
		index = disasmWindow.findIndex(op => opAddress(op) === origin);
	}
	const address = opAddress(disasmWindow[index + direction]);
	if (!address) return;
	await seek(address, 'disasm', undefined, true);
	if (state.view === 'disasm' && state.address === address) highlightAddress(true);
}

function disasmKeys(event) {
	const actions = {
		j: () => stepDisasm(1), k: () => stepDisasm(-1),
		h: () => historyMove(-1), l: () => historyMove(1), ' ': switchDisasm,
		n: () => editDisasm('rename', state.address), ';': () => editDisasm('comment', state.address),
		c: () => editDisasm('define', state.address), u: () => editDisasm('undefine', state.address),
		m: () => {
			state.minimap = !state.minimap;
			if ($('graph-overview')) $('graph-overview').hidden = !state.minimap;
		}
	};
	if ((event.key === ' ' && event.target.closest('button, summary, a')) || !actions[event.key] || !state.address) return;
	event.preventDefault();
	run(actions[event.key]);
}

async function editDisasm(action, address) {
	if (!address) return;
	let request;
	if (action === 'comment') return editComment(address, disasmWindow.find(row => opAddress(row) === address));
	if (action === 'rename') {
		const fn = await functionAt(address);
		if (opAddress(fn) === address) return renameFunction(fn);
		const text = prompt('Flag name');
		if (text == null) return;
		if (!analysisName.test(text)) throw new Error('Enter a valid flag name.');
		request = 'f ' + text;
	} else if (action === 'define') {
		request = 'af';
	} else {
		if (!confirm('Remove the function containing ' + address + '?')) return;
		request = 'af-';
	}
	await command(request + ' @ ' + address);
	refreshAfterEdit();
}

function disasmActions(address) {
	if (!address) return [];
	return [
		['Go to ' + address, () => seek(address, 'disasm')],
		copyAction('Copy address', address),
		['Show in Hex Dump', () => seek(address, 'hex')],
		['Decompile function', () => seek(address, 'decompiler')],
		['Show cross-references', () => showXrefs(address)],
		['Set flag or rename function', () => editDisasm('rename', address)],
		['Edit comment', () => editDisasm('comment', address)],
		['Define function', () => editDisasm('define', address)],
		['Remove function', () => editDisasm('undefine', address)],
		['Function details', () => showFunction(address)],
		['Analyze binary', analyzeSession]
	];
}

async function inspectDisassembly(address, show) {
	await seek(address, 'disasm');
	if (state.view === 'disasm' && state.address === address && $('disasm-content')) await show(address);
}

function showDisasmDetails(title, body) {
	$('disasm-details')?.remove();
	const pane = document.createElement('section');
	pane.id = 'disasm-details';
	pane.className = 'panel-body';
	pane.innerHTML = '<div class="panel-bar"><strong>' + esc(title)
		+ '</strong><button type="button">Close</button></div>' + body;
	$('disasm-content').before(pane);
	pane.querySelector('button').onclick = () => pane.remove();
	center.scrollTo(0, 0);
	return pane;
}

async function showXrefs(address) {
	const signal = controller.signal;
	const [incoming, outgoing] = await Promise.all([json('axtj @ ' + address, signal), json('axfj @ ' + address, signal)]);
	signal.throwIfAborted();
	const links = (items, key) => list(items).map(ref => [
		addressButton(hex(ref[key] ?? ref.addr)), esc(ref.type), esc(ref.opcode ?? ref.fcn_name)
	]);
	showDisasmDetails('Cross-references at ' + address,
		[['Incoming', links(incoming, 'from')], ['Outgoing', links(outgoing, 'to')]]
			.map(([label, rows]) => '<h3>' + label + '</h3>' + (rows.length
				? table(['Address', 'Type', 'Instruction'], rows) : '<p class="muted">No references</p>')).join(''));
}

async function showFunction(address) {
	const signal = controller.signal;
	const [fn, variables] = await Promise.all([functionAt(address, signal), functionVariables(address, signal)]);
	signal.throwIfAborted();
	if (!fn) {
		showDisasmDetails('Function at ' + address, '<p class="muted">No function at this address.</p>');
		return;
	}
	const rows = variables.map((variable, i) => {
		const { name, kind, type, ref } = variable;
		const location = ref && typeof ref === 'object' ? String(ref.base ?? '') + (ref.offset < 0 ? '' : '+') + ref.offset : ref;
		const edit = /^[\w.$:]+$/.test(name) ? `<button type="button" data-var="${i}">Rename</button>` : '';
		return [esc(name), esc(kind), esc(type), esc(location), edit];
	});
	const pane = showDisasmDetails('Function at ' + hex(fn.addr ?? fn.offset),
		'<pre class="wrap">' + esc(fn.signature || fn.name) + '</pre>'
		+ (rows.length ? table(['Name', 'Kind', 'Type', 'Location', ''], rows) : '<p class="muted">No variables.</p>'));
	pane.querySelectorAll('[data-var]').forEach(button => {
		button.onclick = () => run(async () => {
			const old = variables[Number(button.dataset.var)].name;
			if (await renameVariable(address, old) && !signal.aborted) {
				renderView();
			}
		});
	});
}

const disasmPage = 80;
let disasmWindow = [];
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

function disasmToolbar(container) {
	container.innerHTML = '<div class="panel-bar"><button type="button" id="disasm-mode"></button>'
		+ '<button type="button" id="disasm-prev">Earlier</button><button type="button" id="disasm-next">Later</button>'
		+ '<button type="button" id="disasm-actions">Actions</button><span id="disasm-view-status" class="muted"></span></div>'
		+ '<div id="disasm-content"></div>';
	$('disasm-mode').textContent = state.disasmMode === 'graph' ? 'Linear view' : 'Graph view';
	$('disasm-mode').onclick = switchDisasm;
	$('disasm-prev').onclick = () => run(() => stepDisasm(-1, true));
	$('disasm-next').onclick = () => run(() => stepDisasm(1, true));
	$('disasm-actions').onclick = event => {
		const rect = event.currentTarget.getBoundingClientRect();
		openDisasmMenu({ preventDefault() {}, clientX: rect.left, clientY: rect.bottom }, state.address);
	};
	container.oncontextmenu = event => {
		const target = event.target.closest('[data-address], .instruction');
		const address = target?.dataset.address || target?.dataset.location;
		if (address && !event.shiftKey) openDisasmMenu(event, address);
	};
}

async function renderDisasm(container, signal) {
	const address = state.address;
	if (!address) return;
	disasmToolbar(container);
	const content = $('disasm-content');
	let flat = true;
	if (state.disasmMode === 'graph') {
		const graph = list(await json('agj @ ' + address, signal))[0];
		signal.throwIfAborted();
		const count = graph?.blocks?.length || 0;
		if (count && count <= 600 && window.dagre) {
			drawGraph(content, graph);
			$('disasm-prev').disabled = $('disasm-next').disabled = true;
			disasmWindow = graph.blocks.flatMap(block => list(block.ops));
			flat = false;
		} else {
			$('disasm-view-status').textContent = count > 600 ? 'Graph has ' + count + ' blocks. Showing linear view.'
				: count ? 'Graph layout unavailable' : 'No function graph at this address';
		}
	}
	if (flat) {
		const [before, after] = await Promise.all([
			BigInt(address) > 0n ? json(`pdj -${disasmPage} @ ${address}`, signal) : [],
			json(`pdj ${disasmPage} @ ${address}`, signal)
		]);
		signal.throwIfAborted();
		const byAddress = new Map();
		for (const op of [...list(before), ...list(after)]) {
			const key = hex(op.addr ?? op.offset);
			if (key) byAddress.set(key, op);
		}
		disasmWindow = [...byAddress.values()];
		const rows = disasmWindow.map(instruction).join('');
		const flow = enabled('asm.lines');
		content.innerHTML = rows ? `<div class="disasm-list${flow ? ' with-flow' : ''}">${rows}</div>` : message('No instructions at this address.');
		if (flow && rows) drawFlows(content.firstElementChild, disasmWindow);
		$('disasm-prev').disabled = !rows || BigInt(address) === 0n;
		$('disasm-next').disabled = !rows;
	}
	highlightAddress(true);
}

function switchDisasm() {
	state.disasmMode = state.disasmMode === 'graph' ? 'linear' : 'graph';
	renderView();
}

async function stepDisasm(direction, page = false) {
	if (!disasmWindow.length || center.getAttribute('aria-busy') === 'true') return;
	const here = disasmWindow.findIndex(op => hex(op.addr ?? op.offset) === state.address);
	const target = page ? (direction < 0 ? 0 : disasmWindow.length - 1) : here + direction;
	const op = disasmWindow[target];
	const address = hex(op?.addr ?? op?.offset);
	if (address && address !== state.address) {
		const keep = !page && target > 1 && target < disasmWindow.length - 2;
		await seek(address, 'disasm', undefined, keep);
		if (keep) highlightAddress(true);
	} else if (direction > 0 && center.querySelector('.disasm-list')) {
		const last = disasmWindow.at(-1);
		const next = hex(BigInt(last.addr ?? last.offset) + BigInt(last.size || 1));
		if (next) await seek(next, 'disasm');
	}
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
	if (action === 'comment') {
		const op = disasmWindow.find(row => hex(row.addr ?? row.offset) === address);
		const text = prompt('Comment at ' + address, op?.comment ? decodeText(op.comment) : '');
		if (text == null) return;
		request = text ? 'CCu base64:' + encodeText(text) : 'CC-';
	} else if (action === 'rename') {
		const functionInfo = list(await json('afij @ ' + address))[0];
		const atStart = hex(functionInfo?.addr ?? functionInfo?.offset) === address;
		const text = prompt(atStart ? 'Function name' : 'Flag name', atStart ? functionInfo.name : '');
		if (text == null) return;
		if (!/^[\w.$:]+$/.test(text)) throw new Error('Use letters, digits, underscores, dots, dollar signs or colons in names.');
		request = atStart ? 'afn ' + text : 'f ' + text;
	} else if (action === 'define') {
		request = 'af';
	} else {
		if (!confirm('Remove the function containing ' + address + '?')) return;
		request = 'af-';
	}
	await command(request + ' @ ' + address);
	refreshAfterEdit();
}

function openDisasmMenu(event, address) {
	showMenu(event, [
		['Go to ' + address, () => seek(address, 'disasm')],
		['Show in hex dump', () => seek(address, 'hex')],
		['Decompile function', () => seek(address, 'decompiler')],
		['Show cross-references', () => showXrefs(address)],
		['Set flag or rename function', () => editDisasm('rename', address)],
		['Edit comment', () => editDisasm('comment', address)],
		['Define function', () => editDisasm('define', address)],
		['Remove function', () => editDisasm('undefine', address)],
		['Function details', () => showFunction(address)]
	]);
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
	const [info, groups] = await Promise.all([json('afij @ ' + address, signal), json('afvj @ ' + address, signal)]);
	signal.throwIfAborted();
	const fn = list(info)[0];
	if (!fn) {
		showDisasmDetails('Function at ' + address, '<p class="muted">No function at this address.</p>');
		return;
	}
	const variables = Array.isArray(groups) ? groups : Object.values(groups || {}).flatMap(list);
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
			const name = prompt('Rename ' + old, old);
			if (name == null || name === old) return;
			if (!/^[\w.$:]+$/.test(name)) throw new Error('Enter a valid variable name.');
			await command('afvn ' + name + ' ' + old + ' @ ' + address);
			if (!signal.aborted) {
				await renderDisasm(center, signal);
				await showFunction(address);
			}
		});
	});
}

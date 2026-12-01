'use strict';

const center = $('center_panel');
const workspace = $('workspace');
const root = document.documentElement;
const narrowWorkspace = matchMedia('(max-width: 850px)');
const views = new Map([
	['disasm', ['Disassembler', renderDisasm]], ['decompiler', ['Decompiler', renderDecompiler]],
	['hex', ['Hex Dump', renderHex]], ['strings', ['Strings', renderStrings]],
	['comments', ['Comments', renderComments]], ['entropy', ['Entropy', renderEntropy]],
	['types', ['Types', renderTypes]], ['settings', ['Settings', renderSettings]],
	['logs', ['Logs', renderLogs]], ['projects', ['Projects', renderProjects]]
]);
const state = {
	address: '', view: 'disasm', file: '', history: [], cursor: -1,
	info: {}, sidebar: new Map(), palette: {}, options: new Map(), project: '', legacyProject: '',
	disasmMode: 'linear', minimap: true, syntaxTheme: 'default'
};
let controller;
let sessionRevision = 0;
let navigationRevision = 0;

function selectView(id, focus = false) {
	if (!views.has(id)) return;
	state.view = id;
	for (const tab of $('view-tabs').children) {
		const active = tab.dataset.tab === id;
		tab.setAttribute('aria-selected', active);
		tab.tabIndex = active ? 0 : -1;
		if (active) {
			center.setAttribute('aria-labelledby', tab.id);
			tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			if (focus) tab.focus();
		}
	}
	return renderView();
}

function renderView() {
	controller?.abort();
	controller = new AbortController();
	const { signal } = controller;
	closeMenu();
	center.scrollTo(0, 0);
	center.innerHTML = message('Loading…');
	center.setAttribute('aria-busy', 'true');
	return views.get(state.view)[1](center, signal).catch(error => {
		if (!signal.aborted) {
			center.innerHTML = message(error.message);
			report(error);
		}
	}).finally(() => {
		if (!signal.aborted) center.removeAttribute('aria-busy');
	});
}

function highlightAddress(scroll = false) {
	let current;
	for (const node of center.querySelectorAll('[data-location]')) {
		const selected = node.dataset.location === state.address;
		node.classList.toggle('selected', selected);
		if (selected && !current) current = node;
	}
	if (scroll) current?.scrollIntoView({ block: 'center', inline: 'nearest' });
}

function updateHistory() {
	$('address').value = state.address;
	$('back').disabled = state.cursor <= 0;
	$('forward').disabled = state.cursor >= state.history.length - 1;
	const start = Math.max(0, state.cursor - 5);
	$('history').innerHTML = state.history.slice(start, start + 9).map((address, i) =>
		`<button type="button" class="address-link" data-history="${i + start}" ${i + start === state.cursor ? 'aria-current="location"' : ''}>${address}</button>`
	).join('');
	updateSidebarHighlight();
}

function updateSidebarHighlight() {
	for (const row of workspace.querySelectorAll('.sidebar-rows [data-address]')) {
		if (row.dataset.address === state.address) row.setAttribute('aria-current', 'location');
		else row.removeAttribute('aria-current');
	}
}

function recordAddress(address, index) {
	state.address = address;
	if (index != null) state.cursor = index;
	else if (state.history[state.cursor] !== address) {
		state.history.splice(state.cursor + 1, state.history.length, address);
		if (state.history.length > 200) state.history.shift();
		state.cursor = state.history.length - 1;
	}
	updateHistory();
}

async function seek(expression, view = state.view, index, keepView = false) {
	expression = expression.trim();
	if (!expression || !/^[\w.$:+*%()&^ -]+$/.test(expression)) throw new Error('Enter an address, symbol, or numeric expression.');
	const revision = ++navigationRevision;
	const isAddress = /^0x[\da-f]+$/i.test(expression);
	let address = isAddress ? hex(expression) : '';
	if (!isAddress) {
		const resolved = (await command('?v ' + expression)).trim();
		if (revision !== navigationRevision) return;
		address = /^0x[\da-f]+$/i.test(resolved) ? hex(resolved) : '';
		if (address === '0x0' && /^[a-z_.][\w.:]*$/i.test(expression)) {
			const flags = await json('fj');
			if (!list(flags).some(entry => entry.name === expression && hex(entry.addr) === '0x0')) address = '';
		}
	}
	if (!address) throw new Error('Could not resolve ' + expression);
	if (revision !== navigationRevision) return;
	await command('s ' + address);
	if (revision !== navigationRevision) return;
	recordAddress(address, index);
	setStatus('');
	if (keepView && state.view === view) highlightAddress(false);
	else return selectView(view);
}

function historyMove(delta) {
	const index = state.cursor + delta;
	if (state.history[index]) return seek(state.history[index], state.view, index);
}

const sidebars = [
	['functions', 'Functions', 'aflj', row => [row.addr ?? row.offset, row.name, row.size + ' bytes'],
		row => !row.name?.startsWith('sym.imp.')],
	['symbols', 'Symbols', 'isj', row => [row.vaddr ?? row.addr, row.name, row.type]],
	['relocs', 'Relocs', 'irj', row => [row.vaddr ?? row.paddr, row.name ?? row.type, row.type]],
	['imports', 'Imports', 'iij', row => [row.plt ?? row.vaddr, row.name, row.bind || row.type]],
	['flags', 'Flags', 'fj', row => [row.addr ?? row.offset, row.name, row.size + ' bytes']],
	['sections', 'Sections', 'iSj', row => [row.vaddr ?? row.addr, row.name, (row.perm ?? row.flags ?? '') + ' · ' + row.size + ' bytes']]
];
const sidebarPage = 150;

function sidebarActions(id, entry) {
	const { name, address, physical } = entry;
	const items = [];
	if (id === 'functions' && address) {
		items.push(['Rename function', () => renameFunction({ name, addr: address })],
			['Decompile function', () => seek(address, 'decompiler')],
			['Function details', () => inspectDisassembly(address, showFunction)]);
	}
	if (id === 'flags' && address && analysisName.test(name)) items.push(['Rename flag', () => renameFlag(name, address)]);
	items.push(...addressActions(address));
	if (name && name !== address) items.push(copyAction('Copy name', name));
	if (physical && physical !== address) items.push(copyAction('Copy file offset', physical));
	if (address && id !== 'sections') items.push(['Show cross-references', () => inspectDisassembly(address, showXrefs)]);
	return items;
}

function sidebarRows(detail, entries, filter, page) {
	const query = filter.trim().toLowerCase();
	const matches = query ? entries.filter(entry => entry.search.includes(query)) : entries;
	const start = Math.min(page * sidebarPage, Math.max(0, Math.ceil(matches.length / sidebarPage) - 1) * sidebarPage);
	const rows = detail.querySelector('.sidebar-rows');
	const visible = matches.slice(start, start + sidebarPage);
	rows.innerHTML = visible.map((entry, index) => {
		const title = [entry.name, entry.address, entry.description].filter(Boolean).join(' · ');
		if (!entry.address) return `<div data-sidebar-row="${index}" tabindex="0" class="muted wrap" title="${esc(title)}">${esc(entry.name)}</div>`;
		const view = detail.id === 'sections' && !entry.description?.includes('x') ? 'hex' : 'disasm';
		return `<div data-sidebar-row="${index}">${addressButton(entry.address, entry.name, view, title)}</div>`;
	}).join('') || '<p class="muted">' + (query ? 'No matching entries'
		: detail.id === 'functions' ? 'No functions yet.' : 'No entries') + '</p>';
	if (!query && !entries.length && detail.id === 'functions') {
		const button = document.createElement('button');
		button.type = 'button';
		button.textContent = 'Analyze';
		button.onclick = () => run(analyzeSession);
		detail.querySelector('.sidebar-rows').append(button);
	}
	const pager = detail.querySelector('.sidebar-pager');
	pager.hidden = matches.length <= sidebarPage;
	pager.querySelector('span').textContent = `${start + 1}–${Math.min(start + sidebarPage, matches.length)} / ${matches.length}`;
	pager.querySelector('[data-page="-1"]').disabled = start === 0;
	pager.querySelector('[data-page="1"]').disabled = start + sidebarPage >= matches.length;
	updateSidebarHighlight();
	return visible;
}

async function loadSidebar(config) {
	const [id, , query, map, include = () => true] = config;
	if (state.sidebar.has(id)) return state.sidebar.get(id);
	const revision = sessionRevision;
	const detail = $(id);
	const body = detail.querySelector('.detail-body');
	const pending = json(query).then(payload => {
		if (revision !== sessionRevision) return;
		const entries = list(payload).filter(row => row && include(row)).map(row => {
			const [raw, name, description] = map(row);
			const address = hex(raw);
			return { address, name: name ?? address, description, physical: hex(row.paddr),
				search: [name, address, description].join(' ').toLowerCase(), order: address ? BigInt(address) : -1n };
		}).sort((a, b) => compareAddress(a.order, b.order));
		detail.querySelector('.count').textContent = entries.length;
		const previousFilter = body.querySelector('input')?.value ?? '';
		body.innerHTML = '<input type="search" aria-label="Filter entries" placeholder="Filter entries">'
			+ '<div class="sidebar-rows"></div><div class="sidebar-pager panel-bar"><button type="button" data-page="-1">‹</button><span></span><button type="button" data-page="1">›</button></div>';
		const filter = body.querySelector('input');
		let visible;
		bindRowMenu(body.querySelector('.sidebar-rows'), '[data-sidebar-row]', row =>
			sidebarActions(id, visible[Number(row.dataset.sidebarRow)]));
		filter.value = previousFilter;
		let page = 0;
		const update = () => { visible = sidebarRows(detail, entries, filter.value, page); };
		filter.oninput = () => { page = 0; update(); };
		body.querySelectorAll('[data-page]').forEach(button => {
			button.onclick = () => { page += Number(button.dataset.page); update(); };
		});
		update();
	}).catch(error => {
		if (revision !== sessionRevision) return;
		state.sidebar.delete(id);
		body.innerHTML = message(error.message);
		report(error);
	});
	state.sidebar.set(id, pending);
	return pending;
}

async function refreshSession({ reset = false } = {}) {
	clearDecompilerCache();
	const revision = ++sessionRevision;
	const [info, offset, palette, options, theme] = await Promise.all([
		json('ij'), command('?v $$'), json('ecj'), command('e asm.;e io.;e cmd.;e cfg.'), command('eco.')
	]);
	if (revision !== sessionRevision) return;
	state.info = info || {};
	state.palette = palette || {};
	state.syntaxTheme = theme.trim();
	state.options = new Map(options.split('\n').flatMap(line => {
		const match = line.match(/^([\w.]+) = (.*)$/);
		return match ? [[match[1], { name: match[1], value: match[2] }]] : [];
	}));
	state.fullConfig = false;
	applyDisplayOptions();
	const file = info?.core?.file || '';
	if (reset || file !== state.file) {
		state.history = [];
		state.cursor = -1;
	}
	state.file = file;
	$('binary-name').textContent = file.split(/[\\/]/).pop() || 'radare2 session';
	$('binary-name').title = file;
	const { arch, bits } = info?.bin || {};
	const shownBits = bits || state.options.get('asm.bits')?.value;
	$('session-status').textContent = [arch || state.options.get('asm.arch')?.value,
		shownBits ? shownBits + '-bit' : '', info?.core?.format].filter(Boolean).join(' · ');
	const fields = { ...info?.core, ...info?.bin };
	$('information').querySelector('.detail-body').innerHTML = '<dl class="info-grid">' + Object.entries(fields)
		.filter(([, value]) => value != null && value !== '' && typeof value !== 'object')
		.map(([key, value]) => '<dt>' + esc(key) + '</dt><dd>' + esc(['baddr', 'laddr'].includes(key) ? hex(value) || value : value)
			+ '</dd>').join('') + '</dl>';
	recordAddress(hex(offset.trim()) || '0x0');
	applyPalette();
	state.sidebar.clear();
	for (const config of sidebars) {
		const detail = $(config[0]);
		if (detail.open) void loadSidebar(config);
		else detail.querySelector('.count').textContent = '';
	}
	selectView(state.view);
}

function refreshAfterEdit() {
	clearDecompilerCache();
	for (const config of sidebars) {
		state.sidebar.delete(config[0]);
		if ($(config[0]).open) void loadSidebar(config);
	}
	renderView();
}

function setConsole(visible) {
	$('console_panel').hidden = !visible;
	$('console-split').hidden = !visible;
	$('console-toggle').setAttribute('aria-expanded', visible);
	(visible ? $('command') : $('console-toggle')).focus();
}

function bindResize(id, property, direction, vertical = false) {
	const split = $(id);
	const measure = event => vertical ? event.clientY : event.clientX;
	const size = () => parseInt(getComputedStyle(root).getPropertyValue(property), 10);
	const update = value => {
		const max = vertical ? innerHeight * .45 : Math.min(440, innerWidth * .4);
		const width = Math.round(Math.max(vertical ? 76 : 110, Math.min(max, value)));
		root.style.setProperty(property, width + 'px');
		split.setAttribute('aria-valuenow', width);
	};
	split.addEventListener('pointerdown', event => {
		if (event.button !== 0) return;
		const start = measure(event);
		const initial = size();
		split.setPointerCapture(event.pointerId);
		split.classList.add('dragging');
		split.onpointermove = move => update(initial + direction * (measure(move) - start));
	});
	split.addEventListener('lostpointercapture', () => {
		split.onpointermove = null;
		split.classList.remove('dragging');
	});
	split.addEventListener('keydown', event => {
		const keys = vertical ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
		const index = keys.indexOf(event.key);
		if (index === -1) return;
		event.preventDefault();
		update(size() + (index ? 16 : -16) * direction);
	});
	split.setAttribute('aria-valuenow', size());
}

function bindWorkspace() {
	$('view-tabs').innerHTML = Array.from(views, ([id, [label]]) =>
		`<button type="button" role="tab" id="tab-${id}" data-tab="${id}" aria-controls="center_panel" tabindex="-1">${label}</button>`
	).join('');
	$('view-tabs').onclick = event => {
		const id = event.target.dataset.tab;
		if (id && id !== state.view) selectView(id);
	};
	$('view-tabs').onkeydown = event => {
		const tabs = Array.from(views.keys());
		const current = tabs.indexOf(state.view);
		const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: tabs.length - 1 }[event.key];
		if (next == null) return;
		event.preventDefault();
		selectView(tabs[(next + tabs.length) % tabs.length], true);
	};
	$('navigation-lists').innerHTML = sidebars.filter(([id]) => id !== 'sections').map(([id, label]) =>
		`<details name="browse" id="${id}" ${id === 'functions' ? 'open' : ''}><summary>${label}<span class="count"></span></summary><div class="detail-body"></div></details>`
	).join('');
	$('sections').querySelector('summary').insertAdjacentHTML('beforeend', '<span class="count"></span>');
	for (const config of sidebars) {
		$(config[0]).ontoggle = event => {
			if (event.target.open && state.address) void loadSidebar(config);
		};
	}
	$('notes').ontoggle = () => { if ($('notes').open) run(loadNotes); };
	$('save-notes').onclick = () => run(saveNotes);
	bindRowMenu($('information'), 'dd', row => [copyAction('Copy value', row.textContent)]);
	bindRowMenu($('history'), '[data-history]', row => {
		const index = Number(row.dataset.history);
		const address = state.history[index];
		return address ? [
			['Go to this history entry', () => seek(address, state.view, index)],
			...addressActions(address)
		] : [];
	});
	$('seek-form').onsubmit = event => {
		event.preventDefault();
		run(() => seek($('address').value, ['hex', 'decompiler'].includes(state.view) ? state.view : 'disasm'));
	};
	$('back').onclick = () => run(() => historyMove(-1));
	$('forward').onclick = () => run(() => historyMove(1));
	$('refresh').onclick = () => run(refreshSession);
	document.addEventListener('click', event => {
		if (!$('context-menu').contains(event.target)) closeMenu();
		const target = event.target.closest('[data-address], [data-history], [data-collapse], [data-show]');
		if (!target) return;
		const { address, view, history, collapse, show } = target.dataset;
		if (address) run(() => seek(address, view, undefined, target.hasAttribute('data-location')));
		if (history != null) run(() => seek(state.history[Number(history)], state.view, Number(history)));
		if (collapse || show) {
			const side = collapse || show;
			if (show && narrowWorkspace.matches) workspace.classList.add('hide-' + (show === 'navigation' ? 'inspector' : 'navigation'));
			workspace.classList.toggle('hide-' + side, Boolean(collapse));
			(collapse ? workspace.querySelector(`[data-show="${side}"]`) : workspace.querySelector(`[data-collapse="${side}"]`)).focus();
		}
	});
	document.addEventListener('keydown', event => {
		if (event.key === 'Escape' && !$('context-menu').hidden) {
			closeMenu(true);
			return;
		}
		if (event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
			event.preventDefault();
			run(() => historyMove(event.key === 'ArrowLeft' ? -1 : 1));
			return;
		}
		if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest('input, textarea, select, [contenteditable]')) return;
		if (event.key === 'g') {
			event.preventDefault();
			$('address').focus();
			$('address').select();
		} else if (state.view === 'disasm') {
			disasmKeys(event);
		}
	});
	const collapseNarrowPanes = () => {
		if (narrowWorkspace.matches) workspace.classList.add('hide-navigation', 'hide-inspector');
	};
	narrowWorkspace.addEventListener('change', collapseNarrowPanes);
	collapseNarrowPanes();
	for (const [id, property, direction, vertical] of [
		['navigation-split', '--nav-width', 1], ['inspector-split', '--inspector-width', -1],
		['console-split', '--console-height', -1, true]
	]) bindResize(id, property, direction, vertical);
}

function bindConsole() {
	const commands = [];
	let index = 0;
	$('console-toggle').onclick = () => setConsole($('console_panel').hidden);
	$('close-console').onclick = () => setConsole(false);
	$('clear-console').onclick = () => { $('cmd_output').textContent = ''; };
	bindRowMenu($('cmd_output'), '#cmd_output', output => {
		const items = [];
		const selection = window.getSelection();
		if (output.contains(selection?.anchorNode) && String(selection)) items.push(copyAction('Copy selection', selection));
		if (output.textContent) items.push(copyAction('Copy output', output.textContent), ['Clear output', () => $('clear-console').click()]);
		return items;
	});
	$('command').onkeydown = event => {
		if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
		event.preventDefault();
		index = Math.max(0, Math.min(commands.length, index + (event.key === 'ArrowUp' ? -1 : 1)));
		event.target.value = commands[index] ?? '';
	};
	$('console-form').onsubmit = event => {
		event.preventDefault();
		const input = $('command');
		const text = input.value.trim();
		input.value = '';
		if (!text) {
			run(refreshSession);
			return;
		}
		commands.push(text);
		index = commands.length;
		run(async () => {
			const output = $('cmd_output');
			const result = await command(text);
			clearDecompilerCache();
			output.append(document.createTextNode('> ' + text + '\n' + result + (result.endsWith('\n') ? '' : '\n')));
			output.scrollTop = output.scrollHeight;
			const address = hex((await command('?v $$')).trim());
			if (address && address !== state.address) {
				recordAddress(address);
				renderView();
			}
		});
	};
}

bindWorkspace();
bindConsole();
setChromeTheme(localStorage.getItem('r2.panels.theme') || 'dark');
setStatus('Connecting to radare2…');
run(async () => {
	await refreshSession();
	setStatus('');
});

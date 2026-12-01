const decompilerPreferences = {
	backend: localStorage.getItem('r2.panels.decompiler') || '',
	addresses: localStorage.getItem('r2.panels.decompiler.addresses') === 'true',
	cache: localStorage.getItem('r2.panels.decompiler.cache') !== 'false',
	config: false
};
const decompilerCache = new Map();
const annotatedDecompilers = new Set(['pdc', 'pdd', 'pdg', 'CLd']);
let decompilerGeneration = 0;

function clearDecompilerCache() {
	decompilerGeneration++;
	decompilerCache.clear();
}

function decompilerText(data, styles) {
	if (typeof data?.code !== 'string' || !data.code.trim()) return '';
	const bytes = codeEncoder.encode(data.code);
	const decoder = new TextDecoder();
	const read = (start, end) => decoder.decode(bytes.subarray(start, end));
	const offsets = list(data.annotations).filter(item => item?.type === 'offset')
		.sort((a, b) => a.start - b.start);
	styles ??= codeMetaStyles(data, bytes.length);
	const lines = [{ address: '', markup: '' }];
	let styleIndex = 0;

	function decorate(start, end) {
		let markup = '';
		while (styleIndex < styles.length) {
			const style = styles[styleIndex];
			if (style.end <= start) { styleIndex++; continue; }
			if (style.start >= end || start >= end) break;
			const left = Math.max(start, style.start);
			const right = Math.min(end, style.end);
			markup += esc(read(start, left)) + '<span class="dec-syntax" style="color:' + style.color + '">'
				+ esc(read(left, right)) + '</span>';
			start = right;
		}
		return markup + esc(read(start, end));
	}

	function append(start, end, address) {
		while (start < end) {
			const newline = bytes.subarray(start, end).indexOf(10);
			const lineEnd = newline < 0 ? end : start + newline;
			const line = lines.at(-1);
			const clickable = address && read(start, lineEnd).trim();
			if (clickable) line.address ||= address;
			const markup = decorate(start, lineEnd);
			line.markup += clickable
				? `<span class="dec_stmt" role="button" tabindex="0" data-location="${address}" data-address="${address}" data-view="decompiler" title="${address}">${markup}</span>`
				: markup;
			if (newline < 0) break;
			lines.push({ address: '', markup: '' });
			start = lineEnd + 1;
		}
	}

	let pos = 0;
	for (const item of offsets) {
		const address = hex(item.offset);
		if (!address || !Number.isInteger(item.start) || !Number.isInteger(item.end)
			|| item.start < pos || item.end <= item.start || item.end > bytes.length) continue;
		append(pos, item.start);
		append(item.start, item.end, address);
		pos = item.end;
	}
	append(pos, bytes.length);
	return lines.map(line => `<span class="dec-line"${line.address ? ' data-line-address="' + line.address + '"' : ''}>`
		+ '<span class="dec-address" aria-hidden="true">' + line.address + '</span>'
		+ '<span class="dec-code">' + line.markup + '</span></span>').join('\n');
}

async function decompileMarkup(entry, backend, signal) {
	const name = backend === 'pdc' ? '' : backend;
	const suffix = ' @ ' + entry + ' @e:cmd.pdc=' + name;
	let data;
	if (annotatedDecompilers.has(backend)) {
		const raw = (await command('pdcj' + suffix, signal)).trim();
		try { data = parseR2JSON(raw); } catch {}
		if (typeof data?.code === 'string' && data.code.trim()) {
			const styles = codeMetaStyles(data, codeEncoder.encode(data.code).length);
			if (styles.length) return decompilerText(data, styles);
		} else data = undefined;
	}
	const output = await command('pdc' + suffix + ',scr.color=3,scr.html=false', signal, { keepColors: true });
	const native = colorizedCode(output, state.palette, syntaxColorAdjuster());
	if (!data) return decompilerText({ code: native.code.trimEnd() }, native.styles);
	// The JSON and colorized text can differ in trailing blank lines.
	const sameCode = data.code.trimEnd() === native.code.trimEnd();
	return decompilerText(data, sameCode ? native.styles : []);
}

function decompilerToken(event, source) {
	const selection = window.getSelection();
	if (selection?.anchorNode && source.contains(selection.anchorNode)) {
		const text = String(selection).trim();
		if (analysisName.test(text)) return text;
	}
	const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
	const range = caret ? null : document.caretRangeFromPoint?.(event.clientX, event.clientY);
	const node = caret?.offsetNode ?? range?.startContainer;
	const offset = caret?.offset ?? range?.startOffset;
	if (node?.nodeType !== Node.TEXT_NODE || !source.contains(node)) return '';
	const match = [...node.textContent.matchAll(/[\w.$:]+/g)].find(word => word.index <= offset && offset <= word.index + word[0].length);
	return match?.[0] || '';
}

async function renameDecompilerVariable(address, token, signal) {
	const variables = (await functionVariables(address, signal)).filter(variable => analysisName.test(variable.name));
	if (!variables.length) throw new Error('No named variables in this function.');
	const variable = variables.find(item => item.name === token);
	const name = variable?.name ?? await chooseOption('Rename variable', 'Variable', variables.map(item => [
		item.name, item.name + (item.type ? ' · ' + item.type : '')
	]), 'Select');
	if (name && !signal.aborted && await renameVariable(address, name)) refreshAfterEdit();
}

async function renderDecompiler(container, signal) {
	const address = state.address;
	const [output, fn] = await Promise.all([command('e cmd.pdc=?', signal), functionAt(address, signal)]);
	signal.throwIfAborted();
	const names = output.trim().split(/\s+/).filter(name => /^[\w.-]+$/.test(name));
	const choices = [...new Set(['pdc', ...names])];
	const preferred = decompilerPreferences.backend || String(state.options.get('cmd.pdc')?.value || 'pdc');
	const selected = choices.includes(preferred) ? preferred : 'pdc';
	const entry = opAddress(fn) || address;
	container.innerHTML = '<div class="panel-bar"><label>Decompiler <select id="decompiler-select">'
		+ choices.map(name => `<option value="${name}" ${name === selected ? 'selected' : ''}>${name}</option>`).join('')
		+ '</select></label><button type="button" id="decompiler-settings" aria-controls="decompiler-config">Settings</button>'
		+ '<button type="button" id="decompiler-actions" aria-haspopup="true">Actions</button>'
		+ '<label><input id="decompiler-addresses" type="checkbox"> Show addresses</label>'
		+ '<span class="mono muted">' + entry + '</span></div>'
		+ '<div class="panel-body" id="decompiler-config" hidden>'
		+ '<label><input type="checkbox" id="decompiler-cache"> Cache results</label>'
		+ '<div id="decompiler-options"></div></div><div id="decompiler-result"></div>';
	const backend = $('decompiler-select');
	const result = $('decompiler-result');
	const settings = $('decompiler-config');
	const addresses = $('decompiler-addresses');
	const cache = $('decompiler-cache');
	let revision = 0;

	const updateAddressColumn = () => {
		const annotated = Boolean(result.querySelector('[data-line-address]'));
		result.classList.toggle('show-addresses', addresses.checked && annotated);
		addresses.title = annotated ? '' : 'The selected output has no line addresses.';
	};
	const setAddresses = visible => {
		decompilerPreferences.addresses = visible;
		addresses.checked = visible;
		updateAddressColumn();
		localStorage.setItem('r2.panels.decompiler.addresses', String(visible));
	};
	const setCache = enabled => {
		decompilerPreferences.cache = enabled;
		cache.checked = enabled;
		if (!enabled) clearDecompilerCache();
		localStorage.setItem('r2.panels.decompiler.cache', String(enabled));
	};
	const load = async (refresh = false) => {
		const next = ++revision;
		const name = backend.value;
		if (!choices.includes(name)) return;
		const key = name + ':' + entry;
		let markup = decompilerPreferences.cache && !refresh && decompilerCache.get(key);
		if (!markup) {
			const generation = decompilerGeneration;
			result.textContent = 'Decompiling…';
			markup = await decompileMarkup(entry, name, signal);
			signal.throwIfAborted();
			if (revision !== next) return;
			if (markup && decompilerPreferences.cache && generation === decompilerGeneration) {
				decompilerCache.delete(key);
				if (decompilerCache.size >= 24) decompilerCache.delete(decompilerCache.keys().next().value);
				decompilerCache.set(key, markup);
			}
		}
		result.innerHTML = markup ? '<pre class="decompiler">' + markup + '</pre>'
			: message('No decompiler output. Analyze or define a function at this address.');
		updateAddressColumn();
		highlightAddress(false);
	};
	const displayOptions = async () => {
		const name = backend.value.toLowerCase();
		$('decompiler-options').textContent = 'Loading settings…';
		await loadConfig(signal);
		signal.throwIfAborted();
		if (name !== backend.value.toLowerCase()) return;
		const prefixes = [name + '.', ...(name === 'pdg' ? ['ghidra.', 'r2ghidra.']
			: name === 'pdd' ? ['r2dec.'] : name === 'pda' ? ['r2ai.'] : [])];
		const options = [...state.options.values()].filter(item =>
			prefixes.some(prefix => item.name.startsWith(prefix)) || (name === 'pdc' && item.name === 'asm.pseudo'));
		$('decompiler-options').innerHTML = options.length ? settingRows(options) : '<p class="muted">No engine settings exposed.</p>';
	};
	const showSettings = visible => {
		decompilerPreferences.config = visible;
		settings.hidden = !visible;
		$('decompiler-settings').setAttribute('aria-expanded', visible);
		if (visible) run(displayOptions);
	};
	const decompilerActions = event => {
		const target = event.target;
		const location = target.closest('.dec_stmt')?.dataset.location || target.closest('.dec-line')?.dataset.lineAddress || state.address;
		const token = decompilerToken(event, result);
		const selection = window.getSelection();
		const selectedText = result.contains(selection?.anchorNode) ? String(selection) : '';
		const items = [
			...addressActions(location),
			['Edit comment', () => editComment(location)],
			...(fn ? [
				['Rename function', () => renameFunction(fn)],
				['Rename variable…', () => renameDecompilerVariable(entry, token, signal)]
			] : []),
			[decompilerPreferences.addresses ? 'Hide addresses' : 'Show addresses', () => setAddresses(!decompilerPreferences.addresses)],
			[decompilerPreferences.cache ? 'Disable result cache' : 'Enable result cache', () => setCache(!decompilerPreferences.cache)],
			['Configure decompiler', () => showSettings(true)],
			['Re-decompile', () => load(true)]
		];
		if (selectedText) items.unshift(['Copy selection', () => copyText(selectedText)]);
		return items;
	};
	backend.onchange = event => {
		decompilerPreferences.backend = event.target.value;
		localStorage.setItem('r2.panels.decompiler', event.target.value);
		if (!settings.hidden) run(displayOptions);
		run(load);
	};
	$('decompiler-actions').onclick = event => {
		event.stopPropagation();
		const context = menuEvent(event.currentTarget);
		showMenu(context, decompilerActions(context));
	};
	$('decompiler-settings').onclick = () => showSettings(settings.hidden);
	addresses.onchange = () => setAddresses(addresses.checked);
	cache.onchange = () => setCache(cache.checked);
	settings.onchange = event => {
		if (event.target.dataset.config) run(async () => { await changeSetting(event.target); if (!signal.aborted) await load(); });
	};
	bindRowMenu(result, '.decompiler', (_, event) => decompilerActions(event));
	result.onkeydown = event => {
		if (event.target.matches('.dec_stmt') && (event.key === 'Enter' || event.key === ' ')) {
			event.preventDefault();
			run(() => seek(event.target.dataset.address, 'decompiler', undefined, true));
		}
	};
	setAddresses(decompilerPreferences.addresses);
	cache.checked = decompilerPreferences.cache;
	showSettings(decompilerPreferences.config);
	await load();
}

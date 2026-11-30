let decompilerPreference = '';

function decompilerText(data) {
	if (typeof data?.code !== 'string') return '';
	const bytes = new TextEncoder().encode(data.code);
	const decoder = new TextDecoder();
	const read = (start, end) => esc(decoder.decode(bytes.subarray(start, end)));
	const offsets = list(data.annotations).filter(item => item.type === 'offset')
		.sort((a, b) => a.start - b.start);
	let output = '';
	let position = 0;
	for (const item of offsets) {
		const address = hex(item.offset);
		if (!address || !Number.isInteger(item.start) || !Number.isInteger(item.end)
			|| item.start < position || item.end <= item.start || item.end > bytes.length) continue;
		output += read(position, item.start) + `<span class="dec_stmt" role="button" tabindex="0" data-location="${address}" data-address="${address}" data-view="decompiler" title="${address}">`
			+ read(item.start, item.end) + '</span>';
		position = item.end;
	}
	return output + read(position);
}

async function renderDecompiler(container, signal) {
	const names = (await command('e cmd.pdc=?', signal)).trim().split(/\s+/).filter(name => /^[\w.-]+$/.test(name));
	signal.throwIfAborted();
	const choices = [...new Set(['pdc', ...names])];
	const configured = String(state.options.get('cmd.pdc')?.value || 'pdc');
	const preferred = decompilerPreference || configured;
	const selected = choices.includes(preferred) ? preferred : 'pdc';
	container.innerHTML = '<div class="panel-bar"><label>Decompiler <select id="decompiler-select">'
		+ choices.map(name => `<option value="${name}" ${name === selected ? 'selected' : ''}>${name}</option>`).join('')
		+ '</select></label><button type="button" id="decompiler-settings" aria-expanded="false">Settings</button>'
		+ '<span class="mono muted">' + state.address + '</span></div>'
		+ '<div class="panel-body" id="decompiler-config" hidden></div><div id="decompiler-result"></div>';
	const result = $('decompiler-result');
	let revision = 0;
	const load = async () => {
		const next = ++revision;
		const address = state.address;
		const name = $('decompiler-select').value;
		result.textContent = 'Decompiling…';
		const suffix = ' @ ' + address + ' @e:cmd.pdc=' + (name === 'pdc' ? '' : name);
		let output;
		if (name === 'pdc') {
			const raw = (await command('pdcj' + suffix, signal)).trim();
			try { output = decompilerText(parseR2JSON(raw)); } catch {}
		}
		if (!output) output = esc((await command('pdc' + suffix, signal)).trim());
		signal.throwIfAborted();
		if (next !== revision) return;
		result.innerHTML = output ? '<pre class="decompiler">' + output + '</pre>'
			: message('No decompiler output. Analyze or define a function at this address.');
		highlightAddress(false);
	};
	const settings = $('decompiler-config');
	const displayOptions = async () => {
		settings.textContent = 'Loading settings…';
		await loadConfig(signal);
		signal.throwIfAborted();
		const name = $('decompiler-select').value.toLowerCase();
		const options = [...state.options.values()].filter(entry =>
			entry.name.startsWith(name + '.') || (name === 'pdc' && entry.name === 'asm.pseudo'));
		settings.innerHTML = options.length ? settingRows(options) : '<p class="muted">No settings for this decompiler.</p>';
	};
	$('decompiler-select').onchange = event => {
		decompilerPreference = event.target.value;
		if (!settings.hidden) run(displayOptions);
		run(load);
	};
	$('decompiler-settings').onclick = event => {
		settings.hidden = !settings.hidden;
		event.target.setAttribute('aria-expanded', !settings.hidden);
		if (!settings.hidden) run(displayOptions);
	};
	settings.onchange = event => {
		if (event.target.dataset.config) run(async () => { await changeSetting(event.target); if (!signal.aborted) await load(); });
	};
	result.onkeydown = event => {
		if (event.target.matches('.dec_stmt') && (event.key === 'Enter' || event.key === ' ')) {
			event.preventDefault();
			run(() => seek(event.target.dataset.address, 'decompiler', undefined, true));
		}
	};
	await load();
}

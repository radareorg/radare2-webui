const defaultSyntax = {
	addr: '#8ebcff', flow: '#8ebcff', comment: '#a4afbf', fname: '#e9ca8a', num: '#e9ca8a',
	other: '#e5eaf1', mov: '#9bc4ff', call: '#a1d99c', jmp: '#a1d99c', ret: '#ffa7ab'
};
const knownSettings = ['asm.addr', 'asm.bytes', 'asm.flags', 'asm.lines', 'asm.xrefs',
	'asm.cmt.right', 'asm.pseudo', 'asm.describe', 'asm.emu', 'asm.esil', 'asm.varsub',
	'asm.arch', 'asm.bits', 'asm.syntax', 'scr.utf8', 'io.cache'];

function applyDisplayOptions() {
	const bytes = localStorage.getItem('r2.panels.asm.bytes');
	if (bytes != null && state.options.has('asm.bytes')) state.options.get('asm.bytes').value = bytes === 'true';
}

async function loadConfig(signal) {
	if (state.fullConfig) return;
	const entries = list(await json('e??j', signal));
	signal.throwIfAborted();
	if (!entries.length) return;
	for (const entry of entries) state.options.set(entry.name, entry);
	state.fullConfig = true;
	applyDisplayOptions();
}

function setChromeTheme(theme) {
	const preference = ['dark', 'light', 'system'].includes(theme) ? theme : 'dark';
	const appearance = preference === 'system' ? (themeMedia.matches ? 'dark' : 'light') : preference;
	if (root.dataset.theme !== appearance) clearDecompilerCache();
	root.dataset.theme = appearance;
	localStorage.setItem('r2.panels.theme', preference);
	applyPalette();
}

const themeMedia = matchMedia('(prefers-color-scheme: dark)');
themeMedia.addEventListener('change', () => {
	if (localStorage.getItem('r2.panels.theme') === 'system') setChromeTheme('system');
});

function rgbHex(rgb) {
	if (!Array.isArray(rgb) || rgb.length < 3 || !rgb.slice(0, 3).every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return '';
	return '#' + rgb.slice(0, 3).map(n => n.toString(16).padStart(2, '0')).join('');
}

function syntaxColorAdjuster() {
	const luminance = rgb => rgb.reduce((sum, byte, i) => {
		const c = byte / 255;
		return sum + (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4) * [.2126, .7152, .0722][i];
	}, 0);
	const fromHex = color => color.match(/[a-f\d]{2}/gi).map(pair => parseInt(pair, 16));
	const styles = getComputedStyle(root);
	const backgrounds = ['--bg', '--raised', '--selection'].map(key => luminance(fromHex(styles.getPropertyValue(key))));
	const foreground = fromHex(styles.getPropertyValue('--text'));
	return value => {
		const raw = fromHex(value);
		let adjusted = raw;
		for (let mix = 0; mix < 1; mix += .05) {
			const l = luminance(adjusted);
			if (backgrounds.every(bg => (Math.max(l, bg) + .05) / (Math.min(l, bg) + .05) >= 4.5)) break;
			adjusted = raw.map((c, i) => Math.round(c + (foreground[i] - c) * Math.min(1, mix + .05)));
		}
		return rgbHex(adjusted);
	};
}

function applyPalette() {
	const adjust = syntaxColorAdjuster();
	const colors = { ...defaultSyntax };
	for (const [name, rgb] of Object.entries(state.palette)) {
		const color = rgbHex(rgb);
		if (color && /^[\w.]+$/.test(name) && !name.startsWith('gui.') && !name.startsWith('widget.')) colors[name] = color;
	}
	if (!state.palette.addr && rgbHex(state.palette.offset)) colors.addr = rgbHex(state.palette.offset);
	for (const [name, value] of Object.entries(colors)) {
		root.style.setProperty('--syntax-' + name.replace(/\./g, '-'), adjust(value));
	}
}

function settingRows(entries) {
	return table(['Setting', 'Value', 'Description'], entries.map(entry => {
		const label = esc(entry.name);
		const type = entry.type === 'bool' ? 'checkbox' : 'text';
		const value = type === 'checkbox' ? (enabled(entry.name) ? 'checked' : '') : 'value="' + esc(entry.value) + '"';
		return ['<span class="mono">' + label + '</span>',
			`<input type="${type}" aria-label="${label}" data-config="${label}" ${value} ${entry.ro ? 'disabled' : ''}>`,
			esc(entry.desc)];
	}));
}

async function changeSetting(input) {
	const name = input.dataset.config;
	const entry = state.options.get(name);
	if (!entry || entry.ro || !/^[\w.]+$/.test(name)) return;
	const value = input.type === 'checkbox' ? String(input.checked) : input.value;
	if (name === 'asm.bytes') {
		// The HTTP server can reset asm.bytes before each command.
		localStorage.setItem('r2.panels.asm.bytes', value);
		applyDisplayOptions();
		center.querySelectorAll('[data-config="asm.bytes"]').forEach(control => { control.checked = enabled(name); });
		return;
	}
	if (/[\x00-\x1f"'\\;|`<>@~#$]/.test(value)) {
		input.value = entry.value;
		throw new Error('This setting value contains unsupported characters. Use the command console for advanced values.');
	}
	input.disabled = true;
	try {
		await command('e ' + name + '=' + value);
		clearDecompilerCache();
		const actual = (await command('e ' + name)).trim();
		entry.value = input.type === 'checkbox' ? actual === 'true' : actual;
		center.querySelectorAll('[data-config]').forEach(control => {
			if (control.dataset.config !== name) return;
			if (control.type === 'checkbox') control.checked = enabled(name);
			else control.value = entry.value;
		});
		if (actual !== value) setStatus(name + ' is ' + actual);
	} finally {
		input.disabled = entry.ro;
	}
}

async function renderSettings(container, signal) {
	const [result] = await Promise.all([json('ecoj', signal), loadConfig(signal)]);
	const themes = list(result).filter(name => typeof name === 'string' && /^[\w.-]+$/.test(name));
	signal.throwIfAborted();
	const appearance = localStorage.getItem('r2.panels.theme');
	const appearanceOptions = ['dark', 'light', 'system'].map(theme =>
		`<option value="${theme}" ${theme === appearance ? 'selected' : ''}>${theme[0].toUpperCase() + theme.slice(1)}</option>`
	).join('');
	container.innerHTML = '<div class="panel-body"><h3>Appearance</h3><div class="panel-bar">'
		+ '<label>Interface <select id="chrome-theme">' + appearanceOptions + '</select></label>'
		+ '<label>Syntax palette <select id="syntax-theme"><option value="">Custom</option>'
		+ themes.map(name => `<option value="${name}" ${name === state.syntaxTheme ? 'selected' : ''}>${name}</option>`).join('')
		+ '</select></label><button type="button" id="random-palette">Randomize</button><button type="button" id="reset-palette">Default</button></div>'
		+ '<details><summary>Edit syntax colors</summary><div id="palette" class="palette"></div></details>'
		+ '<h3>Disassembly</h3>' + settingRows(knownSettings.map(key => state.options.get(key)).filter(Boolean))
		+ '<h3>All settings</h3><label>Filter <input type="search" id="settings-search" placeholder="Name or description"></label>'
		+ '<div id="settings-results"></div></div>';
	const palette = $('palette');
	const display = () => {
		palette.innerHTML = Object.entries(state.palette).filter(([name, value]) =>
			/^[\w.]+$/.test(name) && !name.startsWith('widget.') && !name.startsWith('gui.background') && rgbHex(value)
		).map(([name, value]) =>
			`<label><input type="color" data-color="${name}" value="${rgbHex(value)}">${name}</label>`
		).join('');
	};
	const load = async (request, theme) => {
		await command(request);
		state.palette = await json('ecj') || {};
		state.syntaxTheme = theme;
		clearDecompilerCache();
		applyPalette();
		if (!signal.aborted) {
			$('syntax-theme').value = theme;
			display();
		}
	};
	$('chrome-theme').onchange = event => setChromeTheme(event.target.value);
	$('syntax-theme').onchange = event => {
		const name = event.target.value;
		if (themes.includes(name)) run(() => load('eco ' + name, name));
	};
	$('random-palette').onclick = () => run(() => load('ecr', ''));
	$('reset-palette').onclick = () => run(() => load('ecd', 'default'));
	palette.onchange = event => {
		const name = event.target.dataset.color;
		if (Object.hasOwn(state.palette, name) && /^#[\da-f]{6}$/.test(event.target.value)) {
			run(() => load('ec ' + name + ' rgb:' + event.target.value.slice(1), ''));
		}
	};
	$('settings-search').oninput = event => {
		const query = event.target.value.trim().toLowerCase();
		const matches = query ? [...state.options.values()].filter(entry =>
			(entry.name + ' ' + entry.desc).toLowerCase().includes(query)) : [];
		$('settings-results').innerHTML = matches.length
			? settingRows(matches.slice(0, 80)) + (matches.length > 80 ? message('Refine the filter to see fewer results.') : '')
			: query ? message('No matching settings.') : '';
	};
	container.firstElementChild.onchange = event => {
		if (event.target.dataset.config) run(() => changeSetting(event.target));
	};
	bindRowMenu(container.firstElementChild, 'tbody tr', (row, event) => {
		if (event.target.closest('input, select, textarea')) return [];
		const name = row.querySelector('[data-config]')?.dataset.config;
		return name ? [copyAction('Copy setting name', name)] : [];
	});
	display();
}

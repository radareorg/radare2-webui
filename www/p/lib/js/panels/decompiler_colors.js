const codeMetaPalette = new Map([
	['keyword', 'pop'], ['comment', 'comment'], ['datatype', 'var-type'],
	['function_name', 'fname'], ['function_parameter', 'args'], ['local_variable', 'var-name'],
	['constant_variable', 'num'], ['global_variable', 'flag']
]);
const codeEncoder = new TextEncoder();
const syntaxColor = key => 'var(--syntax-' + key + ', var(--text))';

function codeMetaStyles(data, size) {
	return list(data.annotations).flatMap(item => {
		const role = item?.type === 'syntax_highlight' && codeMetaPalette.get(item.syntax_highlight);
		if (!role) return [];
		const { start, end } = item;
		return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= size
			? [{ start, end, color: syntaxColor(role) }] : [];
	}).sort((a, b) => a.start - b.start || a.end - b.end);
}

const terminalColors = ['#000000', '#800000', '#008000', '#808000', '#000080', '#800080', '#008080', '#c0c0c0',
	'#808080', '#ff0000', '#00ff00', '#ffff00', '#0000ff', '#ff00ff', '#00ffff', '#ffffff'];

function terminalColor(index) {
	if (!Number.isInteger(index) || index < 0 || index > 255) return '';
	if (index < 16) return terminalColors[index];
	if (index >= 232) return rgbHex(Array(3).fill((index - 232) * 10 + 8));
	index -= 16;
	return rgbHex([Math.floor(index / 36), Math.floor(index / 6) % 6, index % 6].map(value => value && value * 40 + 55));
}

function terminalForeground(parameters, previous) {
	const codes = parameters.split(';').map(Number);
	let color = previous;
	for (let i = 0; i < codes.length; i++) {
		const value = codes[i];
		if (value === 0 || value === 39) color = '';
		else if (value >= 30 && value <= 37) color = terminalColor(value - 30);
		else if (value >= 90 && value <= 97) color = terminalColor(value - 82);
		else if (value === 38 || value === 48) {
			const mode = codes[++i];
			const extra = mode === 2 ? 3 : mode === 5 ? 1 : 0;
			if (value === 38) {
				if (mode === 2) color = rgbHex(codes.slice(i + 1, i + 4));
				else if (mode === 5) color = terminalColor(codes[i + 1]);
			}
			i += extra;
		}
	}
	return color;
}

function colorizedCode(output, palette, adjust) {
	// Match the native code palette first when another palette entry shares its RGB.
	const nativeKeys = ['comment', 'push', 'num', 'str', 'label'];
	const paletteByColor = new Map();
	for (const name of [...nativeKeys, ...Object.keys(palette)]) {
		const color = rgbHex(palette[name]);
		if (color && /^[\w.-]+$/.test(name) && !name.startsWith('gui.') && !name.startsWith('widget.')
			&& !paletteByColor.has(color)) paletteByColor.set(color, syntaxColor(name.replace(/\./g, '-')));
	}
	const styles = [];
	const pieces = [];
	const adjusted = new Map();
	let byte = 0;
	let last = 0;
	let shade = '';
	const append = end => {
		if (end === last) return;
		const text = output.slice(last, end);
		pieces.push(text);
		const next = byte + codeEncoder.encode(text).length;
		if (shade) {
			if (!adjusted.has(shade)) adjusted.set(shade, paletteByColor.get(shade) ?? adjust(shade));
			styles.push({ start: byte, end: next, color: adjusted.get(shade) });
		}
		byte = next;
	};
	for (const match of output.matchAll(/\x1b\[([0-?]*)[ -/]*([@-~])/g)) {
		append(match.index);
		last = match.index + match[0].length;
		if (match[2] === 'm' && /^[\d;]*$/.test(match[1])) shade = terminalForeground(match[1], shade);
	}
	append(output.length);
	return { code: pieces.join(''), styles };
}

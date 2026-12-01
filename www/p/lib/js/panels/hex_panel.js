const hexChunk = 512n;
const lineBytes = 16n;

async function renderHex(container, signal) {
	const address = BigInt(state.address);
	const [files, ranges, definitions, links] = await Promise.all([
		json('oj', signal), memoryRanges(signal), structDefinitions(signal), typeLinks(signal)
	]);
	signal.throwIfAborted();
	const descriptors = list(files);
	const active = descriptors.find(file => file.raised) || descriptors.find(file => file.fd === state.info.core?.fd);
	const currentRange = containingRange(ranges, address);
	const initialRange = currentRange || adjacentRange(ranges, address, 1) || adjacentRange(ranges, address, -1);
	const initial = initialRange && !currentRange ? initialRange.start : address;
	const regionFor = at => containingRange(ranges, at);
	const canWrite = at => {
		const source = descriptors.find(file => file.fd === regionFor(at)?.fd);
		return (source?.writable ?? active?.writable ?? state.info.core?.iorw) === true || enabled('io.cache');
	};
	const loadPage = async (direction, boundary) => {
		let from = boundary;
		let range = regionFor(from + (direction < 0 ? -1n : 0n));
		if (!range && ranges.length) {
			range = adjacentRange(ranges, from, direction);
			if (!range) return;
			from = direction < 0 ? range.end : range.start;
		}
		const base = direction < 0 ? [range?.start ?? 0n, from - hexChunk].reduce((a, b) => a > b ? a : b) : from;
		const limit = direction < 0 ? from : range?.end ?? from + hexChunk;
		const count = Math.min(Number(limit - base), Number(hexChunk));
		if (!hex(base) || count <= 0) return;
		const bytes = list(await json('p8j ' + count + ' @ ' + hex(base), signal)).slice(0, count);
		if (bytes.length) return { base, end: base + BigInt(bytes.length), bytes };
	};
	const aligned = initial - initial % lineBytes;
	const start = initialRange && aligned < initialRange.start ? initialRange.start : aligned;
	const [before, after] = await Promise.all([loadPage(-1, start), loadPage(1, start)]);
	signal.throwIfAborted();
	let anchor = initial;
	let head = initial;
	let dragging = false;
	let loaded = [];
	let focused;
	const layouts = links.map(link => ({
		...link, layout: definitions.has(link.name) ? structLayout(definitions.get(link.name), definitions, link.address) : null
	}));
	const overlays = layouts.flatMap(item => item.layout ? overlayFields(item.layout) : []);
	const maps = new Map(layouts.map(item => [item.address, item]));
	const fields = new Map();
	const bigEndian = enabled('cfg.bigendian');
	container.innerHTML = '<div class="hex-controls"><div class="panel-bar">'
		+ '<button type="button" id="hex-copy">Copy bytes</button><button type="button" id="hex-edit">Edit bytes</button>'
		+ '<button type="button" id="hex-map">Map struct</button><button type="button" id="hex-define">Define struct</button>'
		+ '<span id="hex-selection" class="muted" aria-live="polite"></span></div><div id="hex-types"></div></div>'
		+ (!currentRange && ranges.length ? message('Address is outside the mapped ranges. Showing ' + hex(initial) + '.') : '')
		+ '<div class="hex-grid"></div>';
	const grid = container.querySelector('.hex-grid');
	const range = () => anchor < head ? [anchor, head] : [head, anchor];
	const pairs = new Map();

	function update() {
		const [start, end] = range();
		for (const pair of pairs.values()) {
			const selected = pair.address >= start && pair.address <= end;
			pair.hex.classList.toggle('selected', selected);
			pair.ascii.classList.toggle('selected', selected);
		}
		if (focused) focused.tabIndex = -1;
		focused = pairs.get(hex(head))?.hex;
		if (focused) focused.tabIndex = 0;
		const count = end - start + 1n;
		const location = loaded.length ? hex(start) + ' · ' + count + (count === 1n ? ' byte' : ' bytes') : '';
		const field = pairs.get(hex(start))?.hex.dataset.field;
		$('hex-selection').textContent = [location, field].filter(Boolean).join(' · ');
		$('hex-copy').disabled = !loaded.length;
		$('hex-edit').disabled = !loaded.length || !canWrite(start);
		$('hex-edit').title = canWrite(start) ? 'Write at the selection' : 'Open the file writable or enable io.cache to edit bytes';
		$('hex-map').disabled = !loaded.length;
	}

	function cachedBytes(start, end) {
		const output = [];
		while (start < end) {
			const page = loaded.find(page => page.base <= start && start < page.end);
			if (!page) return null;
			const next = end < page.end ? end : page.end;
			output.push(...page.bytes.slice(Number(start - page.base), Number(next - page.base)));
			start = next;
		}
		return output;
	}

	async function selectionBytes() {
		const [start, end] = range();
		const count = end - start + 1n;
		if (count > 65536n) throw new Error('Select at most 64 KiB at a time.');
		const region = regionFor(start);
		if (ranges.length && (!region || end >= region.end)) throw new Error('The selection crosses a mapped range boundary.');
		return cachedBytes(start, end + 1n) || list(await json('p8j ' + count + ' @ ' + hex(start), signal));
	}
	const byteText = values => values.map(value => value.toString(16).padStart(2, '0')).join(' ');
	const copy = async () => {
		await copyText(byteText(await selectionBytes()));
		setStatus('Copied selected bytes');
	};
	const edit = async () => {
		const [first] = range();
		if (!canWrite(first)) return;
		const target = hex(first);
		const selection = byteText(await selectionBytes());
		const input = prompt('Hex bytes at ' + target, selection);
		if (input == null) return;
		const value = input.replace(/\s+/g, '').toLowerCase();
		const limit = regionFor(first)?.end;
		if (!/^(?:[\da-f]{2})+$/.test(value) || value.length / 2 > 65536
			|| (limit && first + BigInt(value.length / 2) > limit)) throw new Error('Enter complete hex byte pairs within the mapped range.');
		await command('wx ' + value + ' @ ' + target);
		const actual = (await command(`p8 ${value.length / 2} @ ${target}`)).trim().toLowerCase();
		if (actual !== value) throw new Error('radare2 did not write the requested bytes.');
		if (!signal.aborted) {
			for (const page of loaded) {
				for (let i = 0; i < page.bytes.length; i++) {
					const offset = page.base + BigInt(i) - first;
					if (offset >= 0n && offset < BigInt(value.length / 2)) {
						const byte = parseInt(value.slice(Number(offset) * 2, Number(offset) * 2 + 2), 16);
						page.bytes[i] = byte;
						const pair = pairs.get(hex(page.base + BigInt(i)));
						pair.hex.textContent = byte.toString(16).padStart(2, '0');
						pair.ascii.textContent = ascii(byte);
						for (const cell of [pair.hex, pair.ascii]) {
							cell.classList.toggle('dim', byte === 0 || byte === 255);
							cell.title = (cell.dataset.field ? cell.dataset.field + ' · ' : '') + cell.dataset.byte + ' · ' + pair.hex.textContent;
						}
					}
				}
			}
			updateFieldValues();
		}
		clearDecompilerCache();
		setStatus('Bytes written at ' + target);
	};

	function drawTypes() {
		if (!layouts.length) return;
		const panel = document.createElement('details');
		panel.className = 'hex-types panel-body';
		panel.open = layouts.some(item => item.layout && item.layout.start <= address && address < item.layout.end);
		const drawFields = nodes => '<ul>' + nodes.map(field => {
			const key = String(fields.size);
			fields.set(key, field);
			const branch = field.children.length ? '<details open><summary>' + fieldLabel(field, key) + '</summary>' + drawFields(field.children) + '</details>'
				: fieldLabel(field, key) + ` <span class="hex-field-value" data-field-value="${key}"></span>`;
			return '<li>' + branch + '</li>';
		}).join('') + '</ul>';
		const roots = layouts.map(({ address, name, layout }) => {
			const active = layout && layout.start <= initial && initial < layout.end;
			return '<details ' + (active ? 'open' : '') + '><summary>'
				+ '<span class="mono">' + esc(name) + ' · ' + address + '</span>'
				+ ' <button type="button" data-jump="' + address + '">Show</button> <button type="button" data-unmap="' + address + '">Unmap</button></summary>'
				+ (layout ? drawFields(layout.children) : message('Struct definition unavailable.')) + '</details>';
		}).join('');
		panel.innerHTML = '<summary>Mapped structs (' + layouts.length + ')</summary>' + roots;
		$('hex-types').append(panel);
		bindRowMenu(panel, '[data-field-id]', row => {
			const field = fields.get(row.dataset.fieldId);
			const value = formatField(field, cachedBytes, bigEndian);
			return [
				['Select field bytes', () => row.click()],
				copyAction('Copy field name', field.path),
				copyAction('Copy address', hex(field.start)),
				...(value !== '—' ? [copyAction('Copy field value', value)] : [])
			];
		});
		panel.onclick = event => {
			const target = event.target.closest('button');
			if (!target) return;
			event.preventDefault();
			const { fieldId, unmap, jump } = target.dataset;
			if (unmap) run(async () => { await updateTypeLink(unmap); if (!signal.aborted) renderView(); });
			else if (jump) run(() => seek(jump, 'hex'));
			else if (fieldId != null) {
				const field = fields.get(fieldId);
				const cell = pairs.get(hex(field.start))?.hex;
				if (cell) {
					anchor = field.start;
					head = field.end - 1n;
					update();
					cell.scrollIntoView({ block: 'center', inline: 'nearest' });
				} else run(() => seek(hex(field.start), 'hex'));
			}
		};
	}

	function updateFieldValues() {
		for (const value of container.querySelectorAll('[data-field-value]')) {
			value.textContent = formatField(fields.get(value.dataset.fieldValue), cachedBytes, bigEndian);
		}
	}

	const ascii = value => value >= 32 && value < 127 ? String.fromCharCode(value) : '·';
	function draw(page) {
		const node = document.createElement('div');
		node.className = 'hex-page';
		const rows = [];
		const visibleFields = overlays.filter(field => field.start < page.end && page.base < field.end);
		const addressWidth = hex(page.end - 1n).length;
		for (let offset = 0; offset < page.bytes.length; offset += Number(lineBytes)) {
			const chunk = page.bytes.slice(offset, offset + Number(lineBytes));
			const bytePairs = chunk.map((value, i) => {
				const at = page.base + BigInt(offset + i);
				const byte = value.toString(16).padStart(2, '0');
				const field = visibleFields.reduce((match, item) =>
					item.start <= at && at < item.end && (!match || item.end - item.start <= match.end - match.start) ? item : match, null);
				const title = [field?.path, hex(at), byte].filter(Boolean).join(' · ');
				const attr = field ? ` class="mapped-byte" style="--field-hue:${field.hue}" data-field="${esc(field.path)}"`
					: value === 0 || value === 255 ? ' class="dim"' : '';
				const markup = text => `<button type="button" data-byte="${hex(at)}" title="${esc(title)}" tabindex="-1"${attr}>${esc(text)}</button>`;
				return [markup(byte), markup(ascii(value))];
			});
			rows.push('<div class="hex-row"><span>' + hex(page.base + BigInt(offset)).padStart(Math.max(10, addressWidth), '\u00a0') + '</span>'
				+ '<span class="hex-bytes">' + bytePairs.map(pair => pair[0]).join('') + '</span>'
				+ '<span class="hex-ascii">' + bytePairs.map(pair => pair[1]).join('') + '</span></div>');
		}
		node.innerHTML = rows.join('');
		return node;
	}

	const scroll = scrollingPages(container, grid, signal, (direction, page) =>
		loadPage(direction, direction < 0 ? page.base : page.end), draw, pageData => {
		loaded = pageData;
		pairs.clear();
		const raw = [...grid.querySelectorAll('.hex-bytes button')];
		const text = grid.querySelectorAll('.hex-ascii button');
		raw.forEach((cell, i) => pairs.set(cell.dataset.byte, { address: BigInt(cell.dataset.byte), hex: cell, ascii: text[i] }));
		for (const page of grid.children) page.classList.remove('hex-gap');
		for (let i = 1; i < loaded.length; i++) {
			if (loaded[i - 1].end < loaded[i].base) grid.children[i].classList.add('hex-gap');
		}
		update();
		updateFieldValues();
	});

	const map = async () => {
		const [start] = range();
		if (!definitions.size) throw new Error('Define a struct before mapping it.');
		const target = hex(start);
		const options = [...definitions.keys()].sort().map(name => [name, name]);
		const name = await chooseOption('Map struct at ' + target, 'Struct', options, 'Map');
		if (!name || signal.aborted) return;
		await updateTypeLink(target, name);
		if (!signal.aborted) await seek(target, 'hex');
	};
	$('hex-copy').onclick = () => run(copy);
	$('hex-edit').onclick = () => run(edit);
	$('hex-map').onclick = () => run(map);
	$('hex-define').onclick = () => run(async () => {
		const source = await defineTypeDialog();
		if (source == null || signal.aborted) return;
		await defineType(source);
		if (!signal.aborted) renderView();
	});
	grid.onpointerdown = event => {
		const byte = event.target.closest('[data-byte]');
		if (!byte || event.button !== 0) return;
		dragging = true;
		head = BigInt(byte.dataset.byte);
		if (!event.shiftKey) anchor = head;
		update();
	};
	grid.onpointermove = event => {
		if (!dragging || !(event.buttons & 1) || !event.target.matches('[data-byte]')) return;
		head = BigInt(event.target.dataset.byte);
		update();
	};
	grid.onpointerup = grid.onpointercancel = () => { dragging = false; };
	grid.onclick = event => {
		if (event.detail === 0 && event.target.matches('[data-byte]')) {
			head = BigInt(event.target.dataset.byte);
			if (!event.shiftKey) anchor = head;
			update();
		}
	};
	grid.ondblclick = event => {
		if (event.target.matches('[data-byte]') && canWrite(head)) run(edit);
	};
	grid.onkeydown = event => {
		const step = { ArrowLeft: -1n, ArrowRight: 1n, ArrowUp: -16n, ArrowDown: 16n }[event.key];
		if (step == null || !event.target.matches('[data-byte]')) return;
		event.preventDefault();
		const target = head + step;
		run(async () => {
			if (!pairs.has(hex(target))) await scroll.extend(step < 0n ? -1 : 1);
			const cell = pairs.get(hex(target))?.hex;
			if (!cell || signal.aborted) return;
			head = target;
			if (!event.shiftKey) anchor = head;
			update();
			cell.focus();
		});
	};
	bindRowMenu(grid, '[data-byte]', cell => {
		const at = BigInt(cell.dataset.byte);
		const [start, end] = range();
		if (at < start || at > end) {
			anchor = head = at;
			update();
		}
		const selected = hex(range()[0]);
		const items = [
			['Copy bytes', copy],
			copyAction('Copy address', selected),
			['Show in console', async () => {
				$('cmd_output').append(document.createTextNode(byteText(await selectionBytes()) + '\n'));
				setConsole(true);
				$('cmd_output').scrollTop = $('cmd_output').scrollHeight;
			}],
			['Disassemble selection', () => seek(selected, 'disasm')],
			['Map struct…', map]
		];
		if (canWrite(range()[0])) items.push(['Edit bytes', edit]);
		if (maps.has(selected)) items.push(['Unmap struct', async () => { await updateTypeLink(selected); if (!signal.aborted) renderView(); }]);
		return items;
	});
	drawTypes();
	if (before) scroll.insert(before, 1);
	if (after) scroll.insert(after, 1);
	if (loaded.length) {
		pairs.get(hex(initial))?.hex.scrollIntoView({ block: 'center', inline: 'nearest' });
		scroll.start();
	} else grid.innerHTML = message('No bytes at this address.');
	update();
}

function fieldLabel(field, key) {
	return `<button type="button" data-field-id="${key}" class="hex-field" style="--field-hue:${field.hue}">${esc(field.name)}</button>`
		+ ' <span class="mono muted">' + esc(field.type) + ' · ' + hex(field.start) + ' · ' + (field.end - field.start) + ' B</span>';
}

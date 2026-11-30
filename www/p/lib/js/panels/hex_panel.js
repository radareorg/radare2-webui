const hexPageSize = 512;

async function renderHex(container, signal) {
	const address = BigInt(state.address);
	const virtual = enabled('io.va');
	const [files, maps] = await Promise.all([
		json('oj', signal), virtual ? json('omj', signal) : []
	]);
	signal.throwIfAborted();
	const active = list(files).find(file => file.raised) || list(files).find(file => file.fd === state.info.core?.fd);
	const ranges = list(maps).filter(map => hex(map.from) && hex(map.to))
		.map(map => [BigInt(map.from), BigInt(map.to), map.fd]);
	const size = BigInt(active?.size ?? state.info.core?.size ?? 0);
	if (!ranges.length && size > 0n && hex(size - 1n)) ranges.push([0n, size - 1n]);
	const region = ranges.find(([start, end]) => address >= start && address <= end);
	ranges.sort((a, b) => compareAddress(a[0], b[0]));
	const aligned = address - address % 16n;
	const base = region && aligned < region[0] ? region[0] : aligned;
	const limit = region ? region[1] - base + 1n : BigInt(ranges.length ? 0 : hexPageSize);
	const count = Math.min(Number(limit), hexPageSize);
	const data = count ? list(await json(`p8j ${count} @ ${hex(base)}`, signal)).slice(0, count) : [];
	signal.throwIfAborted();
	const mappedFile = list(files).find(file => file.fd === region?.[2]);
	const writable = (mappedFile?.writable ?? active?.writable ?? state.info.core?.iorw) === true || enabled('io.cache');
	const rows = [];
	for (let offset = 0; offset < data.length; offset += 16) {
		const chunk = data.slice(offset, offset + 16);
		const byteButton = (value, index, ascii) => {
			const byte = value.toString(16).padStart(2, '0');
			const text = ascii ? value >= 32 && value < 127 ? String.fromCharCode(value) : '·' : byte;
			const title = hex(base + BigInt(offset + index)) + ' · ' + byte;
			return `<button type="button" class="${value === 0 || value === 255 ? 'dim' : ''}" data-byte="${offset + index}" title="${title}" tabindex="-1">${esc(text)}</button>`;
		};
		rows.push('<div class="hex-row"><span>' + hex(base + BigInt(offset)).padStart(10, '\u00a0') + '</span>'
			+ '<span class="hex-bytes">' + chunk.map((value, i) => byteButton(value, i, false)).join('') + '</span>'
			+ '<span class="hex-ascii">' + chunk.map((value, i) => byteButton(value, i, true)).join('') + '</span></div>');
	}
	container.innerHTML = '<div class="panel-bar">'
		+ '<button type="button" id="hex-prev">Previous page</button><button type="button" id="hex-next">Next page</button>'
		+ '<button type="button" id="hex-copy">Copy bytes</button><button type="button" id="hex-edit">Edit bytes</button>'
		+ '<span id="hex-selection" class="muted" aria-live="polite"></span></div>'
		+ (rows.length ? '<div class="hex-grid">' + rows.join('') + '</div>'
			: message(ranges.length && !region ? 'Address is outside the mapped ranges.' : 'No bytes at this address.'));
	const initial = Number(address - base);
	let anchor = Math.min(initial, data.length - 1);
	let head = anchor;
	let dragging = false;
	const grid = container.querySelector('.hex-grid');
	const byteCells = Array.from(grid?.querySelectorAll('.hex-bytes button') || []);
	const asciiCells = Array.from(grid?.querySelectorAll('.hex-ascii button') || []);
	let focused;
	const range = () => [Math.min(anchor, head), Math.max(anchor, head)];
	const update = () => {
		const [start, end] = range();
		for (let i = 0; i < byteCells.length; i++) {
			const selected = i >= start && i <= end;
			byteCells[i].classList.toggle('selected', selected);
			asciiCells[i].classList.toggle('selected', selected);
		}
		if (focused) focused.tabIndex = -1;
		focused = byteCells[head];
		if (focused) focused.tabIndex = 0;
		$('hex-selection').textContent = data.length ? `${hex(base + BigInt(start))} · ${end - start + 1} byte${end === start ? '' : 's'}` : '';
	};
	const selected = () => {
		const [start, end] = range();
		return data.slice(start, end + 1).map(value => value.toString(16).padStart(2, '0')).join(' ');
	};
	const copy = async () => {
		const text = selected();
		if (navigator.clipboard) await navigator.clipboard.writeText(text);
		else {
			const field = document.createElement('textarea');
			field.value = text;
			field.readOnly = true;
			field.style.position = 'fixed';
			field.style.opacity = '0';
			document.body.append(field);
			field.select();
			const copied = document.execCommand('copy');
			field.remove();
			if (!copied) throw new Error('Clipboard unavailable. Use “Show in console” to select and copy the bytes.');
		}
		setStatus('Copied selected bytes');
	};
	const edit = async () => {
		const target = hex(base + BigInt(range()[0]));
		const input = prompt('Hex bytes at ' + target, selected());
		if (input == null) return;
		const value = input.replace(/\s+/g, '').toLowerCase();
		if (!/^(?:[\da-f]{2})+$/.test(value) || value.length / 2 > data.length - range()[0]) {
			throw new Error('Enter complete hex byte pairs within this page.');
		}
		await command('wx ' + value + ' @ ' + target);
		const actual = (await command(`p8 ${value.length / 2} @ ${target}`)).trim().toLowerCase();
		if (actual !== value) throw new Error('radare2 did not write the requested bytes.');
		renderView();
		setStatus('Bytes written at ' + target);
	};
	const span = BigInt(hexPageSize);
	const previousRegion = ranges.filter(([, end]) => end < address).at(-1);
	const followingRegion = ranges.find(([start]) => start > (region?.[1] ?? address));
	let previous = base >= span ? base - span : 0n;
	let following = base + span;
	if (region && base > region[0] && previous < region[0]) previous = region[0];
	else if (ranges.length && (!region || base === region[0])) {
		previous = previousRegion ? (previousRegion[1] - span + 1n > previousRegion[0]
			? previousRegion[1] - span + 1n : previousRegion[0]) : null;
	}
	if (ranges.length && (!region || following > region[1])) following = followingRegion?.[0];
	for (const [id, destination] of [['hex-prev', hex(previous)], ['hex-next', hex(following)]]) {
		$(id).disabled = !destination || destination === hex(base) || destination === state.address;
		$(id).onclick = () => run(() => seek(destination, 'hex'));
	}
	$('hex-copy').disabled = !data.length;
	$('hex-copy').onclick = () => run(copy);
	$('hex-edit').disabled = !data.length || !writable;
	$('hex-edit').title = writable ? 'Write at the selection' : 'Open the file writable or enable io.cache to edit bytes';
	$('hex-edit').onclick = () => run(edit);
	if (grid) {
		grid.onpointerdown = event => {
			const byte = event.target.closest('[data-byte]');
			if (!byte || event.button !== 0) return;
			dragging = true;
			head = Number(byte.dataset.byte);
			if (!event.shiftKey || anchor < 0) anchor = head;
			update();
		};
		grid.onpointermove = event => {
			if (!dragging || !(event.buttons & 1) || !event.target.matches('[data-byte]')) return;
			head = Number(event.target.dataset.byte);
			update();
		};
		grid.onpointerup = grid.onpointercancel = () => { dragging = false; };
		grid.onclick = event => {
			if (event.detail === 0 && event.target.matches('[data-byte]')) {
				head = Number(event.target.dataset.byte);
				if (!event.shiftKey) anchor = head;
				update();
			}
		};
		grid.ondblclick = event => {
			if (writable && event.target.matches('[data-byte]')) run(edit);
		};
		grid.onkeydown = event => {
			const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -16, ArrowDown: 16 }[event.key];
			if (step == null || !event.target.matches('[data-byte]')) return;
			event.preventDefault();
			head = Math.min(data.length - 1, Math.max(0, head + step));
			if (!event.shiftKey) anchor = head;
			update();
			byteCells[head]?.focus();
		};
		grid.oncontextmenu = event => {
			if (event.shiftKey || !event.target.matches('[data-byte]')) return;
			const index = Number(event.target.dataset.byte);
			const [start, end] = range();
			if (index < start || index > end) {
				anchor = head = index;
				update();
			}
			const items = [
				['Copy bytes', copy],
				['Show in console', () => {
					$('cmd_output').append(document.createTextNode(selected() + '\n'));
					setConsole(true);
					$('cmd_output').scrollTop = $('cmd_output').scrollHeight;
				}],
				['Disassemble selection', () => seek(hex(base + BigInt(range()[0])), 'disasm')]
			];
			if (writable) items.push(['Edit bytes', edit]);
			showMenu(event, items);
		};
		update();
	}
}

async function renderEntropy(container, signal) {
	const maps = list(await json('omj', signal)).filter(map => hex(map.from) && hex(map.to));
	signal.throwIfAborted();
	const length = BigInt(state.info.core?.size || 0);
	if (!maps.length && length > 0n) maps.push({ from: 0, to: length - 1n, name: 'File' });
	if (!maps.length) {
		container.innerHTML = message('No mapped region to sample.');
		return;
	}
	const address = BigInt(state.address);
	const selected = maps.findIndex(map => BigInt(map.from) <= address && address <= BigInt(map.to));
	container.innerHTML = '<div class="panel-bar"><label>Region <select id="entropy-region">'
		+ maps.map((map, i) => `<option value="${i}" ${i === Math.max(0, selected) ? 'selected' : ''}>${esc(map.name || 'Map')} · ${hex(map.from)}–${hex(map.to)}</option>`).join('')
		+ '</select></label><span id="entropy-status" class="muted"></span></div><div class="panel-body" id="entropy-result"></div>';
	let generation = 0;
	const load = async () => {
		const current = ++generation;
		const map = maps[Number($('entropy-region').value)];
		const start = BigInt(map.from);
		const size = BigInt(map.to) - start + 1n;
		const maximum = 8388608n;
		const length = size > maximum ? maximum : size;
		$('entropy-result').textContent = 'Sampling…';
		$('entropy-status').textContent = '';
		const data = await json('p=ej ' + Math.min(Number(length), 160) + ' ' + length + ' @ ' + hex(start), signal);
		signal.throwIfAborted();
		if (current !== generation) return;
		drawEntropy($('entropy-result'), list(data?.entropy));
		$('entropy-status').textContent = data?.blocksize
			? data.blocksize.toLocaleString() + ' bytes per bar' + (size > maximum ? ' · first 8 MiB' : '') : '';
	};
	$('entropy-region').onchange = () => run(load);
	await load();
}

function drawEntropy(container, samples) {
	if (!samples.length) {
		container.textContent = 'No entropy samples returned by radare2.';
		return;
	}
	const left = 28;
	const floor = 218;
	const height = 200;
	const width = 930;
	const step = width / samples.length;
	const grid = [0, 2, 4, 6, 8].map(tick => {
		const y = floor - tick * height / 8;
		return `<line x1="${left}" y1="${y}" x2="${left + width}" y2="${y}"/><text x="0" y="${y + 4}">${tick}</text>`;
	});
	const bars = samples.map((sample, i) => {
		const ratio = Math.max(0, Math.min(1, Number(sample.value) / 255));
		if (!Number.isFinite(ratio)) return '';
		const h = Math.max(1, ratio * height);
		const address = hex(sample.addr);
		const label = `${address} · ${(ratio * 8).toFixed(2)} bits per byte`;
		return `<rect x="${left + i * step}" y="${floor - h}" width="${step}" height="${h}" data-address="${address}" data-view="hex" aria-label="${label}"><title>${label}</title></rect>`;
	});
	container.innerHTML = '<p class="muted">Shannon entropy in bits per byte. Select a bar to inspect its bytes.</p>'
		+ '<svg class="entropy-chart" viewBox="0 0 975 249" aria-label="Entropy by address">'
		+ grid.join('') + bars.join('') + '<text x="28" y="240">' + hex(samples[0].addr) + '</text>'
		+ '<text x="958" y="240" text-anchor="end">' + hex(samples.at(-1).addr) + '</text></svg>';
	const rectangles = [...container.querySelectorAll('rect[data-address]')];
	if (rectangles.length) rectangles[0].setAttribute('tabindex', '0');
	const chart = container.querySelector('svg');
	bindRowMenu(chart, 'rect[data-address]', row => addressActions(row.dataset.address));
	chart.onkeydown = event => {
		const i = rectangles.indexOf(event.target);
		if (i < 0) return;
		if (event.key === 'Enter' || event.key === ' ') run(() => seek(event.target.dataset.address, 'hex'));
		else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
			const next = rectangles[i + (event.key === 'ArrowLeft' ? -1 : 1)];
			if (next) {
				event.target.setAttribute('tabindex', '-1');
				next.setAttribute('tabindex', '0');
				next.focus();
			}
		} else return;
		event.preventDefault();
	};
}

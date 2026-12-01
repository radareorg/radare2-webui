const entropyAlgorithms = new Map([
	['e', { key: 'entropy', label: 'Shannon entropy', unit: 'bits per byte' }],
	['0', { key: 'zero', label: 'Zero bytes (0x00)', unit: '% of bytes', fraction: true }],
	['F', { key: 'ff', label: '0xFF bytes', unit: '% of bytes', fraction: true }],
	['p', { key: 'printable', label: 'Printable bytes', unit: '% of bytes', fraction: true }],
	['z', { key: 'strings', label: 'String bytes', unit: '% of bytes', fraction: true }],
	['d', { key: 'unique', label: 'Unique bytes', unit: 'distinct bytes per block' }],
	['c', { key: 'calls', label: 'Calls', unit: 'calls per block' }],
	['j', { key: 'jumps', label: 'Jumps', unit: 'jumps per block' }],
	['i', { key: 'invalid', label: 'Invalid instructions', unit: 'invalid instructions per block' }],
	['s', { key: 'syscalls', label: 'System and privileged instructions', unit: 'instructions per block' }],
	['m', { key: 'marks', label: 'Flags and marks', unit: 'marks per block' }],
	['a', { key: 'basicblocks', label: 'Function basic blocks', unit: 'reported basic blocks' }],
	['A', { key: 'analysis', label: 'Analysis activity', unit: 'activity score' }],
	['b', { label: 'Raw bytes', unit: 'byte value' }],
	['2', { label: 'Signed 16-bit words', unit: 'signed word value' }],
	['g', { key: 'filesystem', label: 'Filesystem allocation' }]
]);
const filesystemColors = new Map([
	['unmapped', 'border'], ['free', 'syntax-other'], ['allocated', 'syntax-num'],
	['orphan', 'syntax-fname'], ['bad', 'danger'], ['unknown', 'muted'],
	['file', 'syntax-mov'], ['deleted', 'syntax-ret'], ['mixed', 'syntax-pop']
]);
const chartSamples = 160;
const chartByteLimit = 8n * 1024n * 1024n;

function chartRange(region, length, mode = region.mapped ? 'io.map' : 'raw') {
	const end = '0x' + (region.start + length).toString(16);
	return '@e:zoom.in=' + mode + ',zoom.from=' + hex(region.start) + ',zoom.to=' + end;
}

function readBarText(output, signed) {
	const re = signed ? /^\s*(0x[\da-f]+)\s+(-?\d+)\b/i : /^\s*(0x[\da-f]+)\s+\d+\s+([\da-f]{2,4})(?=\s|$)/i;
	return output.split('\n').flatMap(line => {
		const match = line.match(re);
		return match ? [{ addr: match[1], value: parseInt(match[2], signed ? 10 : 16) }] : [];
	});
}

async function sampleAlgorithm(code, region, signal) {
	const start = hex(region.start);
	const size = region.end - region.start;
	const length = size > chartByteLimit ? chartByteLimit : size;
	const count = Math.min(Number(length), chartSamples);
	if (code === 'b') {
		const output = await command(`p=b ${count} ${count} @ ${start} ${chartRange(region, BigInt(count))},hex.addr=true`, signal);
		return { samples: readBarText(output, false), status: 'First ' + count + ' bytes' };
	}
	if (code === '2') {
		const count = Math.min(Number(length / 2n), chartSamples);
		if (!count) return { samples: [], status: 'Select a region with at least two bytes.' };
		const bytes = count * 2;
		const output = await command(`p=2 @ ${start}!${bytes} ${chartRange(region, BigInt(bytes), 'block')}`, signal);
		return { samples: readBarText(output, true), status: 'First ' + count + ' words' };
	}
	const data = await json(`p=${code}j ${count} ${length} @ ${start} ${chartRange(region, length)}`, signal);
	const samples = list(data?.[entropyAlgorithms.get(code).key] ?? data?.entropy).filter(item => {
		const address = hex(item.addr);
		return address && BigInt(address) >= region.start && BigInt(address) < region.start + length;
	});
	const blocksize = data?.blocksize;
	return {
		samples,
		status: blocksize ? blocksize.toLocaleString() + (blocksize === 1 ? ' byte' : ' bytes') + ' per bar'
			+ (length < size ? ' · first 8 MiB' : '') : ''
	};
}

async function renderEntropy(container, signal) {
	const [maps, help] = await Promise.all([enabled('io.va') ? json('omj', signal) : [], command('p=?', signal)]);
	signal.throwIfAborted();
	const mapped = list(maps).filter(map => hex(map.from) && hex(map.to));
	const regions = mapped.map(map => ({
		start: BigInt(map.from), end: BigInt(map.to) + 1n, name: map.name || 'Map', mapped: true
	}));
	const size = BigInt(state.info.core?.size || 0);
	if (!regions.length && size > 0n && hex(size - 1n)) regions.push({ start: 0n, end: size, name: 'File' });
	const address = BigInt(state.address);
	const selectedRegion = Math.max(0, regions.findIndex(region => region.start <= address && address < region.end));
	const options = [...entropyAlgorithms].filter(([code]) => code !== 'g' || /\bp=g(?:\s|\[)/.test(help));
	const saved = localStorage.getItem('r2.panels.entropy.algorithm');
	const selectedAlgorithm = options.some(([code]) => code === saved) ? saved : 'e';
	container.innerHTML = '<div class="panel-bar"><label>Algorithm <select id="entropy-algorithm">'
		+ options.map(([code, algorithm]) => `<option value="${code}" ${code === selectedAlgorithm ? 'selected' : ''}>${algorithm.label} (p=${code})</option>`).join('')
		+ '</select></label><label id="entropy-region-label">Region <select id="entropy-region">'
		+ regions.map((region, i) => `<option value="${i}" ${i === selectedRegion ? 'selected' : ''}>${esc(region.name)} · ${hex(region.start)}–${hex(region.end - 1n)}</option>`).join('')
		+ '</select></label><span id="entropy-status" class="muted" role="status"></span></div><div class="panel-body" id="entropy-result"></div>';
	const algorithmSelect = $('entropy-algorithm');
	const regionSelect = $('entropy-region');
	const result = $('entropy-result');
	const status = $('entropy-status');
	let request;
	signal.addEventListener('abort', () => request?.abort(), { once: true });
	const load = async () => {
		signal.throwIfAborted();
		request?.abort();
		request = new AbortController();
		const current = request.signal;
		const code = algorithmSelect.value;
		const algorithm = entropyAlgorithms.get(code);
		if (!algorithm) return;
		localStorage.setItem('r2.panels.entropy.algorithm', code);
		$('entropy-region-label').hidden = code === 'g' || !regions.length;
		result.textContent = 'Sampling…';
		status.textContent = '';
		try {
			if (code === 'g') {
				const data = await json('p=gj ' + chartSamples, current);
				current.throwIfAborted();
				drawFilesystem(result, data, mapped);
				return;
			}
			const region = regions[Number(regionSelect.value)];
			if (!region) {
				result.textContent = 'No mapped region to sample.';
				return;
			}
			const data = await sampleAlgorithm(code, region, current);
			current.throwIfAborted();
			drawEntropy(result, data.samples, algorithm, code);
			status.textContent = data.status;
		} catch (error) {
			if (current.aborted) return;
			result.textContent = 'Could not load ' + algorithm.label.toLowerCase() + ' samples.';
			report(error);
		}
	};
	algorithmSelect.onchange = regionSelect.onchange = () => run(load);
	await load();
}

function chartScale(code, samples, algorithm) {
	if (code === 'e') return { min: 0, max: 8, ticks: [0, 2, 4, 6, 8], value: raw => raw * 8 / 255, format: value => value.toFixed(2) };
	if (algorithm.fraction) return {
		min: 0, max: 100, ticks: [0, 25, 50, 75, 100],
		value: raw => raw * 100 / 256, format: value => (value >= 255 * 100 / 256 ? '≥' : '') + value.toFixed(1) + '%'
	};
	if (code === '2') return { min: -32768, max: 32768, ticks: [-32768, -16384, 0, 16384, 32768], value: Number, format: String };
	const max = code === 'b' ? 255 : Math.max(4, Math.ceil(Math.max(...samples.map(sample => sample.value)) / 4) * 4);
	const ticks = code === 'b' ? [0, 64, 128, 192, 255] : [0, max / 4, max / 2, max * 3 / 4, max];
	const format = code === 'b' ? value => '0x' + value.toString(16).padStart(2, '0')
		: value => (value === 255 ? '≥' : '') + value;
	return { min: 0, max, ticks, value: Number, format };
}

function drawEntropy(container, samples, algorithm, code) {
	samples = samples.filter(sample => hex(sample.addr) && Number.isFinite(sample.value));
	if (!samples.length) {
		container.textContent = 'No ' + algorithm.label.toLowerCase() + ' samples returned by radare2.';
		return;
	}
	const left = 54;
	const floor = 218;
	const height = 200;
	const width = 905;
	const step = width / samples.length;
	const scale = chartScale(code, samples, algorithm);
	const y = value => floor - (Math.max(scale.min, Math.min(scale.max, value)) - scale.min) * height / (scale.max - scale.min);
	const grid = scale.ticks.map(tick => `<line x1="${left}" y1="${y(tick)}" x2="${left + width}" y2="${y(tick)}"/>`
		+ `<text x="0" y="${y(tick) + 4}">${tick}${algorithm.fraction ? '%' : ''}</text>`);
	const zero = y(0);
	const bars = samples.map((sample, i) => {
		const value = scale.value(sample.value);
		const endpoint = y(value);
		const address = hex(sample.addr);
		const label = address + ' · ' + scale.format(value) + (code === 'e' ? ' bits per byte' : '');
		return `<rect x="${left + i * step}" y="${Math.min(zero, endpoint)}" width="${step}" height="${Math.max(1, Math.abs(zero - endpoint))}" data-address="${address}" data-view="hex" aria-label="${label}"><title>${label}</title></rect>`;
	});
	container.innerHTML = '<p class="muted">' + algorithm.label + ' · ' + algorithm.unit + '. Select a bar to inspect its bytes.</p>'
		+ '<svg class="entropy-chart" viewBox="0 0 975 249" aria-label="' + algorithm.label + ' by address">'
		+ grid.join('') + bars.join('') + '<text x="54" y="240">' + hex(samples[0].addr) + '</text>'
		+ '<text x="959" y="240" text-anchor="end">' + hex(samples.at(-1).addr) + '</text></svg>';
	bindEntropyChart(container.querySelector('svg'));
}

function mappedFileAddress(offset, maps) {
	if (!enabled('io.va')) return offset;
	const physical = BigInt(offset);
	for (const map of maps) {
		if (map.fd !== state.info.core?.fd || map.delta == null) continue;
		const start = BigInt(map.from);
		const delta = BigInt(map.delta);
		if (physical >= delta && physical - delta <= BigInt(map.to) - start) return hex(start + physical - delta);
	}
	return '';
}

function drawFilesystem(container, data, maps) {
	const samples = list(data?.filesystem).filter(sample => hex(sample.addr));
	if (!samples.length) {
		container.textContent = data?.mount ? 'Filesystem allocation data unavailable for ' + data.mount + '.'
			: 'Select a filesystem mount with fs.cwd in the r2 session.';
		return;
	}
	const step = 960 / samples.length;
	const states = new Set();
	const bars = samples.map((sample, i) => {
		const offset = hex(sample.addr);
		const address = mappedFileAddress(offset, maps);
		const category = filesystemColors.has(sample.state) ? sample.state : 'unknown';
		states.add(category);
		const color = filesystemColors.get(category);
		const label = 'File offset ' + offset + ' · ' + category;
		return `<rect x="${i * step}" y="8" width="${step}" height="35" data-file-offset="${offset}" data-address="${address}" data-view="hex" style="fill:var(--${color},var(--accent))" aria-label="${label}"><title>${label}</title></rect>`;
	});
	container.innerHTML = '<p class="muted">Mount ' + esc(data.mount) + ' · allocation ' + esc(data.allocation_status)
		+ ' · file extents ' + esc(data.file_status) + '</p>'
		+ '<svg class="entropy-chart" viewBox="0 0 975 65" aria-label="Filesystem allocation by file offset">'
		+ bars.join('') + '<text x="0" y="58">' + hex(samples[0].addr) + '</text>'
		+ '<text x="960" y="58" text-anchor="end">' + hex(samples.at(-1).addr) + '</text></svg>'
		+ '<div class="entropy-legend">' + [...states].map(category => `<span><i style="background:var(--${filesystemColors.get(category)},var(--accent))"></i>${category}</span>`).join('') + '</div>';
	bindEntropyChart(container.querySelector('svg'));
}

function bindEntropyChart(chart) {
	const rectangles = [...chart.querySelectorAll('rect[data-address]')];
	rectangles[0]?.setAttribute('tabindex', '0');
	bindRowMenu(chart, 'rect[data-address]', row => [
		...(row.dataset.fileOffset ? [copyAction('Copy file offset', row.dataset.fileOffset)] : []),
		...addressActions(row.dataset.address)
	]);
	chart.onkeydown = event => {
		const i = rectangles.indexOf(event.target);
		if (i < 0) return;
		if (event.key === 'Enter' || event.key === ' ') {
			const address = event.target.dataset.address;
			if (address) run(() => seek(address, 'hex'));
		} else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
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

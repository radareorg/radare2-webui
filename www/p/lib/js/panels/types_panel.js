async function renderTypes(container, signal) {
	const output = await command('tk', signal);
	signal.throwIfAborted();
	const kinds = new Set(['type', 'typedef', 'struct', 'union', 'enum', 'func']);
	const records = new Map(output.trim().split('\n').flatMap(line => {
		const separator = line.indexOf('=');
		return separator > 0 ? [[line.slice(0, separator), line.slice(separator + 1)]] : [];
	}));
	const names = [...records.keys()].filter(name => kinds.has(records.get(name))).sort();
	container.innerHTML = '<div class="panel-bar"><label>Filter types <input id="type-filter" type="search"></label>'
		+ '<button id="type-prev" type="button">Previous</button><button id="type-next" type="button">Next</button><span id="type-count" class="muted"></span>'
		+ '</div><div class="panel-body"><details><summary>Add type</summary><form id="type-form">'
		+ '<textarea id="type-source" aria-label="C declaration" placeholder="typedef unsigned int counter_t;" required></textarea>'
		+ '<div><button type="submit">Add declaration</button></div></form></details><div id="type-list"></div></div>';
	let page = 0;
	const limit = 100;
	const draw = () => {
		const query = $('type-filter').value.trim().toLowerCase();
		const matches = names.filter(name => !query || (name + ' ' + records.get(name)).toLowerCase().includes(query));
		const start = page * limit;
		$('type-list').innerHTML = matches.slice(start, start + limit).map(name =>
			`<details data-type="${esc(name)}"><summary><span class="mono">${esc(name)}</span> <span class="muted">${records.get(name)}</span></summary></details>`
		).join('') || message('No matching types.');
		$('type-prev').disabled = page === 0;
		$('type-next').disabled = start + limit >= matches.length;
		$('type-count').textContent = matches.length ? `${start + 1}–${Math.min(start + limit, matches.length)} / ${matches.length}` : '0 results';
	};
	$('type-filter').oninput = () => { page = 0; draw(); };
	$('type-prev').onclick = () => { page--; draw(); };
	$('type-next').onclick = () => { page++; draw(); };
	$('type-list').addEventListener('toggle', event => {
		const detail = event.target;
		const name = detail.dataset.type;
		if (!detail.open || !name || detail.children.length > 1) return;
		const kind = records.get(name);
		const key = kind + '.' + name;
		const rows = [...records].filter(([entry]) => entry === key || entry.startsWith(key + '.'));
		detail.insertAdjacentHTML('beforeend', '<div class="detail-body">'
			+ (rows.length ? table(['Field', 'Value'], rows.map(([entry, value]) => [esc(entry), esc(value)])) : '')
			+ (/^[\w.$:]+$/.test(name) ? '<button type="button">Remove type</button>' : '') + '</div>');
		const button = detail.querySelector('button');
		if (button) button.onclick = () => run(async () => {
			if (!confirm('Remove type ' + name + '?')) return;
			await command('t- ' + name);
			if (!signal.aborted) renderView();
		});
	}, true);
	$('type-form').onsubmit = event => {
		event.preventDefault();
		const declaration = $('type-source').value.trim().replace(/\r?\n/g, ' ');
		run(async () => {
			if (!declaration || /["\\`\x00-\x1f]/.test(declaration)) throw new Error('Enter a C declaration without double quotes or backticks.');
			await command('"td ' + declaration + '"');
			if (!signal.aborted) renderView();
		});
	};
	draw();
}

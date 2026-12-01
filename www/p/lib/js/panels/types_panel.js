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
		+ '<textarea id="type-source" aria-label="C declaration" placeholder="struct Header { uint32_t magic; uint16_t flags; };" required></textarea>'
		+ '<div><button type="submit">Add declaration</button></div></form></details><div id="type-list"></div></div>';
	let page = 0;
	const limit = 100;
	async function mapType(name) {
		const address = state.address;
		await updateTypeLink(address, name);
		if (!signal.aborted) await seek(address, 'hex');
	}
	async function removeType(name) {
		if (!confirm('Remove type ' + name + '?')) return;
		await command('t- ' + name);
		clearDecompilerCache();
		if (!signal.aborted) renderView();
	}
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
			+ (kind === 'struct' && structName.test(name) ? '<button type="button" data-map>Map in Hex Dump</button> ' : '')
			+ (analysisName.test(name) ? '<button type="button" data-remove>Remove type</button>' : '') + '</div>');
		const map = detail.querySelector('[data-map]');
		if (map) map.onclick = () => run(() => mapType(name));
		const button = detail.querySelector('[data-remove]');
		if (button) button.onclick = () => run(() => removeType(name));
	}, true);
	bindRowMenu($('type-list'), '[data-type]', detail => {
		const name = detail.dataset.type;
		const kind = records.get(name);
		const items = [
			[detail.open ? 'Collapse type' : 'Expand type', () => { detail.open = !detail.open; }],
			copyAction('Copy type name', name)
		];
		if (structName.test(name) && kind === 'struct') {
			items.push(['Copy C declaration', async () => {
				const source = (await command('tsc ' + name, signal)).trim();
				if (!source) throw new Error('No C declaration available.');
				await copyText(source);
				setStatus('Copied C declaration');
			}], ['Map in Hex Dump', () => mapType(name)]);
		}
		if (analysisName.test(name)) items.push(['Remove type', () => removeType(name)]);
		return items;
	});
	$('type-form').onsubmit = event => {
		event.preventDefault();
		const declaration = $('type-source').value;
		run(async () => {
			await defineType(declaration);
			if (!signal.aborted) renderView();
		});
	};
	draw();
}

async function renderStrings(container, signal) {
	container.innerHTML = '<div class="panel-bar"><label>Search <input id="string-search" type="search" placeholder="Text or address"></label>'
		+ '<label>Minimum length <input id="string-length" type="number" min="0" placeholder="Any" size="4"></label>'
		+ '<label>Scope <select id="strings-scope"><option value="izj">Data sections</option><option value="izzj">Whole file</option></select></label>'
		+ '<button type="button" id="strings-prev">Previous</button><button type="button" id="strings-next">Next</button>'
		+ '<span id="strings-count" class="muted"></span></div><div id="strings-result"></div>';
	let entries = [];
	let page = 0;
	let loadId = 0;
	const perPage = 150;
	const display = () => {
		const query = $('string-search').value.trim().toLowerCase();
		const minimum = Number($('string-length').value);
		const matches = entries.filter(row => row.length >= minimum && (!query || row.search.includes(query)));
		const start = page * perPage;
		const rows = matches.slice(start, start + perPage).map(row => [
			addressButton(row.address, row.address || '—', 'hex'), esc(row.length), esc(row.type),
			'<span class="mono wrap">' + esc(row.string) + '</span>'
		]);
		$('strings-result').innerHTML = rows.length ? table(['Address', 'Length', 'Type', 'String'], rows) : message('No matching strings.');
		$('strings-count').textContent = matches.length ? `${start + 1}–${Math.min(start + perPage, matches.length)} / ${matches.length}` : '0 results';
		$('strings-prev').disabled = page === 0;
		$('strings-next').disabled = start + perPage >= matches.length;
	};
	const load = async () => {
		const id = ++loadId;
		$('strings-result').innerHTML = message('Reading strings…');
		$('strings-prev').disabled = $('strings-next').disabled = true;
		$('strings-count').textContent = '';
		const scope = $('strings-scope').value === 'izzj' ? 'izzj' : 'izj';
		const strings = list(await json(scope, signal));
		signal.throwIfAborted();
		if (id !== loadId) return;
		entries = strings.map(row => {
			const address = hex(row.vaddr ?? row.paddr);
			return { ...row, address, search: (String(row.string ?? '') + ' ' + address).toLowerCase() };
		});
		page = 0;
		display();
	};
	for (const id of ['string-search', 'string-length']) $(id).oninput = () => { page = 0; display(); };
	$('strings-prev').onclick = () => { page--; display(); };
	$('strings-next').onclick = () => { page++; display(); };
	$('strings-scope').onchange = () => run(load);
	bindRowMenu($('strings-result'), 'tbody tr', row => [
		copyAction('Copy string', row.cells[3].textContent),
		...addressActions(row.querySelector('[data-address]')?.dataset.address)
	]);
	await load();
}

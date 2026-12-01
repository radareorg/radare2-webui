async function renderLogs(container, signal) {
	container.innerHTML = '<form class="panel-bar" id="log-form"><label>Name <input id="log-nick" value="user" size="8"></label>'
		+ '<label>Message <input id="log-message" required></label><button type="submit">Send</button>'
		+ '<button type="button" id="log-refresh">Refresh</button></form><pre class="panel-body log-output" id="log-output" tabindex="0"></pre>';
	const output = $('log-output');
	let timer;
	let revision = 0;
	let previous = '';
	const update = async () => {
		const current = ++revision;
		clearTimeout(timer);
		const entries = list(await json('Tj', signal)).slice(-300);
		signal.throwIfAborted();
		if (current !== revision) return;
		const markup = entries.map(row => '<span class="log-line">' + esc(row.id) + '  ' + esc(row.msg) + '</span>')
			.join('\n') || 'No log entries.';
		if (markup !== previous) {
			previous = markup;
			output.innerHTML = markup;
		}
		timer = setTimeout(() => run(update), 5000);
	};
	signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
	$('log-refresh').onclick = () => run(update);
	bindRowMenu(output, '#log-output', (_, event) => {
		const line = event.target.closest('.log-line');
		const selection = window.getSelection();
		const items = [];
		if (output.contains(selection?.anchorNode) && String(selection)) items.push(copyAction('Copy selection', selection));
		if (line) items.push(copyAction('Copy log entry', line.textContent));
		if (output.querySelector('.log-line')) items.push(copyAction('Copy log output', output.textContent));
		items.push(['Refresh logs', update]);
		return items;
	});
	$('log-form').onsubmit = event => {
		event.preventDefault();
		const field = $('log-message');
		const name = $('log-nick').value.trim();
		const message = field.value.trim();
		if (!message) return;
		run(async () => {
			if (/["\\`\x00-\x1f]/.test(name + message)) throw new Error('Log messages accept plain text without double quotes or backticks.');
			await command('"T ' + (name ? '<' + name + '> ' : '') + message + '"');
			field.value = '';
			if (!signal.aborted) await update();
		});
	};
	await update();
}

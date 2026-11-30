async function renderLogs(container, signal) {
	container.innerHTML = '<form class="panel-bar" id="log-form"><label>Name <input id="log-nick" value="user" size="8"></label>'
		+ '<label>Message <input id="log-message" required></label><button type="submit">Send</button>'
		+ '<button type="button" id="log-refresh">Refresh</button></form><pre class="panel-body log-output" id="log-output"></pre>';
	const output = $('log-output');
	let timer;
	let revision = 0;
	const update = async () => {
		const current = ++revision;
		clearTimeout(timer);
		const entries = list(await json('Tj', signal)).slice(-300);
		signal.throwIfAborted();
		if (current !== revision) return;
		output.textContent = entries.map(row => row.id + '  ' + row.msg).join('\n') || 'No log entries.';
		timer = setTimeout(() => run(update), 5000);
	};
	signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
	$('log-refresh').onclick = () => run(update);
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

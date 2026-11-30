'use strict';

const $ = id => document.getElementById(id);
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => entities[c]);
const stripAnsi = text => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const list = value => Array.isArray(value) ? value : [];
const endpoint = new URL('../cmd', location.href);
const jsonSource = JSON.parse('0', (_, value, context) => context?.source ?? value) === '0';
let commandQueue = Promise.resolve();

function command(text, signal) {
	const pending = commandQueue.then(async () => {
		signal?.throwIfAborted();
		const response = await fetch(endpoint, { method: 'POST', body: text, cache: 'no-store', signal });
		if (!response.ok) throw new Error('radare2 returned HTTP ' + response.status);
		return stripAnsi(await response.text());
	});
	commandQueue = pending.catch(() => {});
	return pending;
}

function parseR2JSON(text) {
	if (!/\d{16}/.test(text)) return JSON.parse(text);
	// Keep large integer addresses exact. Older browsers get the same token
	// handling before parsing, while leaving quoted strings untouched.
	if (jsonSource) {
		return JSON.parse(text, (_, value, context) =>
			typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)
				&& /^-?\d+$/.test(context.source) ? context.source : value);
	}
	return JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, token =>
		/^-?\d{16,}$/.test(token) && !Number.isSafeInteger(Number(token)) ? '"' + token + '"' : token));
}

async function json(text, signal) {
	const output = (await command(text, signal)).trim();
	return output ? parseR2JSON(output) : null;
}

function hex(value) {
	if (value == null || value === '' || (typeof value === 'number' && !Number.isSafeInteger(value))) return '';
	try {
		const address = BigInt(value);
		return address >= 0n && address < 0xffffffffffffffffn ? '0x' + address.toString(16) : '';
	} catch {
		return '';
	}
}

function compareAddress(a, b) {
	return a < b ? -1 : a > b ? 1 : 0;
}

function encodeText(text) {
	const bytes = new TextEncoder().encode(text);
	let raw = '';
	for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
	return btoa(raw);
}

function decodeText(base64) {
	try {
		return new TextDecoder().decode(Uint8Array.from(atob(base64), c => c.charCodeAt(0)));
	} catch {
		return String(base64 ?? '');
	}
}

function addressButton(address, label = address, view = 'disasm', title = address) {
	if (!address) return esc(label);
	return `<button type="button" class="address-link" data-address="${address}" data-view="${view}" title="${esc(title)}">${esc(label)}</button>`;
}

function message(text) {
	return `<p class="status-line">${esc(text)}</p>`;
}

function table(headers, rows) {
	return '<table class="table"><thead><tr>' + headers.map(label => '<th scope="col">' + label + '</th>').join('')
		+ '</tr></thead><tbody>' + rows.map(row => '<tr>' + row.map(cell => '<td>' + cell + '</td>').join('') + '</tr>').join('')
		+ '</tbody></table>';
}

function r2Path(path) {
	if (/^(?:[a-z]:\\|\\\\)/i.test(path)) path = path.replace(/\\/g, '/');
	if (!path || /[\x00-\x1f"'\\;|`<>@~#$]/.test(path)) throw new Error('This path contains unsupported characters.');
	return path;
}

function setStatus(text, error = false) {
	$('status').textContent = text;
	$('status').classList.toggle('error', error);
}

function report(error) {
	if (error.name !== 'AbortError') setStatus(error.message, true);
}

function run(task) {
	Promise.resolve().then(task).catch(report);
}

function showMenu(event, entries) {
	event.preventDefault();
	const menu = $('context-menu');
	menu.replaceChildren();
	for (const [label, action] of entries) {
		const button = document.createElement('button');
		button.type = 'button';
		button.textContent = label;
		button.onclick = () => {
			menu.hidden = true;
			run(action);
		};
		menu.append(button);
	}
	menu.hidden = false;
	menu.style.left = Math.max(4, Math.min(event.clientX, innerWidth - menu.offsetWidth - 4)) + 'px';
	menu.style.top = Math.max(4, Math.min(event.clientY, innerHeight - menu.offsetHeight - 4)) + 'px';
	menu.firstElementChild?.focus();
}

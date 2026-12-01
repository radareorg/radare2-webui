'use strict';

const $ = id => document.getElementById(id);
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => entities[c]);
const stripAnsi = text => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
const list = value => Array.isArray(value) ? value : [];
const endpoint = new URL('../cmd', location.href);
const jsonSource = JSON.parse('0', (_, value, context) => context?.source ?? value) === '0';
let commandQueue = Promise.resolve();

function command(text, signal, { keepColors = false } = {}) {
	const pending = commandQueue.then(async () => {
		signal?.throwIfAborted();
		const response = await fetch(endpoint, { method: 'POST', body: text, cache: 'no-store', signal });
		if (!response.ok) throw new Error('radare2 returned HTTP ' + response.status);
		const output = await response.text();
		return keepColors ? output : stripAnsi(output);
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

let menuOrigin;

function closeMenu(restoreFocus = false) {
	const menu = $('context-menu');
	if (menu.hidden) return;
	menu.hidden = true;
	if (menuOrigin?.isConnected && restoreFocus) menuOrigin.focus({ preventScroll: true });
	menuOrigin = null;
}

function showMenu(event, entries) {
	event.preventDefault();
	closeMenu();
	const menu = $('context-menu');
	menuOrigin = event.target?.closest('button, [tabindex]') || document.activeElement;
	menu.replaceChildren();
	for (const [label, action] of entries) {
		const button = document.createElement('button');
		button.type = 'button';
		button.setAttribute('role', 'menuitem');
		button.tabIndex = -1;
		button.textContent = label;
		button.onclick = () => {
			closeMenu(true);
			run(action);
		};
		menu.append(button);
	}
	menu.onkeydown = event => {
		const items = [...menu.children];
		const index = items.indexOf(document.activeElement);
		const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: items.length - 1 }[event.key];
		if (next != null) {
			event.preventDefault();
			items[(next + items.length) % items.length]?.focus();
		} else if (event.key === 'Escape' || event.key === 'Tab') {
			if (event.key === 'Escape') event.preventDefault();
			closeMenu(true);
		}
		event.stopPropagation();
	};
	menu.hidden = false;
	menu.style.left = Math.max(4, Math.min(event.clientX, innerWidth - menu.offsetWidth - 4)) + 'px';
	menu.style.top = Math.max(4, Math.min(event.clientY, innerHeight - menu.offsetHeight - 4)) + 'px';
	menu.firstElementChild?.focus();
}

function menuEvent(button) {
	const rect = button.getBoundingClientRect();
	return { preventDefault() {}, clientX: rect.left, clientY: rect.bottom, target: button };
}

function bindRowMenu(container, selector, actions, signal) {
	function open(event, keyboard = false) {
		const row = event.target.closest(selector);
		if (!row || !container.contains(row)) return;
		const context = keyboard ? menuEvent(event.target) : event;
		const items = actions(row, context);
		if (!items.length) return;
		event.preventDefault();
		event.stopPropagation();
		showMenu(context, items);
	}
	container.addEventListener('contextmenu', event => {
		if (!event.shiftKey) open(event);
	}, { signal });
	container.addEventListener('keydown', event => {
		if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event, true);
	}, { signal });
}

function copyAction(label, value) {
	const text = String(value);
	return [label, async () => {
		await copyText(text);
		setStatus(label.replace(/^Copy /, 'Copied '));
	}];
}

function addressActions(address) {
	return address ? [
		copyAction('Copy address', address),
		['Show in disassembler', () => seek(address, 'disasm')],
		['Show in Hex Dump', () => seek(address, 'hex')]
	] : [];
}

async function copyText(text) {
	if (navigator.clipboard) return navigator.clipboard.writeText(text);
	const field = document.createElement('textarea');
	field.value = text;
	field.readOnly = true;
	field.style.position = 'fixed';
	field.style.opacity = '0';
	document.body.append(field);
	field.select();
	const copied = document.execCommand('copy');
	field.remove();
	if (!copied) throw new Error('Clipboard unavailable.');
}

function chooseOption(title, label, options, submitLabel) {
	const dialog = document.createElement('dialog');
	dialog.innerHTML = '<form method="dialog"><h3></h3><label><span></span><select required></select></label>'
		+ '<div class="dialog-actions"><button value="cancel" formnovalidate>Cancel</button><button value="confirm"></button></div></form>';
	dialog.querySelector('h3').textContent = title;
	dialog.querySelector('label span').textContent = label;
	dialog.querySelector('[value=confirm]').textContent = submitLabel;
	const select = dialog.querySelector('select');
	for (const [value, text] of options) select.add(new Option(text, value));
	document.body.append(dialog);
	return new Promise(resolve => {
		dialog.addEventListener('close', () => {
			resolve(dialog.returnValue === 'confirm' ? select.value : undefined);
			dialog.remove();
		}, { once: true });
		dialog.showModal();
	});
}

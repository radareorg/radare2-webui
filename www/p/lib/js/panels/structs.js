const structName = /^[A-Za-z_]\w*$/;

async function structDefinitions(signal) {
	const entries = list(await json('tsj', signal));
	return new Map(entries.filter(item => structName.test(item.name)).map(item => [item.name, item]));
}

async function typeLinks(signal) {
	const data = await json('tlj', signal);
	return list(data?.types ?? data).flatMap(entry => Object.entries(entry).flatMap(([offset, name]) => {
		const address = hex(offset);
		return address && typeof name === 'string' ? [{ address, name }] : [];
	}));
}

async function updateTypeLink(address, name) {
	if (name && !structName.test(name)) throw new Error('Choose a named struct.');
	await command(name ? 'tl ' + name + ' = ' + address : 'tl- ' + address);
	const link = (await typeLinks()).find(item => item.address === address);
	if (name ? link?.name !== name : link) throw new Error('radare2 did not update the type link.');
	clearDecompilerCache();
}

async function defineType(source) {
	const declaration = source.trim().replace(/\/\/[^\r\n]*/g, '').replace(/\r?\n/g, ' ');
	if (!declaration || /["\\`\x00-\x1f]/.test(declaration)) throw new Error('Enter a C declaration without double quotes or backticks.');
	const [cons, quiet] = (await command('e log.cons;e log.quiet')).trim().split('\n');
	const result = await command('e log.cons=true;e log.quiet=false;"td ' + declaration
		+ '";e log.cons=' + (cons === 'true') + ';e log.quiet=' + (quiet === 'true'));
	const error = result.split('\n').find(line => line.startsWith('ERROR:'));
	if (error) throw new Error(error.replace(/^ERROR:\s*(?:\[[^\]]+\]\s*)?/, ''));
	clearDecompilerCache();
}

function defineTypeDialog() {
	const dialog = document.createElement('dialog');
	dialog.innerHTML = '<form method="dialog"><h3>Define C type</h3><label>Declaration'
		+ '<textarea aria-label="C declaration" rows="7" placeholder="struct Header { uint32_t magic; uint16_t flags; };" required></textarea></label>'
		+ '<div class="dialog-actions"><button value="cancel" formnovalidate>Cancel</button><button value="define">Define</button></div></form>';
	const field = dialog.querySelector('textarea');
	document.body.append(dialog);
	return new Promise(resolve => {
		dialog.addEventListener('close', () => {
			resolve(dialog.returnValue === 'define' ? field.value : undefined);
			dialog.remove();
		}, { once: true });
		dialog.showModal();
	});
}

const fieldHues = [213, 160, 37, 279, 344, 195, 106, 19];

function structLayout(definition, definitions, address) {
	const start = BigInt(address);
	let budget = 1200;
	const root = { name: definition.name, type: 'struct ' + definition.name, start, end: start, children: [] };
	function fields(parent, members, path, ancestors) {
		for (const [i, field] of list(members).entries()) {
			if (--budget < 0) break;
			if (!Number.isSafeInteger(field.offset) || field.offset < 0 || !Number.isSafeInteger(field.size) || field.size <= 0) continue;
			const start = parent.start + BigInt(field.offset);
			const end = start + BigInt(field.size);
			if (!hex(start) || !hex(end - 1n)) continue;
			const type = String(field.type ?? '');
			const child = { name: field.name, type, start, end, size: field.size, count: field.array_size,
				path: [...path, field.name].join('.'), hue: parent.hue ?? fieldHues[i % fieldHues.length], children: [] };
			const nested = type.match(/^(?:struct\s+)?([A-Za-z_]\w*)$/)?.[1];
			if (nested && !ancestors.has(nested) && ancestors.size < 12 && !(field.array_size > 1)) {
				fields(child, definitions.get(nested)?.fields, [...path, field.name], new Set([...ancestors, nested]));
			}
			if (child.end > parent.end) parent.end = child.end;
			parent.children.push(child);
		}
	}
	fields(root, definition.fields, [], new Set([definition.name]));
	return root;
}

function overlayFields(layout) {
	return layout.children.flatMap(field => [field, ...overlayFields(field)]);
}

function formatField(field, bytes, bigEndian) {
	const prefix = field.start + 12n;
	const data = bytes(field.start, field.count > 1 && field.end > prefix ? prefix : field.end);
	if (!data || !data.length) return '—';
	if (field.count > 1) return '[' + data.map(value => value.toString(16).padStart(2, '0')).join(' ')
		+ (field.end > prefix ? ' …' : '') + ']';
	const view = new DataView(Uint8Array.from(data).buffer);
	if (field.type === 'float' && data.length === 4) return String(view.getFloat32(0, !bigEndian));
	if (field.type === 'double' && data.length === 8) return String(view.getFloat64(0, !bigEndian));
	if (![1, 2, 4, 8].includes(data.length)) return data.map(value => value.toString(16).padStart(2, '0')).join(' ');
	const order = bigEndian ? data : [...data].reverse();
	const value = order.reduce((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
	const signed = /^(?:int(?:8|16|32|64)_t|signed\b|(?:short|int|long)(?:\s|$))/.test(field.type);
	const bits = data.length * 8;
	const decimal = signed ? BigInt.asIntN(bits, value) : value;
	return decimal + ' (0x' + value.toString(16).padStart(data.length * 2, '0') + ')';
}

const analysisName = /^[\w.$:]+$/;
const opAddress = op => hex(op?.addr ?? op?.offset);

async function functionAt(address, signal) {
	return list(await json('afij @ ' + address, signal))[0];
}

async function functionVariables(address, signal) {
	const groups = await json('afvj @ ' + address, signal);
	return Array.isArray(groups) ? groups : Object.values(groups || {}).flatMap(list);
}

async function checkedEdit(request, verify, error) {
	await command(request);
	if (!(await verify())) throw new Error(error);
	refreshAfterEdit();
}

async function commentAt(address) {
	return (await command('CC. @ ' + address)).replace(/\r?\n$/, '');
}

function saveComment(address, text) {
	const request = text ? 'CCa ' + address + ' base64:' + encodeText(text) : 'CC- @ ' + address;
	return checkedEdit(request, async () => await commentAt(address) === text, 'radare2 did not save the comment.');
}

async function editComment(address, op) {
	const previous = op?.comment ? decodeText(op.comment) : await commentAt(address);
	const text = prompt('Comment at ' + address, previous);
	if (text != null && text !== previous) await saveComment(address, text);
}

async function renameFunction(fn) {
	const address = opAddress(fn);
	if (!address) throw new Error('Analyze or define the function before renaming it.');
	const name = prompt('Function name', fn.name);
	if (name == null || name === fn.name) return;
	if (!analysisName.test(name)) throw new Error('Enter a valid function name.');
	await checkedEdit('afn ' + name + ' @ ' + address, async () =>
		(await functionAt(address))?.name === name, 'radare2 did not rename the function.');
	setStatus('Renamed function to ' + name);
}

async function renameFlag(old, address) {
	if (!analysisName.test(old)) return;
	const name = prompt('Flag name', old);
	if (name == null || name === old) return;
	if (!analysisName.test(name)) throw new Error('Enter a valid flag name.');
	await checkedEdit('fr ' + old + ' ' + name, async () => {
		const flags = list(await json('fj'));
		return flags.some(flag => flag.name === name && opAddress(flag) === address);
	}, 'radare2 did not rename the flag.');
	setStatus('Renamed flag to ' + name);
}

async function renameVariable(address, old) {
	if (!analysisName.test(old)) throw new Error('This variable name is unavailable for editing.');
	const name = prompt('Rename ' + old, old);
	if (name == null || name === old) return false;
	if (!analysisName.test(name)) throw new Error('Enter a valid variable name.');
	await command('afvn ' + name + ' ' + old + ' @ ' + address);
	const variables = await functionVariables(address);
	if (variables.some(variable => variable.name === old) || !variables.some(variable => variable.name === name)) {
		throw new Error('radare2 did not rename the variable.');
	}
	clearDecompilerCache();
	return true;
}

let analyzing = false;
async function analyzeSession() {
	if (analyzing) return;
	analyzing = true;
	setStatus('Analyzing…');
	try {
		await command('aa');
		await refreshSession();
		setStatus('Analysis complete');
	} finally {
		analyzing = false;
	}
}

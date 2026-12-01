const projectNotesFlag = 'r2webui.panels.notes';

function notesKey() {
	return 'r2.panels.notes:' + (state.project || state.legacyProject || state.file || 'session');
}

async function projectNotes() {
	const stored = (await command('fs+ r2webui;fC ' + projectNotesFlag + ';fs-')).trim();
	try { return JSON.parse(stored); } catch { return null; }
}

async function loadNotes() {
	let stored;
	if (!state.project && !state.legacyProject) {
		const legacy = (await command('P.')).trim();
		if (/^[\w.-]+$/.test(legacy)) state.legacyProject = legacy;
		else {
			stored = await projectNotes();
			if (typeof stored?.path === 'string') state.project = stored.path;
		}
	}
	const key = notesKey();
	let notes = localStorage.getItem(key) ?? stored?.notes;
	const name = state.legacyProject;
	if (notes == null && name) {
		const encoded = (await command('Pnj')).trim();
		if (key !== notesKey()) return;
		notes = encoded ? decodeText(encoded) : '';
	}
	$('pnotes').value = notes ?? '';
	$('pnotes').dataset.notesKey = key;
	$('notes-status').textContent = name ? 'Notes for ' + name : 'Notes are included when you save a binary project.';
}

async function saveNotes() {
	const notes = $('pnotes').value;
	localStorage.setItem(notesKey(), notes);
	if (state.legacyProject) await command('Pnj ' + encodeText(notes || '\n'));
	$('notes-status').textContent = state.legacyProject ? 'Project notes saved.' : 'Draft saved in this browser.';
}

async function changeProject(action, path) {
	const marker = 'r2_panels_project_ok';
	const result = (await command('prj ' + action + ' "' + path + '" && ?e ' + marker)).trim();
	if (result.split('\n').at(-1) !== marker) throw new Error('radare2 could not ' + action + ' this project.');
}

async function loadProject(project, action, button) {
	if (action === 'open' && !confirm('Open ' + project.name + ' and replace the current session?')) return;
	button.disabled = true;
	try {
		if (project.legacy) {
			await command('P ' + project.name);
			const current = (await command('P.')).trim();
			if (current !== project.name) throw new Error('radare2 could not open ' + project.name);
			state.project = '';
			state.legacyProject = project.name;
		} else {
			const path = r2Path(project.path);
			await changeProject(action, path);
			if (action === 'open') {
				state.project = path;
				state.legacyProject = '';
				const stored = await projectNotes();
				const files = list(await json('oj'));
				const raised = files.find(file => file.raised);
				const primary = files.find(file => file.uri === stored?.file)
					|| (raised?.uri?.startsWith('null://') ? files.find(file => file.uri && !file.uri.includes('://')) : null);
				if (primary && !primary.raised && Number.isInteger(primary.fd)) await command('o=' + primary.fd);
				if (typeof stored?.notes === 'string' && localStorage.getItem(notesKey()) == null) {
					localStorage.setItem(notesKey(), stored.notes);
				}
			}
		}
		await refreshSession({ reset: action === 'open' });
		if ($('notes').open) await loadNotes();
		setStatus((action === 'open' ? 'Opened ' : 'Merged ') + project.name);
	} finally {
		button.disabled = false;
	}
}

async function renderProjects(container, signal) {
	const directory = (await command('e dir.projects', signal)).trim();
	const [files, legacy] = await Promise.all([
		directory ? json('ls -j ' + r2Path(directory), signal) : [],
		json('Pj', signal)
	]);
	signal.throwIfAborted();
	const projects = list(files).filter(file => !file.isdir && /\.(?:r2prj|rprj|prj)$/i.test(file.name))
		.map(file => ({ name: file.name, path: directory.replace(/[\\/]$/, '') + '/' + file.name }));
	const legacyProjects = list(legacy).filter(name => typeof name === 'string' && /^[\w.-]+$/.test(name))
		.map(name => ({ name, legacy: true }));
	const entries = [...projects, ...legacyProjects].sort((a, b) => a.name.localeCompare(b.name));
	const pathname = name => directory.replace(/[\\/]$/, '') + '/' + name;
	const manualOpen = files == null && directory
		? '<p class="muted">Directory listing is unavailable. You can open a project by filename.</p>'
			+ '<form id="project-open" class="panel-bar"><label>Filename <input id="project-filename" placeholder="project.r2prj" required></label>'
			+ '<button type="submit">Open by name</button></form>' : '';
	const suggested = state.project.split(/[\\/]/).at(-1)?.replace(/\.(?:r2prj|rprj|prj)$/i, '')
		|| state.file.split(/[\\/]/).at(-1)?.replace(/[^\w.-]/g, '_') || 'session';
	container.innerHTML = '<div class="panel-body"><h3>Save current session</h3><form id="project-save" class="panel-bar">'
		+ `<label>Name <input id="project-name" value="${esc(suggested)}" required></label><button type="submit" ${directory ? '' : 'disabled'}>Save project</button></form>`
		+ '<p class="muted wrap">' + esc(directory || 'Set dir.projects to a writable directory to save projects.') + '</p>'
		+ '<h3>Projects</h3>' + manualOpen + '<div id="projects-list" class="projects-list">'
		+ (entries.map((entry, i) => `<div class="project-card" data-project="${i}"><strong>${esc(entry.name)}${entry.legacy ? ' · Legacy' : ''}</strong>`
			+ '<button type="button" data-action="open">Open</button> '
			+ (entry.legacy ? '' : '<button type="button" data-action="load">Merge</button> <button type="button" data-action="info">Info</button>')
			+ '<pre class="wrap" hidden></pre></div>').join('') || (manualOpen ? '' : '<p class="muted">No projects in this directory.</p>'))
		+ '</div></div>';
	if ($('project-open')) {
		$('project-open').onsubmit = event => {
			event.preventDefault();
			const input = $('project-filename').value.trim();
			run(() => {
				if (!/^[\w-][\w.-]*$/.test(input)) throw new Error('Enter a filename from the project directory.');
				const name = /\.(?:r2prj|rprj|prj)$/i.test(input) ? input : input + '.r2prj';
				return loadProject({ name, path: pathname(name) }, 'open', event.submitter || $('project-open').querySelector('button'));
			});
		};
	}
	$('project-save').onsubmit = event => {
		event.preventDefault();
		const name = $('project-name').value.trim().replace(/\.r2prj$/i, '');
		const submit = event.submitter;
		run(async () => {
			if (!directory || !/^[\w-][\w.-]*$/.test(name)) throw new Error('Use letters, digits, underscores, dots or hyphens in project names.');
			const path = r2Path(pathname(name + '.r2prj'));
			const exists = projects.some(project => project.path === path)
				|| (files == null && (await command('prj info "' + path + '"')).includes('Project {'));
			if (exists && !confirm('Overwrite ' + name + '.r2prj?')) return;
			const field = $('pnotes');
			const notes = field.dataset.notesKey === notesKey() ? field.value : localStorage.getItem(notesKey()) || '';
			if (submit) submit.disabled = true;
			try {
				await command('fs+ r2webui;f ' + projectNotesFlag + ' 0 @ 0;fC ' + projectNotesFlag
					+ ' base64:' + encodeText(JSON.stringify({ notes, path, file: state.file })) + ';fs-');
				await changeProject('save', path);
				const info = await command('prj info "' + path + '"');
				if (!info.includes('Project {')) throw new Error('radare2 could not verify the saved project.');
				state.project = path;
				state.legacyProject = '';
				localStorage.setItem(notesKey(), notes);
				if ($('notes').open) await loadNotes();
				if (!signal.aborted) renderView();
				setStatus('Saved ' + name + '.r2prj');
			} finally {
				if (submit) submit.disabled = false;
			}
		});
	};
	const cards = $('projects-list');
	function actionFor(card, action) {
		const project = entries[Number(card.dataset.project)];
		return async () => {
			const button = card.querySelector('[data-action=' + action + ']');
			if (button.disabled) return;
			if (action === 'info') {
				const pre = card.querySelector('pre');
				if (pre.hidden) pre.textContent = (await command('prj info "' + r2Path(project.path) + '"', signal)).trim() || 'Project information unavailable.';
				pre.hidden = !pre.hidden;
				return;
			}
			await loadProject(project, action, button);
		};
	}
	cards.onclick = event => {
		const button = event.target.closest('[data-action]');
		if (button) run(actionFor(button.closest('[data-project]'), button.dataset.action));
	};
	bindRowMenu(cards, '[data-project]', card => {
		const project = entries[Number(card.dataset.project)];
		return [
			['Open project', actionFor(card, 'open')],
			...(!project.legacy ? [
				['Merge project', actionFor(card, 'load')],
				['Project information', actionFor(card, 'info')],
				copyAction('Copy project path', project.path)
			] : []),
			copyAction('Copy project name', project.name)
		];
	});
}

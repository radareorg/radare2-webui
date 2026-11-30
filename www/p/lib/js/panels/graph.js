function drawGraph(container, data) {
	const layout = new dagre.graphlib.Graph({ multigraph: true });
	layout.setGraph({ rankdir: 'TB', ranksep: 42, nodesep: 22, marginx: 18, marginy: 18 });
	layout.setDefaultEdgeLabel(() => ({}));
	const blocks = data.blocks.filter(block => hex(block.addr ?? block.offset));
	container.innerHTML = '<div class="graph-wrap"><svg class="graph-edges" aria-hidden="true"></svg>'
		+ blocks.map(block => {
			const address = hex(block.addr ?? block.offset);
			return `<section class="graph-block" data-block="${address}"><strong>${address}</strong>`
				+ list(block.ops).map(instruction).join('') + '</section>';
		}).join('') + '</div>';
	const graph = container.firstElementChild;
	const nodes = [...graph.querySelectorAll('.graph-block')];
	for (const node of nodes) {
		const { width, height } = node.getBoundingClientRect();
		layout.setNode(node.dataset.block, { width, height });
	}
	for (const block of blocks) {
		const id = hex(block.addr ?? block.offset);
		const targets = [[block.jump, block.fail == null ? 'flow' : 'jmp'], [block.fail, 'ret']];
		for (const entry of list(block.switchop?.cases)) targets.push([entry.jump, 'flow']);
		const seen = new Set();
		for (const [destination, color] of targets) {
			const target = hex(destination);
			if (layout.hasNode(target) && !seen.has(target)) {
				layout.setEdge(id, target, { color }, color);
				seen.add(target);
			}
		}
	}
	dagre.layout(layout);
	const { width, height } = layout.graph();
	graph.style.width = width + 'px';
	graph.style.height = height + 'px';
	const svg = graph.firstElementChild;
	svg.setAttribute('width', width);
	svg.setAttribute('height', height);
	svg.innerHTML = '<defs><marker id="branch-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8Z" fill="context-stroke"/></marker></defs>'
		+ layout.edges().map(id => {
			const { color, points } = layout.edge(id);
			const path = 'M ' + points.map(p => p.x + ',' + p.y).join(' L ');
			return `<path d="${path}" fill="none" stroke="var(--syntax-${color},var(--accent))" marker-end="url(#branch-arrow)"/>`;
		}).join('');
	for (const node of nodes) {
		const position = layout.node(node.dataset.block);
		node.style.left = position.x - position.width / 2 + 'px';
		node.style.top = position.y - position.height / 2 + 'px';
	}
	container.insertAdjacentHTML('beforeend', `<svg id="graph-overview" class="graph-overview" viewBox="0 0 ${width} ${height}" role="button" tabindex="0" aria-label="Graph overview; click to pan" ${state.minimap ? '' : 'hidden'}>`
		+ layout.nodes().map(id => {
			const p = layout.node(id);
			return `<rect x="${p.x - p.width / 2}" y="${p.y - p.height / 2}" width="${p.width}" height="${p.height}"/>`;
		}).join('') + '</svg>');
	const minimap = $('graph-overview');
	minimap.onclick = event => {
		const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(minimap.getScreenCTM().inverse());
		center.scrollTo(point.x - center.clientWidth / 2, point.y - center.clientHeight / 2);
	};
	minimap.onkeydown = event => {
		if (event.key === 'Enter' || event.key === ' ') {
			event.stopPropagation();
			event.preventDefault();
			highlightAddress(true);
		}
	};
}

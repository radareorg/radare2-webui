function scrollingPages(scroller, content, signal, read, draw, changed = () => {}) {
	const pages = [];
	const atEnd = new Set();
	let pending;
	let lastTop = scroller.scrollTop;
	let frame;
	let initialized = false;

	function insert(data, direction) {
		const anchor = direction < 0 ? pages[0] : pages.at(-1);
		const top = anchor?.node.getBoundingClientRect().top;
		const node = draw(data);
		if (direction < 0) {
			content.prepend(node);
			pages.unshift({ data, node });
			if (pages.length > 6) {
				pages.pop().node.remove();
				atEnd.delete(1);
			}
		} else {
			content.append(node);
			pages.push({ data, node });
			if (pages.length > 6) {
				pages.shift().node.remove();
				atEnd.delete(-1);
			}
		}
		changed(pages.map(page => page.data));
		if (anchor) scroller.scrollTop += anchor.node.getBoundingClientRect().top - top;
		lastTop = scroller.scrollTop;
	}

	async function extend(direction) {
		if (atEnd.has(direction) || signal.aborted) return false;
		if (pending) return pending.direction === direction ? pending.result : false;
		const adjacent = direction < 0 ? pages[0]?.data : pages.at(-1)?.data;
		const result = Promise.resolve().then(async () => {
			const data = await read(direction, adjacent);
			signal.throwIfAborted();
			if (!data) atEnd.add(direction);
			else insert(data, direction);
			return Boolean(data);
		}).finally(() => { pending = null; });
		pending = { direction, result };
		return result;
	}

	function check(direction) {
		if (!initialized || pending || signal.aborted) return;
		const threshold = Math.min(280, scroller.clientHeight / 3);
		const top = scroller.scrollTop;
		const bottom = scroller.scrollHeight - scroller.clientHeight - top;
		if ((direction < 0 && top <= threshold) || (direction > 0 && bottom <= threshold)) run(() => extend(direction));
	}

	scroller.addEventListener('scroll', () => {
		const top = scroller.scrollTop;
		if (top === lastTop) return;
		const direction = Math.sign(top - lastTop);
		lastTop = top;
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(() => check(direction));
	}, { passive: true, signal });
	scroller.addEventListener('wheel', event => check(Math.sign(event.deltaY)), { passive: true, signal });
	signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true });
	return {
		insert, extend,
		start() {
			lastTop = scroller.scrollTop;
			initialized = true;
			// A short first page has no scrollbar, so fill the viewport once.
			run(async () => {
				for (let i = 0; i < 6 && !signal.aborted && scroller.scrollHeight <= scroller.clientHeight + 1; i++) {
					if (!(await extend(1)) && !(await extend(-1))) break;
				}
			});
		}
	};
}

async function memoryRanges(signal) {
	const maps = enabled('io.va') ? list(await json('omj', signal)) : [];
	const ranges = maps.filter(map => hex(map.from) && hex(map.to)).map(map => ({
		start: BigInt(map.from), end: BigInt(map.to) + 1n, fd: map.fd, perm: map.perm
	})).filter(range => range.start < range.end);
	const size = BigInt(state.info.core?.size ?? 0);
	if (!ranges.length && size > 0n && hex(size - 1n)) ranges.push({ start: 0n, end: size, fd: state.info.core?.fd });
	return ranges;
}

function containingRange(ranges, address) {
	return ranges.find(range => range.start <= address && address < range.end);
}

function adjacentRange(ranges, address, direction) {
	let next;
	for (const range of ranges) {
		if (direction > 0 && range.start >= address && (!next || range.start < next.start)) next = range;
		if (direction < 0 && range.end <= address && (!next || range.end > next.end)) next = range;
	}
	return next;
}

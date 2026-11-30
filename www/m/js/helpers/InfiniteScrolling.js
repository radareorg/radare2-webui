export class InfiniteScrolling {
	constructor(domTarget, limit) {
		this.domTarget = domTarget;
		this.limit = limit;
		this.resume();
		domTarget.addEventListener('scroll', () => this.onScroll());
	}

	setTopEvent(callback) {
		this.ontop = callback;
	}

	setBottomEvent(callback) {
		this.onbottom = callback;
	}

	position() {
		const {scrollHeight, clientHeight, scrollTop} = this.domTarget;
		const range = scrollHeight - clientHeight;
		return range > 0 ? Math.max(0, Math.min(1, scrollTop / range)) : 0;
	}

	pause() {
		this.paused = true;
	}

	resume(isTopMax = this.isTopMax) {
		this.isTopMax = isTopMax;
		this.prevScroll = this.position();
		this.paused = false;
	}

	onScroll() {
		if (this.paused) {
			return;
		}
		const position = this.position();
		const previous = this.prevScroll;
		this.prevScroll = position;

		let load;
		if (!this.isTopMax && position < this.limit && position < previous) {
			load = this.ontop;
		} else if (position > 1 - this.limit && position > previous) {
			load = this.onbottom;
		}
		if (load) {
			this.pause();
			load(isTopMax => this.resume(isTopMax));
		}
	}
}

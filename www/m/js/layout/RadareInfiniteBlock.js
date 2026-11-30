import {NavigatorDirection} from '../core/NavigatorDirection';
import {InfiniteScrolling} from '../helpers/InfiniteScrolling';

/**  How many screen we want to retrieve in one round-trip with r2 */
export const defaultHeightProvisioning = 3;

export class RadareInfiniteBlock {

	constructor(heightProvisioning = defaultHeightProvisioning) {
		this.heightProvisioning = heightProvisioning;
	}

	/**
	 * Load the *new* initial offset from the "s" value
	 */
	refreshInitialOffset() {
		r2.cmd('s', (offset) => {
			this.initialOffset = parseInt(offset, 16);
		});
	}

	/**
	 * Gather data and set event to configure infinite scrolling
	 */
	defineInfiniteParams() {
		const body = this.container.getBody();
		const height = body.clientHeight || 800;
		this.howManyLines = Math.floor(height / this.lineHeight * this.heightProvisioning);

		this.infiniteScrolling = new InfiniteScrolling(body, 0.20);
		this.infiniteScrolling.setTopEvent(done => this.infiniteDrawingContent(NavigatorDirection.BEFORE, done));
		this.infiniteScrolling.setBottomEvent(done => this.infiniteDrawingContent(NavigatorDirection.AFTER, done));
	}

}

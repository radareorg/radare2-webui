describe('InfiniteScrolling', function () {
	let pane;
	let scrolling;
	let loadBefore;
	let loadAfter;
	let finish;

	function scrollTo(top) {
		pane.scrollTop = top;
		pane.dispatchEvent(new window.Event('scroll'));
	}

	beforeEach(function () {
		pane = document.createElement('div');
		Object.defineProperties(pane, {
			scrollHeight: {value: 400},
			clientHeight: {value: 100}
		});
		scrolling = new InfiniteScrolling(pane, 0.2);
		loadBefore = sinon.spy(done => { finish = done; });
		loadAfter = sinon.spy(done => { finish = done; });
		scrolling.setTopEvent(loadBefore);
		scrolling.setBottomEvent(loadAfter);
	});

	it('waits for the page and uses its restored scroll position for the next gesture', function () {
		scrollTo(250);
		scrollTo(300);
		sAssert.calledOnce(loadAfter);

		pane.scrollTop = 270;
		finish(false);
		scrollTo(270);
		sAssert.calledOnce(loadAfter);
		scrollTo(280);
		sAssert.calledTwice(loadAfter);
	});

	it('stops loading before address zero and resumes when the window moves away', function () {
		scrollTo(150);
		scrollTo(40);
		sAssert.calledOnce(loadBefore);

		finish(true);
		scrollTo(-12);
		sAssert.calledOnce(loadBefore);

		scrollTo(280);
		sAssert.calledOnce(loadAfter);
		pane.scrollTop = 150;
		finish(false);
		scrollTo(40);
		sAssert.calledTwice(loadBefore);
	});
});

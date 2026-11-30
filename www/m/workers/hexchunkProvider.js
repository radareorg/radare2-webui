'use strict';

const m_root = self.location.pathname.split('/').slice(0, -1).join('/');
importScripts(m_root + '/r2.js');

var howManyBytes;
var nbCols;
var configurationDone = false;

function hexPairToASCII(pair) {
	var chr = parseInt(pair, 16);
	if (chr >= 33 && chr <= 126) {
		return String.fromCharCode(chr);
	}

	return '.';
};

function getChunk(howManyBytes, addr, nbCols) {
	const chunk = {offset: addr, hex: [], ascii: [], flags: [], modified: []};
	// The window before a seek near zero can contain a partial chunk.
	const start = Math.max(0, addr);
	const size = addr + howManyBytes - start;
	if (size <= 0) {
		return chunk;
	}

	r2.cmd('p8 ' + size + ' @' + start, function(d) {
		var hex = [];
		var ascii = '';
		for (var myIt = 0 ; myIt < size ; myIt++) {
			var pair = d[myIt * 2] + d[(myIt * 2) + 1];
			hex.push(pair);
			ascii += hexPairToASCII(pair);
			if (hex.length === nbCols || myIt === size - 1) {
				chunk.hex.push(hex);
				chunk.ascii.push(ascii);

				hex = [];
				ascii = '';
			}
		}
	});

	r2.cmdj('fij ' + start + ' ' + (start + size), function(d) {
		chunk.flags = d;
		for (var i in chunk.flags) {
			chunk.flags[i].size = parseInt(chunk.flags[i].size);
		}
	});

	return chunk;
}

self.onmessage = function(e) {
	if (!configurationDone || e.data.reset) {
		// Providing block size (how many byte retrieved)
		howManyBytes = e.data.howManyBytes;
		nbCols = e.data.nbCols;
		configurationDone = true;
	} else {
		// Sending the data from r2 (arg is start offset)
		var chunk = getChunk(howManyBytes, e.data.offset, nbCols);
		chunk.dir = e.data.dir;

		self.postMessage(chunk);
	}
};

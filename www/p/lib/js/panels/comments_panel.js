function commentText(value) {
	const controls = { '\\': '\\', n: '\n', r: '\r', t: '\t', '"': '"' };
	const decoder = new TextDecoder();
	return String(value ?? '').replace(/\\[\\nrt"]|(?:\\x[\da-fA-F]{2})+/g, token => token.startsWith('\\x')
		? decoder.decode(Uint8Array.from(token.slice(2).split('\\x'), byte => parseInt(byte, 16)))
		: controls[token[1]] ?? token);
}

async function renderComments(container, signal) {
	const comments = list(await json('CCj', signal));
	signal.throwIfAborted();
	const rows = comments.map(comment => [
		addressButton(hex(comment.offset ?? comment.addr)),
		'<span class="mono wrap">' + esc(commentText(comment.name ?? comment.comment)) + '</span>'
	]);
	container.innerHTML = rows.length ? table(['Address', 'Comment'], rows)
		: message('No comments. Add a comment from Disassembler → Actions.');
}

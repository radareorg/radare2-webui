import { dest, parallel, src } from 'gulp';
import uglify from 'gulp-uglify';
import cleanCSS from 'gulp-clean-css';
import concat from 'gulp-concat';

const DEST = '../../dist/t/';

function bundleScripts() {
	return src(['js/t.js', 'js/tools.js', 'js/r2ai.js', 'js/r2mcp.js'])
		.pipe(uglify())
		.pipe(concat('app.js'))
		.pipe(dest(DEST));
}

function bundleStyles() {
	return src(['css/*.css'])
		.pipe(cleanCSS())
		.pipe(concat('stylesheet.css'))
		.pipe(dest(DEST));
}

function copyAssets() {
	return src(['./index.html', './rlogo.png'], { encoding: false })
		.pipe(dest(DEST));
}

export default parallel(bundleScripts, bundleStyles, copyAssets);

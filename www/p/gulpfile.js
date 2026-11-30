import { src, series, parallel, dest, watch as watchFiles } from 'gulp';
import uglify from 'gulp-uglify';
import concat from 'gulp-concat';
import cleanCSS from 'gulp-clean-css';
import { access, rm } from 'node:fs/promises';

const dev = '../../dev/p/';
const dist = '../../dist/p/';
const scripts = './lib/js/panels/*.js';
const main = './lib/js/main.js';
const styles = './lib/css/panels.css';
const vendors = [
	'vendors/lodash/lodash.min.js',
	'vendors/graphlib/dist/graphlib.core.min.js',
	'vendors/dagre/dist/dagre.core.min.js'
];

async function installVendors() {
	try {
		await Promise.all(vendors.map(file => access(file)));
	} catch {
		const { default: bower } = await import('bower');
		await new Promise((resolve, reject) => {
			bower.commands.install().on('end', resolve).on('error', reject);
		});
	}
}

const cleanDev = () => rm(dev, { recursive: true, force: true });
const cleanDist = () => rm(dist, { recursive: true, force: true });
const copyVendors = () => src(vendors).pipe(dest(dev + 'vendors/'));
const copyHtml = () => src('./index.html').pipe(dest(dev));
const copyStyles = () => src(styles).pipe(dest(dev));
const copyMain = () => src(main).pipe(dest(dev));
const bundlePanels = () => src(scripts).pipe(concat('panels.js')).pipe(dest(dev));
const build = series(cleanDev, parallel(series(installVendors, copyVendors), copyHtml, copyStyles, copyMain, bundlePanels));

function monitor() {
	return watchFiles(['./index.html', styles, main, scripts], parallel(copyHtml, copyStyles, copyMain, bundlePanels));
}

export default build;
export const watch = series(build, monitor);
export const release = series(build, cleanDist, parallel(
	() => src([dev + '*.html', dev + 'vendors/*.js'], { base: dev }).pipe(dest(dist)),
	() => src(dev + '*.css').pipe(cleanCSS()).pipe(dest(dist)),
	() => src(dev + '*.js').pipe(uglify()).pipe(dest(dist))
));

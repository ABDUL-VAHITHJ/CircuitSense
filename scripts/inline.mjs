// Turns dist-standalone/index.html + its assets into one self-contained circuitsense.html.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = 'dist-standalone';
let html = readFileSync(join(dir, 'index.html'), 'utf8');
const assets = join(dir, 'assets');
const read = (href) => readFileSync(join(dir, href.replace(/^\.?\//, '')), 'utf8');

html = html.replace(/<script type="module"[^>]*src="([^"]+)"[^>]*><\/script>/g, (_, src) => {
  const js = read(src).replace(/<\/script/gi, '<\\/script');
  return `<script type="module">\n${js}\n</script>`;
});
html = html.replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_, href) => `<style>\n${read(href)}\n</style>`);
html = html.replace(/<link rel="modulepreload"[^>]*>/g, '');
// KaTeX ships each font 3 times (woff2, woff, ttf). Every current browser reads woff2, so drop the rest.
html = html.replace(/,\s*url\(data:font\/(?:woff|ttf);base64,[^)]*\)\s*format\(["'](?:woff|truetype)["']\)/g, '');

const leftovers = html.match(/(src|href)="\.?\/?assets\/[^"]+"/g);
if (leftovers) throw new Error('Not inlined: ' + leftovers.join(', '));
const out = process.argv[2] ?? 'circuitsense.html';
writeFileSync(out, html);
console.log(`wrote ${out} (${(html.length / 1024).toFixed(0)} KB) from ${readdirSync(assets).length} assets`);

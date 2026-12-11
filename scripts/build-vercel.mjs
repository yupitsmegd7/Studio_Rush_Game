import {mkdir, writeFile} from 'node:fs/promises';
import './build.mjs';

// Use the same browser assets as Sites. The generated Worker and its answer bank
// stay in dist, outside Vercel's public output directory.
const {default: worker} = await import('../dist/server/index.js');
const output = new URL('../public/', import.meta.url);
const assets = ['index.html', 'styles.css', 'views.js', 'app.js', 'brand.png', 'studio-rush-template.xlsx'];
await mkdir(output, {recursive: true});
for (const file of assets) {
  const path = file === 'index.html' ? '/' : '/' + file;
  const response = await worker.fetch(new Request('https://build.invalid' + path), {}, {});
  if (!response.ok) throw new Error('Could not build browser asset ' + path);
  await writeFile(new URL(file, output), new Uint8Array(await response.arrayBuffer()));
}
console.log('Built Studio Rush participant and projector pages in public/.');

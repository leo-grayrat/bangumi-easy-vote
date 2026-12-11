// Copy the pinned npm distributions and their original license notices.
import { copyFile, mkdir } from 'node:fs/promises';
const files = [
  ['idb/build/index.js','idb/index.js'],
  ['idb/build/wrap-idb-value.js','idb/wrap-idb-value.js'],
  ['idb/LICENSE','idb/LICENSE'],
  ['decimal.js/decimal.mjs','decimal/decimal.mjs'],
  ['decimal.js/LICENCE.md','decimal/LICENCE.md'],
];
for (const [source,dest] of files) {
  const url = new URL('../src/vendor/'+dest,import.meta.url);
  await mkdir(new URL('.',url),{recursive:true});
  await copyFile(new URL('../node_modules/'+source,import.meta.url),url);
}

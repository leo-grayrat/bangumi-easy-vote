// Copy the pinned upstream browser modules and their license notices.
import { copyFile, mkdir, readdir } from 'node:fs/promises';
const root = new URL('../node_modules/',import.meta.url);
const vendor = new URL('../src/vendor/',import.meta.url);
for (const [name,dir,source] of [['idb','idb','build/'],['decimal.js','decimal','']]) {
  const pkg = new URL(name+'/',root);
  const dest = new URL(dir+'/',vendor);
  await mkdir(dest,{recursive:true});
  const modules = (await readdir(new URL(source,pkg))).filter(file =>
    name==='idb' ? file.endsWith('.js') : file==='decimal.mjs');
  for(const file of modules) await copyFile(new URL(source+file,pkg),new URL(file,dest));
  for(const file of (await readdir(pkg)).filter(file=>/^licen[cs]e/i.test(file))) {
    await copyFile(new URL(file,pkg),new URL(file,dest));
  }
}

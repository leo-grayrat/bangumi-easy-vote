// Copy the pinned upstream browser modules and their license notices.
import { copyFile, mkdir, readdir } from 'node:fs/promises';
const root = new URL('../node_modules/',import.meta.url);
const vendor = new URL('../web/src/vendor/',import.meta.url);
for (const [name,dir,source] of [['idb','idb','build/'],['decimal.js','decimal',''],['cropperjs','cropper','dist/']]) {
  const pkg = new URL(name+'/',root);
  const dest = new URL(dir+'/',vendor);
  await mkdir(dest,{recursive:true});
  const files = {idb:['index.js'],'decimal.js':['decimal.mjs'],cropperjs:['cropper.esm.js','cropper.css']}[name];
  for (const file of files) await copyFile(new URL(source+file,pkg),new URL(file,dest));
  for(const file of (await readdir(pkg)).filter(file=>/^licen[cs]e/i.test(file))) {
    await copyFile(new URL(file,pkg),new URL(file,dest));
  }
}

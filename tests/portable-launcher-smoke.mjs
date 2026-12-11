import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';

const root = path.resolve(process.argv[2]);
const cmd = path.join(process.env.SystemRoot, 'System32', 'cmd.exe');
const first = process.argv.includes('--first-launch');
const args = ['/d','/c','Start.bat'];
if (first) args.push('--yes');
args.push('--no-browser');
const child = spawn(cmd, args, {
  cwd: root,
  env: {...process.env, BANGUMI_VOTE_PORT:'0'},
  stdio: ['ignore','pipe','pipe'],
  windowsHide: true,
});
let output = '';
try {
  const origin = await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('Launcher timed out: ' + output)), first ? 300000 : 30000);
    const append = chunk => {
      output += chunk.toString('utf8');
      const match = output.match(/127\.0\.0\.1:(\d+)\//);
      if (match) { clearTimeout(timer); resolve('http://127.0.0.1:' + match[1]); }
    };
    child.stdout.on('data',append);
    child.stderr.on('data',append);
    child.once('error',error => { clearTimeout(timer); reject(error); });
    child.once('exit',code => { clearTimeout(timer); reject(new Error('Launcher exited '+code+': '+output)); });
  });
  for (const route of ['/','/images.html','/poster.html','/src/poster-editor.js','/src/vendor/idb/index.js','/src/vendor/decimal/decimal.mjs','/src/vendor/cropper/cropper.esm.js','/src/vendor/cropper/cropper.css',
    ...['sample','sample-black','sample-controversy','sample-favorite','sample-midseason-change','sample-bgm-deviation']
      .map(name=>'/tools/ranking-poster/'+name+'.json')]) {
    const response = await fetch(origin+route,{signal:AbortSignal.timeout(10000)});
    assert.ok(response.ok, route+' HTTP '+response.status);
    if (route.endsWith('.css')) assert.match(response.headers.get('content-type') || '', /^text\/css\b/i);
    assert.ok((await response.arrayBuffer()).byteLength>0,route);
  }
  console.log((first ? 'First-launch installation' : 'Subsequent Start.bat') + ' and all six samples passed');
} finally {
  if (child.exitCode === null && child.pid) {
    const done = once(child,'exit');
    spawnSync(path.join(process.env.SystemRoot,'System32','taskkill.exe'),
      ['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});
    await done;
  }
}

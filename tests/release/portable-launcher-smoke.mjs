import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import {chromium} from 'playwright-core';


// The launcher uses the extracted package; only the test harness uses Node and Chrome.
async function verifyWorkspaces(origin) {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('response',response=>{
      const url=new URL(response.url());
      if(url.origin===origin && response.status()>=400 &&
         ['document','script','stylesheet','fetch','xhr'].includes(response.request().resourceType())) {
        errors.push(`${response.status()} ${url.pathname}`);
      }
    });
    page.on('requestfailed',request=>{
      if(new URL(request.url()).origin===origin &&
         ['script','stylesheet'].includes(request.resourceType())) {
        errors.push(`${request.failure()?.errorText} ${request.url()}`);
      }
    });
    async function ready(selector,styles) {
      try {
        await page.locator(selector).waitFor({state:'visible',timeout:15000});
      }catch(error){
        const detail=await page.locator('#load-error').textContent().catch(()=>null);
        throw new Error(`Workspace did not initialize: ${page.url()}: ${detail || errors.join('; ')}`,{cause:error});
      }
      const loaded=await page.evaluate(()=>Array.from(document.styleSheets,sheet=>sheet.href)
        .filter(Boolean).map(href=>new URL(href).pathname));
      for(const style of styles) assert.ok(loaded.includes(style),'Missing stylesheet '+style);
      assert.deepEqual(errors,[]);
    }
    await page.goto(origin+'/');
    await ready('#editor-workspace',['/css/bangumi-components.css','/css/common.css','/css/questionnaire.css']);
    await page.locator('#bulk-titles').fill('Portable smoke anime');
    await page.locator('#add-titles').click();
    await page.waitForFunction(()=>document.querySelector('#save-status').textContent==='已保存');
    assert.match(await page.locator('#generated-text').inputValue(),/Portable smoke anime/);
    const nav=page.getByRole('navigation',{name:'工作区'});
    await nav.getByRole('link',{name:'图片',exact:true}).click();
    await ready('#image-workspace',['/css/bangumi-components.css','/css/common.css','/css/images.css']);
    assert.equal(await page.locator('.image-entry-title-input').first().inputValue(),'Portable smoke anime');
    await nav.getByRole('link',{name:'排行榜海报',exact:true}).click();
    await ready('#poster-workspace',['/css/bangumi-components.css','/css/common.css','/css/poster.css','/src/vendor/cropper/cropper.css']);
    assert.equal(await page.locator('.poster-entry-card').count(),10);
    assert.ok(await page.evaluate(()=>{
      const canvas=document.querySelector('#poster-canvas');
      if(canvas.width!==1200 || canvas.height!==1800) return false;
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      return pixels.some((value,index)=>index%4===3 && value>0);
    }),'Packaged poster preview is blank');
    await nav.getByRole('link',{name:'海报后处理',exact:true}).click();
    await ready('#postprocess-workspace',['/css/bangumi-components.css','/css/common.css','/css/poster.css','/css/postprocess.css']);
    assert.ok(await page.evaluate(()=>{
      const canvas=document.querySelector('#postprocess-canvas');
      if(canvas.width!==1200 || canvas.height!==1800) return false;
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      return pixels.some((value,index)=>index%4===3 && value>0);
    }),'Packaged postprocess preview is blank');
    assert.deepEqual(errors,[]);
    console.log('Packaged questionnaire, images, poster and postprocess workspaces loaded and rendered in Chrome');
  } finally {
    await browser.close();
  }
}

const root = path.resolve(process.argv[2]);
const cmd = path.join(process.env.SystemRoot, 'System32', 'cmd.exe');
const first = process.argv.includes('--first-launch');
const checkBrowser = process.argv.includes('--browser-check');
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
  for (const route of ['/','/images.html','/poster.html','/postprocess.html','/css/postprocess.css','/src/poster/editor.js','/src/poster/postprocess-editor.js','/src/vendor/decimal/decimal.mjs','/src/vendor/cropper/cropper.esm.js','/src/vendor/cropper/cropper.css','/src/vendor/ag-psd/ag-psd.mjs',
    ...['sample','sample-black','sample-controversy','sample-favorite','sample-midseason-change','sample-bgm-deviation']
      .map(name=>'/samples/'+name+'.json')]) {
    const response = await fetch(origin+route,{signal:AbortSignal.timeout(10000)});
    assert.ok(response.ok, route+' HTTP '+response.status);
    if (route.endsWith('.css')) assert.match(response.headers.get('content-type') || '', /^text\/css\b/i);
    assert.ok((await response.arrayBuffer()).byteLength>0,route);
  }
  if (checkBrowser) await verifyWorkspaces(origin);
  console.log((first ? 'First-launch installation' : 'Subsequent Start.bat') + ' and all six samples passed');
} finally {
  if (child.exitCode === null && child.pid) {
    const done = once(child,'exit');
    spawnSync(path.join(process.env.SystemRoot,'System32','taskkill.exe'),
      ['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});
    await done;
  }
}

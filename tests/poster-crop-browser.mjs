import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, cp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {cropTransform} from '../src/poster-model.js';

const root = await mkdtemp(path.join(tmpdir(),'easy-vote-crop-'));
const source = fileURLToPath(new URL('../',import.meta.url));
let server, browser;
try {
  for (const name of ['poster.html','index.html','images.html','poster.css','styles.css','bangumi-components.css','src','tools/ranking-poster']) {
    await cp(path.join(source,name),path.join(root,name),{recursive:true});
  }
  server = spawn('python',['-X','utf8',path.join(source,'scripts/server.py'),'--root',root,'--port','0','--no-browser'],{stdio:['ignore','pipe','pipe']});
  const origin = await new Promise((resolve,reject) => {
    let output='';
    const timeout=setTimeout(()=>reject(new Error('Server startup timeout: '+output)),30000);
    const append=chunk=>{
      output+=chunk.toString();
      const match=output.match(/127\.0\.0\.1:(\d+)\//);
      if(match){clearTimeout(timeout);resolve('http://127.0.0.1:'+match[1]);}
    };
    server.stdout.on('data',append);
    server.stderr.on('data',append);
    server.once('error',error=>{clearTimeout(timeout);reject(error);});
    server.once('exit',code=>{clearTimeout(timeout);reject(new Error('Server exited '+code+': '+output));});
  });
  browser = await chromium.launch({channel:'chrome',headless:true,args:['--no-sandbox']});
  const page = await browser.newPage({viewport:{width:1440,height:1000}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(origin+'/poster.html');
  await page.locator('#poster-workspace').waitFor({state:'visible'});
  const project={mode:'red',title:'Crop regression',items:[{id:'crop-test',title:'Crop test',score:8,voters:5,bgmScore:7}]};
  await page.locator('#poster-project-file').setInputFiles({name:'project.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(project))});
  const card=page.locator('[data-item-id="crop-test"]');
  await card.waitFor();
  const bytes=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=1600;canvas.height=900;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='red';ctx.fillRect(0,0,800,900);
    ctx.fillStyle='blue';ctx.fillRect(800,0,800,900);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await card.locator('input[type=file]').setInputFiles({name:'crop.png',mimeType:'image/png',buffer:Buffer.from(bytes,'base64')});
  const edit=card.getByRole('button',{name:'调整裁切'});
  await edit.click();
  await page.waitForFunction(()=>!document.querySelector('#crop-zoom').disabled);
  const frame=page.locator('.poster-crop-viewport');
  const bounds=await frame.boundingBox();
  const slider=page.locator('#crop-zoom');
  await slider.evaluate(e=>{e.value='2';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
  await page.mouse.down();
  await page.mouse.move(bounds.x+bounds.width/2+70,bounds.y+bounds.height/2+15,{steps:8});
  await page.mouse.up();
  const getSaved=async()=>await page.evaluate(async()=> (await (await fetch('/api/poster/state?scope=standalone&mode=red')).json()).project?.items[0]?.crop);
  await page.locator('#poster-crop-dialog').getByRole('button',{name:'完成'}).click();
  await page.waitForFunction(async()=>{const p=(await (await fetch('/api/poster/state?scope=standalone&mode=red')).json()).project;return p?.items[0]?.crop?.zoom>1.9&&Math.abs(p.items[0].crop.offsetX)>0.01;});
  const saved=await getSaved();
  const before=cropTransform(1600,900,699,136,saved);
  await page.reload();
  await page.locator('#poster-workspace').waitFor({state:'visible'});
  await edit.click();
  await page.waitForFunction(()=>!document.querySelector('#crop-zoom').disabled);
  const restored=await page.evaluate(async()=>{const {cropFromRectangle}=await import('/src/poster-crop.js');const data=document.querySelector('#poster-crop-image').cropper.getData();return cropFromRectangle(1600,900,data);});
  const after=cropTransform(1600,900,699,136,restored);
  for (const key of ['sx','sy','sw','sh']) assert.ok(Math.abs(before[key]-after[key])<2, key+' '+before[key]+' '+after[key]);
  await page.locator('#reset-crop').click();
  await page.locator('#poster-crop-dialog').getByRole('button',{name:'完成'}).click();
  await page.waitForFunction(async()=>{const p=(await (await fetch('/api/poster/state?scope=standalone&mode=red')).json()).project;return Math.abs(p?.items[0]?.crop?.zoom-1)<.02&&Math.abs(p.items[0].crop.offsetX)<.02;});
  assert.deepEqual(errors,[]);
  console.log('Cropper: import, zoom, drag, save, reload and reset passed');
} finally {
  await browser?.close();
  if(server?.pid && server.exitCode===null && server.signalCode===null){const done=once(server,'exit');server.kill();await done;}
  await rm(root,{recursive:true,force:true});
}

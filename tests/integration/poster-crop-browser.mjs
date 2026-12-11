import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, cp, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {cropTransform} from '../../web/src/poster/model.js';

const root = await mkdtemp(path.join(tmpdir(),'easy-vote-crop-'));
const source = fileURLToPath(new URL('../../',import.meta.url));
let server, browser;
try {
  await cp(path.join(source,'web'),path.join(root,'web'),{recursive:true});
  server = spawn('python',['-X','utf8',path.join(source,'server/app.py'),'--root',root,'--port','0','--no-browser'],{stdio:['ignore','pipe','pipe']});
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
  // Exercise visible mode switches and persistence, not the names of event handlers.
  const modeSelect=page.locator('#poster-mode');
  const title=page.locator('#poster-title');
  await title.fill('Saved red title');
  await page.locator('#threshold-up').fill('0.9');
  const modes=['black','controversy','favorite','midseason-change','bgm-deviation','red'];
  for(const mode of modes){
    await page.locator('#load-'+mode+'-sample').click();
    await page.waitForFunction(mode=>{
      const select=document.querySelector('#poster-mode');
      return select.value===mode&&!select.disabled;
    },mode);
    assert.equal(await page.locator('.poster-entry-card').count(),10,mode);
    if(mode==='favorite'){
      assert.ok(await page.getByText('TOP5 人数',{exact:true}).first().isVisible());
      assert.ok(await page.getByText('社内评分排名',{exact:true}).first().isVisible());
    }
    if(mode==='controversy'){
      assert.ok(await page.getByText('社内 SD',{exact:true}).first().isVisible());
      assert.ok(await page.getByText('BGM SD',{exact:true}).first().isVisible());
    }
    if(mode==='midseason-change'){
      assert.ok(await page.getByText('中期均分',{exact:true}).first().isVisible());
      assert.ok(await page.getByText('中期评分人数',{exact:true}).first().isVisible());
    }
  }
  assert.equal(await title.inputValue(),'Saved red title');
  assert.equal(await page.locator('#threshold-up').inputValue(),'0.9');
  await modeSelect.selectOption('favorite');
  await page.waitForFunction(()=>document.querySelector('#poster-mode').value==='favorite'&&!document.querySelector('#poster-mode').disabled);
  await modeSelect.selectOption('red');
  await page.waitForFunction(()=>document.querySelector('#poster-mode').value==='red'&&!document.querySelector('#poster-mode').disabled);

  // Verify actual canvas output, including metric labels and signed rank changes.
  const drawn=await page.evaluate(async()=>{
    const {renderPoster}=await import('/src/poster/renderer.js');
    const {normalizePosterProject}=await import('/src/poster/model.js');
    const canvas=document.createElement('canvas');
    canvas.width=1200;canvas.height=1800;
    const ctx=canvas.getContext('2d');
    let texts=[];
    const draw=ctx.fillText.bind(ctx);
    ctx.fillText=(text,...args)=>{texts.push(String(text));draw(text,...args);};
    const out={};
    for(const mode of ['favorite','midseason-change','bgm-deviation']){
      texts=[];
      const raw=await (await fetch('/samples/sample-'+mode+'.json')).json();
      if(mode==='favorite'){
        raw.items=[{title:'A',favoritePoints:20,top5Count:4,scoreRank:8},{title:'B',favoritePoints:10,top5Count:2,scoreRank:1}];
      }
      renderPoster(canvas,normalizePosterProject(raw));
      out[mode]=texts;
    }
    return out;
  });
  for(const value of ['FAVORITE PTS','TOP5 4','SCORE #8','+','−','7','1']) assert.ok(drawn.favorite.includes(value),value);
  for(const value of ['MOST IMPROVED','MOST DECLINED']) assert.ok(drawn['midseason-change'].includes(value),value);
  assert.ok(drawn['midseason-change'].some(t=>t.startsWith('MID N')));
  for(const value of ['MOST ABOVE BANGUMI','MOST BELOW BANGUMI']) assert.ok(drawn['bgm-deviation'].includes(value),value);

  // Verify the complete sticky preview in the viewport and narrow-screen flow.
  await page.evaluate(()=>window.scrollTo(0,600));
  const panel=page.locator('.poster-preview-panel');
  const canvas=page.locator('#poster-canvas');
  const panelBox=await panel.boundingBox();
  const canvasBox=await canvas.boundingBox();
  assert.ok(panelBox.y>=0&&panelBox.y+panelBox.height<=1002,JSON.stringify(panelBox));
  assert.ok(canvasBox.y>=panelBox.y&&canvasBox.y+canvasBox.height<=panelBox.y+panelBox.height+1);
  assert.equal(await page.locator('.poster-preview-column').evaluate(e=>getComputedStyle(e).position),'sticky');
  await page.setViewportSize({width:800,height:1000});
  assert.equal(await page.locator('.poster-preview-column').evaluate(e=>getComputedStyle(e).position),'static');
  await page.setViewportSize({width:1440,height:1000});
  await page.evaluate(()=>window.scrollTo(0,0));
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
  const restored=await page.evaluate(async()=>{const {cropFromRectangle}=await import('/src/poster/crop.js');const data=document.querySelector('#poster-crop-image').cropper.getData();return cropFromRectangle(1600,900,data);});
  const after=cropTransform(1600,900,699,136,restored);
  for (const key of ['sx','sy','sw','sh']) assert.ok(Math.abs(before[key]-after[key])<2, key+' '+before[key]+' '+after[key]);
  await page.locator('#reset-crop').click();
  await page.locator('#poster-crop-dialog').getByRole('button',{name:'完成'}).click();
  await page.waitForFunction(async()=>{const p=(await (await fetch('/api/poster/state?scope=standalone&mode=red')).json()).project;return Math.abs(p?.items[0]?.crop?.zoom-1)<.02&&Math.abs(p.items[0].crop.offsetX)<.02;});
  const visual=card.getByRole('button',{name:/已有视觉方案/});
  await visual.click();
  await page.locator('#poster-visual-dialog').waitFor({state:'visible'});
  assert.equal(await page.locator('#poster-visual-grid .poster-visual-item').count(),1);
  await page.locator('#poster-visual-close').click();

  // Download the actual output rather than asserting that a particular API is called.
  const [png]=await Promise.all([page.waitForEvent('download'),page.locator('#download-poster').click()]);
  const pngBytes=await readFile(await png.path());
  assert.equal(pngBytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(pngBytes.readUInt32BE(16),1200);
  assert.equal(pngBytes.readUInt32BE(20),1800);
  assert.equal(await canvas.evaluate(e=>e.getContext('2d').getImageData(0,1799,1,1).data[3]),0);
  const [json]=await Promise.all([page.waitForEvent('download'),page.locator('#download-poster-project').click()]);
  const exported=JSON.parse(await readFile(await json.path(),'utf8'));
  assert.equal(exported.items[0].id,'crop-test');
  assert.ok(exported.items[0].imageAsset?.assetId);

  // Navigation is checked in real pages instead of matching HTML source.
  for(const route of ['index.html','images.html','poster.html']){
    await page.goto(origin+'/'+route+'?project=browser-regression');
    const links=page.getByRole('navigation',{name:'工作区'}).getByRole('link');
    assert.deepEqual(await links.allTextContents(),['题目','图片','排行榜海报']);
    assert.equal(await page.locator('.app-tabs .bgm-tab__item--active').getAttribute('data-project-link'),route);
  }
  assert.deepEqual(errors,[]);
  console.log('Browser: six modes, saved state, canvas labels, preview layout, crop, visual library, downloads and navigation passed');
} finally {
  await browser?.close();
  if(server?.pid && server.exitCode===null && server.signalCode===null){const done=once(server,'exit');server.kill();await done;}
  await rm(root,{recursive:true,force:true});
}

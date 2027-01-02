import assert from 'node:assert/strict';
import {test, before, after} from 'node:test';
import {execFileSync} from 'node:child_process';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, cp, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {cropTransform} from '../../web/src/poster/model.js';

const root=await mkdtemp(path.join(tmpdir(),'easy-vote-browser-'));
const source=fileURLToPath(new URL('../../',import.meta.url));
let server,browser,origin;

before(async()=>{
  await cp(path.join(source,'web'),path.join(root,'web'),{recursive:true});
  server = spawn('python',['-X','utf8',path.join(source,'server/app.py'),'--root',root,'--port','0','--no-browser'],{stdio:['ignore','pipe','pipe']});
  origin = await new Promise((resolve,reject) => {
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
});

after(async()=>{
  await browser?.close();
  if(server?.pid && server.exitCode===null && server.signalCode===null){const done=once(server,'exit');server.kill();await done;}
  await rm(root,{recursive:true,force:true});
});

function scenario(name,run){
  test(name,async()=>{
    for(const entry of ['poster-projects','poster-visuals.json','poster-postprocess.json','poster-assets']) {
      await rm(path.join(root,'.local',entry),{recursive:true,force:true});
    }
    const context=await browser.newContext({viewport:{width:1440,height:1000}});
    const page=await context.newPage();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    try{
      await run(page);
      assert.deepEqual(errors,[]);
    }catch(error){
      const detail=await page.locator('#load-error').textContent().catch(()=>null);
      if(detail) error.message+='\nWorkspace: '+detail;
      throw error;
    }finally{
      await context.close();
    }
  });
}

async function openPoster(page,scope=''){
  await page.goto(origin+'/poster.html'+(scope?'?project='+scope:''));
  await page.locator('#poster-workspace').waitFor({state:'visible'});
}

scenario("six ranking modes preserve independent saved titles and thresholds",async page=>{
  await openPoster(page,"browser-modes");
  assert.equal(await page.locator('#poster-mode').count(),0);
  assert.equal(await page.locator('[data-poster-mode]').count(),6);
  const title=page.locator('#poster-title');
  await title.fill('Saved red title');
  await page.locator('#threshold-up').fill('0.9');
  const modes=['black','controversy','favorite','midseason-change','bgm-deviation','red'];
  for(const mode of modes){
    await page.locator('#load-'+mode+'-sample').click();
    await page.waitForFunction(mode=>{
      const button=document.querySelector('[data-poster-mode="'+mode+'"]');
      return button.getAttribute('aria-pressed')==='true'&&!button.disabled&&!document.querySelector('#poster-workspace').inert;
    },mode);
    assert.equal(await page.locator('[data-poster-mode][aria-pressed=true]').count(),1,mode);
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
  await page.locator('#load-favorite-sample').click();
  await page.waitForFunction(()=>document.querySelector('[data-poster-mode="favorite"]').getAttribute('aria-pressed')==='true'&&!document.querySelector('#poster-workspace').inert);
  await page.locator('#load-red-sample').click();
  await page.waitForFunction(()=>document.querySelector('[data-poster-mode="red"]').getAttribute('aria-pressed')==='true'&&!document.querySelector('#poster-workspace').inert);
});

scenario("renderer places rank differences and matching arrows in their own rows",async page=>{
  await openPoster(page,"browser-render");
  const drawn=await page.evaluate(async()=>{
    const {renderPoster,POSTER_LAYOUT}=await import('/src/poster/renderer.js');
    const {loadTrendIcons}=await import('/src/poster/assets.js');
    const icons=await loadTrendIcons();
    const {normalizePosterProject}=await import('/src/poster/model.js');
    const canvas=document.createElement('canvas');
    canvas.width=1200;canvas.height=1800;
    const ctx=canvas.getContext('2d');
    let texts=[], marks=[];
    const drawImage=ctx.drawImage.bind(ctx);
    ctx.drawImage=(image,...args)=>{
      const state=Object.keys(icons).find(key=>icons[key]===image);
      if(state) marks.push({state,x:args[0],y:args[1]});
      drawImage(image,...args);
    };
    const draw=ctx.fillText.bind(ctx);
    ctx.fillText=(text,...args)=>{texts.push({text:String(text),x:args[0],y:args[1]});draw(text,...args);};
    const out={};
    for(const mode of ['favorite','midseason-change','bgm-deviation']){
      texts=[];
      marks=[];
      const raw=await (await fetch('/samples/sample-'+mode+'.json')).json();
      if(mode==='favorite'){
        raw.items=[{title:'A',favoritePoints:20,top5Count:4,scoreRank:8},{title:'B',favoritePoints:10,top5Count:2,scoreRank:1}];
      }
      renderPoster(canvas,normalizePosterProject(raw),{trendIcons:icons});
      out[mode]={texts,marks};
    }
    return {out,layout:POSTER_LAYOUT};
  });
  const {out,layout:geometry}=drawn;
  const textOf=mode=>out[mode].texts.map(v=>v.text);
  for(const value of ['FAVORITE PTS','TOP5 4','SCORE #8','TOP5 2','SCORE #1']) assert.ok(textOf('favorite').includes(value),value);
  for(const [index,sign,magnitude,state] of [[0,'+','7','up'],[1,'−','1','down']]){
    const y=geometry.rowY[index];
    const inside=v=>v.y>=y&&v.y<y+geometry.rowHeight;
    const delta=out.favorite.texts.filter(v=>inside(v)&&v.x>geometry.statsX+geometry.statsSplit+79);
    const signed=delta.find(v=>v.text===sign);
    const number=delta.find(v=>v.text===magnitude);
    const arrow=out.favorite.marks.find(inside);
    assert.ok(signed&&number,JSON.stringify(delta));
    assert.ok(arrow&&arrow.state===state,JSON.stringify(arrow));
    assert.ok(arrow.x<signed.x&&signed.x<number.x,'arrow, sign and magnitude must appear in order');
    assert.ok(Math.abs(signed.y-number.y)<20,'sign and magnitude must share the same line');
  }
  for(const value of ['MOST IMPROVED','MOST DECLINED']) assert.ok(textOf('midseason-change').includes(value),value);
  assert.ok(textOf('midseason-change').some(t=>t.startsWith('MID N')));
  for(const value of ['MOST ABOVE BANGUMI','MOST BELOW BANGUMI']) assert.ok(textOf('bgm-deviation').includes(value),value);

});

scenario("poster titles use normal text for one line and small text for two lines",async page=>{
  await openPoster(page,"browser-title-layout");
  const result=await page.evaluate(async()=>{
    const {renderPoster,POSTER_LAYOUT:g}=await import('/src/poster/renderer.js');
    const {normalizePosterProject}=await import('/src/poster/model.js');
    const raw=await (await fetch('/samples/sample.json')).json();
    const canvas=document.createElement('canvas');
    canvas.width=g.width;canvas.height=g.height;
    const ctx=canvas.getContext('2d');
    const width=g.visualWidth-44;
    ctx.font='800 36px monospace';
    const large=Math.floor(width/ctx.measureText('W').width);
    ctx.font='800 31px monospace';
    const small=Math.floor(width/ctx.measureText('W').width);
    const double='W'.repeat(large+small);
    const fallback='W'.repeat(large*2+1);
    const long='W'.repeat(small*2+5);
    const draw=ctx.fillText.bind(ctx);
    let calls=[];
    ctx.fillText=(text,x,y,...rest)=>{
      if(x===g.visualX+20){
        const m=ctx.measureText(text);
        calls.push({text:String(text),y,font:ctx.font,width:m.width});
      }
      draw(text,x,y,...rest);
    };
    function capture(title,lines=[],normal=36){
      calls=[];
      const project=normalizePosterProject({...raw,items:[{...raw.items[0],title,titleLines:lines}]});
      project.style.fontFamilies.anime='monospace';
      project.style.fontSizes.anime=normal;
      project.style.fontSizes.animeSmall=31;
      renderPoster(canvas,project);
      return calls;
    }
    return {width,double,fallback,smallNormalTitle:'W'.repeat(90),smallNormal:capture('W'.repeat(90),[],20),smallManual:capture('Manual',['WWWW','MMMM'],20),normal:capture('Normal'),automatic:capture(double),
      reduced:capture(fallback),truncated:capture(long),manual:capture('Manual',['WWWW','MMMM']),
      manualLong:capture('Manual',[long,'MMMM']),manualSingle:capture('Manual',['WWWW'])};
  });
  assert.equal(result.normal.length,1);
  assert.match(result.normal[0].font,/36px/);
  assert.equal(result.smallNormal.length,2);
  assert.equal(result.smallNormal.map(x=>x.text).join(''),result.smallNormalTitle);
  assert.ok(result.smallNormal.every(x=>/20px/.test(x.font)));
  assert.ok(result.smallManual.every(x=>/20px/.test(x.font)));
  assert.match(result.manualSingle[0].font,/36px/);
  for(const [key,title] of [['automatic',result.double],['reduced',result.fallback]]){
    assert.equal(result[key].length,2);
    assert.equal(result[key].map(x=>x.text).join(''),title);
    assert.ok(result[key].every(x=>/31px/.test(x.font)));
  }
  assert.ok(result.truncated.at(-1).text.endsWith('…'));
  assert.deepEqual(result.manual.map(x=>x.text),['WWWW','MMMM']);
  assert.ok(result.manual.every(x=>/31px/.test(x.font)));
  assert.equal(result.manual[1].y-result.manual[0].y,34);
  assert.ok(result.manualLong[0].text.endsWith('…'));
  assert.equal(result.manualLong[1].text,'MMMM');
  assert.ok(result.manualLong.every(x=>x.width<=result.width));
});

scenario("desktop preview fits the viewport and narrow preview returns to document flow",async page=>{
  await openPoster(page,"browser-layout");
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
});

scenario("crop geometry, visual library and exported PNG/JSON survive reload",async page=>{
  await openPoster(page,"");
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
  await page.locator('#poster-crop-dialog').waitFor({state:'visible'});
  await page.waitForFunction(()=>!document.querySelector('#crop-zoom').disabled);
  const frame=page.locator('.poster-crop-viewport');
  const bounds=await frame.boundingBox();
  assert.ok(Math.abs(bounds.width/bounds.height-699/136)<0.02, JSON.stringify(bounds));
  const slider=page.locator('#crop-zoom');
  await slider.evaluate(e=>{e.value='2';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
  await page.mouse.down();
  await page.mouse.move(bounds.x+bounds.width/2+70,bounds.y+bounds.height/2+15,{steps:8});
  await page.mouse.up();
  const getSaved=async()=>await page.evaluate(async()=>{
    const p=(await (await fetch('/api/poster/state?mode=red')).json()).project;
    const v=(await (await fetch('/api/poster/visuals')).json()).visuals;
    return v.find(visual=>visual.visualId===p?.items[0]?.visualId)?.crop;
  });
  await page.locator('#poster-crop-dialog').getByRole('button',{name:'完成'}).click();
  await page.waitForFunction(async()=>{
    const v=(await (await fetch('/api/poster/visuals')).json()).visuals[0];
    return v?.crop?.zoom>1.9&&Math.abs(v.crop.offsetX)>0.01;
  });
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
  await page.waitForFunction(async()=>{
    const v=(await (await fetch('/api/poster/visuals')).json()).visuals[0];
    return Math.abs(v?.crop?.zoom-1)<.02&&Math.abs(v.crop.offsetX)<.02;
  });
  const visual=card.getByRole('button',{name:/已有视觉方案/});
  await visual.click();
  await page.locator('#poster-visual-dialog').waitFor({state:'visible'});
  assert.equal(await page.locator('#poster-visual-grid .poster-visual-item').count(),1);
  await page.locator('#poster-visual-close').click();
  const [png]=await Promise.all([page.waitForEvent('download'),page.locator('#download-poster').click()]);
  const pngBytes=await readFile(await png.path());
  assert.equal(pngBytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  const decoded=await page.evaluate(async base64=>{
    const bitmap=await createImageBitmap(await (await fetch('data:image/png;base64,'+base64)).blob());
    const canvas=document.createElement('canvas');
    canvas.width=bitmap.width;canvas.height=bitmap.height;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(bitmap,0,0);
    return {width:bitmap.width,height:bitmap.height,blank:ctx.getImageData(0,1799,1,1).data[3],header:ctx.getImageData(10,10,1,1).data[3]};
  },pngBytes.toString('base64'));
  assert.deepEqual(decoded,{width:1200,height:1800,blank:0,header:255});
  const [json]=await Promise.all([page.waitForEvent('download'),page.locator('#download-poster-project').click()]);
  const exported=JSON.parse(await readFile(await json.path(),'utf8'));
  assert.equal(exported.items[0].id,'crop-test');
  assert.ok(exported.items[0].imageAsset?.assetId);
  const persisted=await page.evaluate(async()=> (await (await fetch('/api/poster/state?mode=red')).json()).project);
  assert.equal(persisted.items[0].visualId,exported.items[0].visualId);
  assert.equal('crop' in persisted.items[0],false);
  assert.equal('imageAsset' in persisted.items[0],false);

  // The library is shared even when entering from a different questionnaire.
  await page.goto(origin+'/poster.html?project=another-questionnaire');
  await page.locator('#poster-workspace').waitFor({state:'visible'});
  const black={mode:'black',title:'Shared visual',items:[{id:'black-test',title:'Crop test',score:4,voters:5,bgmScore:7}]};
  await page.locator('#poster-project-file').setInputFiles({name:'black.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(black))});
  const blackCard=page.locator('[data-item-id=black-test]');
  await blackCard.getByRole('button',{name:/已有视觉方案/}).click();
  await page.getByRole('button',{name:'使用此方案',exact:true}).click();
  await page.locator('#poster-visual-dialog').waitFor({state:'hidden'});
  await blackCard.getByRole('button',{name:'调整裁切'}).click();
  await page.waitForFunction(()=>!document.querySelector('#crop-zoom').disabled);
  await page.locator('#crop-zoom').evaluate(e=>{e.value='2';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.locator('#poster-crop-dialog').getByRole('button',{name:'完成'}).click();
  await page.waitForFunction(async()=> (await (await fetch('/api/poster/visuals')).json()).visuals[0]?.crop.zoom>1.9);
  const other=await page.evaluate(async()=> (await (await fetch('/api/poster/state?mode=black')).json()).project);
  assert.equal(other.items[0].visualId,persisted.items[0].visualId);
  assert.deepEqual(await page.evaluate(async()=> (await (await fetch('/api/poster/state?mode=red')).json()).project),persisted);
  await page.locator('#load-red-sample').click();
  await page.waitForFunction(()=>document.querySelector('[data-poster-mode="red"]').getAttribute('aria-pressed')==='true'&&!document.querySelector('#poster-workspace').inert);
  await page.locator('[data-item-id=crop-test]').getByRole('button',{name:'调整裁切'}).click();
  await page.waitForFunction(()=>!document.querySelector('#crop-zoom').disabled);
  assert.ok(Number(await page.locator('#crop-zoom').inputValue())>1.9);
  await page.locator('#poster-crop-dialog').getByRole('button',{name:'完成'}).click();

  // Hold the actual visual write open, fail it, and verify navigation cannot lose the edit.
  let release,started;
  const gate=new Promise(resolve=>{release=resolve;});
  const requestStarted=new Promise(resolve=>{started=resolve;});
  const routePattern='**/api/poster/visuals/*';
  await page.route(routePattern,async route=>{
    started();
    await gate;
    await route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:'injected visual save failure'})});
  });
  await page.locator('[data-item-id=crop-test]').getByRole('button',{name:'调整裁切'}).click();
  await page.waitForFunction(()=>!document.querySelector('#crop-zoom').disabled);
  await page.locator('#crop-zoom').evaluate(e=>{e.value='3';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.locator('#poster-crop-dialog').getByRole('button',{name:'完成'}).click();
  await requestStarted;
  const questionLink=page.getByRole('navigation',{name:'工作区'}).getByRole('link',{name:'题目',exact:true});
  await questionLink.click();
  release();
  await page.getByText(/injected visual save failure/).first().waitFor();
  assert.equal(new URL(page.url()).pathname,'/poster.html');
  await page.unroute(routePattern);
  await questionLink.click();
  await page.locator('#editor-workspace').waitFor({state:'visible'});
  const recovered=await page.evaluate(async()=> (await (await fetch('/api/poster/visuals')).json()).visuals[0].crop.zoom);
  assert.ok(recovered>2.9,'failed visual save must remain available for retry');
});

scenario("TMDB download can be cancelled without affecting another entry",async page=>{
  await openPoster(page,"browser-tmdb");
  const png=Buffer.from(await page.evaluate(()=>{
    const c=document.createElement('canvas');c.width=10;c.height=10;
    return c.toDataURL().split(',')[1];
  }),'base64');
  let releaseDownload;
  const downloadGate=new Promise(resolve=>{releaseDownload=resolve;});
  await page.route('**/api/tmdb/assets',route=>{
    const id=route.request().postDataJSON().seriesId;
    return route.fulfill({json:{
      series:{id,name:id===1?'A':'B'},backdrops:[{filePath:id===1?'/a.png':'/b.png',width:10,height:10}],
    }});
  });
  let failB=true;
  await page.route('**/api/tmdb/image?**',async route=>{
    const params=new URL(route.request().url()).searchParams;
    if(params.get('size')==='original'&&params.get('path')==='/a.png'){
      await downloadGate;
      // Closing the dialog may already have aborted this intercepted request.
      await route.fulfill({contentType:'image/png',body:png}).catch(()=>{});
      return;
    }
    if(params.get('size')==='original'&&failB){
      await route.fulfill({status:503,json:{error:'模拟网络错误'}});
      return;
    }
    await route.fulfill({contentType:'image/png',body:png});
  });
  try{
    await page.evaluate(async()=>{
      const {createTmdbPicker}=await import('/src/poster/tmdb-picker.js');
      window.tmdbApplied=[];
      window.testPicker=createTmdbPicker({onUseImage:async item=>{window.tmdbApplied.push(item.title);}});
      await window.testPicker.open({title:'A',providerIds:{tmdb:1}});
    });
    const dialog=page.locator('.poster-tmdb-dialog').last();
    const close=dialog.getByRole('button',{name:'关闭',exact:true});
    const originalA=request=>{
      const params=new URL(request.url()).searchParams;
      return params.get('size')==='original'&&params.get('path')==='/a.png';
    };
    for(const viaEscape of [true,false]){
      await Promise.all([page.waitForRequest(originalA),dialog.locator('[data-tmdb-action=image]').click()]);
      assert.ok(await close.isEnabled());
      if(viaEscape) await page.keyboard.press('Escape');
      else await close.click();
      await dialog.waitFor({state:'hidden'});
      assert.deepEqual(await page.evaluate(()=>window.tmdbApplied),[]);
      if(viaEscape) await page.evaluate(()=>window.testPicker.open({title:'A',providerIds:{tmdb:1}}));
    }
    await page.evaluate(()=>window.testPicker.open({title:'B',providerIds:{tmdb:2}}));
    releaseDownload();
    await dialog.locator('[data-tmdb-action=image]').click();
    await dialog.getByText('图片导入失败：模拟网络错误',{exact:true}).waitFor();
    assert.ok(await close.isEnabled());
    assert.deepEqual(await page.evaluate(()=>window.tmdbApplied),[]);
    failB=false;
    await dialog.locator('[data-tmdb-action=image]').click();
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(()=>window.tmdbApplied),['B']);
  }finally{
    releaseDownload();
  }
});

scenario("local font upload loads a real font and exports its filename",async page=>{
  await openPoster(page,"browser-font");
  let fontPath=process.env.BANGUMI_VOTE_TEST_FONT;
  if(!fontPath){
    try{
      fontPath=execFileSync('fc-match',['-f','%{file}','DejaVu Sans'],{encoding:'utf8'}).trim();
    }catch(error){
      throw new Error('Cannot find a test font using fc-match. Set BANGUMI_VOTE_TEST_FONT to an existing local font file.',{cause:error});
    }
  }
  assert.ok(fontPath,'Set BANGUMI_VOTE_TEST_FONT to an existing local font file.');
  const filename=path.basename(fontPath);
  const role=page.locator('.poster-style-row').filter({has:page.getByText('主标题',{exact:true})});
  await role.locator('input[type=file]').setInputFiles(fontPath);
  await role.getByText('已载入：'+filename,{exact:true}).waitFor();
  const family=await role.locator('input[type=text]').inputValue();
  const loaded=await page.evaluate(family=>[...document.fonts].some(face=>face.status==='loaded'&&family.includes(face.family)),family);
  assert.ok(loaded,'uploaded font must be loaded by the browser');
  const [json]=await Promise.all([page.waitForEvent('download'),page.locator('#download-poster-project').click()]);
  const exported=JSON.parse(await readFile(await json.path(),'utf8'));
  assert.equal(exported.style.fontFamilies.headerTitle,family);
  assert.deepEqual(exported.style.fontSources.headerTitle,{filename});
});

scenario("YUC completion does not report failed project saves as saved",async page=>{
  await page.goto(origin+'/index.html?project=browser-yuc-failure');
  await page.locator('#editor-workspace').waitFor({state:'visible'});
  await page.locator('#bulk-titles').fill('Test anime');
  await page.locator('#add-titles').click();
  await page.getByRole('navigation',{name:'工作区'}).getByRole('link',{name:'图片',exact:true}).click();
  await page.locator('#image-workspace').waitFor({state:'visible'});
  let generated=false;
  await page.route('**/api/questionnaire/projects/browser-yuc-failure',async route=>{
    if(generated&&route.request().method()==='PUT'){
      return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'test save failure'})});
    }
    await route.continue();
  });
  await page.route('**/api/yuc/import-stream',async route=>{
    generated=true;
    const entry=route.request().postDataJSON().entries[0];
    const events=[
      {type:'entry-result',index:1,total:1,result:{entryId:entry.entryId,status:'ok',matchedTitle:'Test anime',visual:{id:'visual.png'},infoCard:{id:'info.png'}}},
      {type:'complete',result:{}},
    ];
    await route.fulfill({status:200,contentType:'application/x-ndjson',body:events.map(e=>JSON.stringify(e)).join('\n')+'\n'});
  });
  await page.locator('#yuc-source-url').fill('https://yuc.wiki/202610/');
  await page.locator('#fetch-yuc-images').click();
  await page.waitForFunction(()=>document.querySelector('#yuc-fetch-summary').textContent.includes('本次没有保存新图片'));
  assert.match(await page.locator('#save-status').textContent(),/失败/);
  assert.match(await page.locator('.image-entry-card__status').textContent(),/test save failure/);
});

scenario("questionnaire images use one disk asset and survive reload",async page=>{
  await page.goto(origin+'/index.html?project=browser-images');
  await page.locator('#editor-workspace').waitFor({state:'visible'});
  await page.locator('#bulk-titles').fill('Test anime');
  await page.locator('#add-titles').click();
  await page.getByRole('navigation',{name:'工作区'}).getByRole('link',{name:'图片',exact:true}).click();
  await page.locator('#image-workspace').waitFor({state:'visible'});
  const slot=page.locator('.image-slot[data-kind=visual]');
  const png=Buffer.from(await page.evaluate(()=>{
    const c=document.createElement('canvas');c.width=10;c.height=10;
    return c.toDataURL().split(',')[1];
  }),'base64');
  await slot.locator('input[type=file]').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:png});
  await slot.locator('img').waitFor();
  const url=await slot.locator('img').getAttribute('src');
  assert.match(url,/^\/api\/questionnaire\/projects\/browser-images\/assets\//);
  await page.reload();
  await page.locator('#image-workspace').waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('.image-slot[data-kind=visual] img')?.naturalWidth===10);
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#download-selected-images').click()]);
  assert.deepEqual(await readFile(await download.path()),png);
  assert.equal(download.suggestedFilename(),'01-Test anime.png');
  assert.equal(await page.evaluate(async()=>(await indexedDB.databases()).length),0);
});

scenario("image title navigation waits for the latest save and stays on failure",async page=>{
  await page.goto(origin+'/index.html?project=browser-title-save');
  await page.locator('#editor-workspace').waitFor({state:'visible'});
  await page.locator('#bulk-titles').fill('Original');
  await page.locator('#add-titles').click();
  await page.getByRole('navigation',{name:'工作区'}).getByRole('link',{name:'图片',exact:true}).click();
  await page.locator('#image-workspace').waitFor({state:'visible'});
  const input=page.locator('.image-entry-title-input');
  const link=page.getByRole('navigation',{name:'工作区'}).getByRole('link',{name:'题目',exact:true});
  let release,started;
  const gate=new Promise(resolve=>{release=resolve;});
  const firstStarted=new Promise(resolve=>{started=resolve;});
  let attempt=0;
  await page.route('**/api/questionnaire/projects/browser-title-save',async route=>{
    if(route.request().method()!=='PUT') return route.continue();
    attempt+=1;
    if(attempt===1){
      started();
      await gate;
      return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({error:'test failure'})});
    }
    await route.continue();
  });
  await input.fill('Latest title');
  await link.click();
  await firstStarted;
  assert.equal(new URL(page.url()).pathname,'/images.html');
  release();
  await page.waitForFunction(()=>document.querySelector('#save-status').textContent.includes('test failure')&&!document.querySelector('#image-workspace').inert);
  assert.equal(await input.inputValue(),'Latest title');
  await link.click();
  await page.locator('#editor-workspace').waitFor({state:'visible'});
  const saved=await page.evaluate(async()=> (await (await fetch('/api/questionnaire/projects/browser-title-save')).json()).project.entries[0].title);
  assert.equal(saved,'Latest title');
});

scenario("workspace navigation preserves project identity",async page=>{
  await page.goto(origin+'/index.html?project=browser-navigation');
  await page.locator('#editor-workspace').waitFor({state:'visible'});
  const title=await page.locator('#project-title').inputValue();
  for(const [current,next,label,workspace] of [
    ['index.html','images.html','图片','#image-workspace'],
    ['images.html','poster.html','排行榜海报','#poster-workspace'],
    ['poster.html','postprocess.html','海报后处理','#postprocess-workspace'],
    ['postprocess.html','index.html','题目','#editor-workspace'],
  ]){
    const tabs=page.getByRole('navigation',{name:'工作区'});
    assert.deepEqual(await tabs.getByRole('link').allTextContents(),['题目','图片','排行榜海报','海报后处理']);
    assert.equal(await page.locator('.app-tabs .bgm-tab__item--active').getAttribute('data-project-link'),current);
    await tabs.getByRole('link',{name:label,exact:true}).click();
    await page.locator(workspace).waitFor({state:'visible'});
    const url=new URL(page.url());
    assert.equal(url.pathname,'/'+next);
    assert.equal(url.searchParams.get('project'),'browser-navigation');
    if(next==='images.html') assert.equal(await page.locator('#project-name').textContent(),title||'未命名问卷');
    if(next==='poster.html') assert.ok((await page.locator('#source-project-name').textContent()).includes('所有榜单共用视觉方案库'));
    if(next==='postprocess.html') assert.ok((await page.locator('#postprocess-ranking-source').textContent()).includes('后处理不重新计算榜单'));
    if(next==='index.html') assert.equal(await page.locator('#project-title').inputValue(),title);
  }
});

async function waitPostprocessMode(page,mode){
  await page.waitForFunction(mode=>{
    const button=document.querySelector('[data-postprocess-mode="'+mode+'"]');
    return button?.getAttribute('aria-pressed')==='true'&&!button.disabled&&!document.querySelector('#postprocess-workspace').inert;
  },mode);
}

scenario("poster postprocess shares packaging across modes, updates threshold footnotes, and exports PSD",async page=>{
  await openPoster(page);
  await page.locator('#threshold-up').fill('0.92');
  await page.getByRole('navigation',{name:'工作区'}).getByRole('link',{name:'海报后处理',exact:true}).click();
  await page.locator('#postprocess-workspace').waitFor({state:'visible'});
  await waitPostprocessMode(page,'red');
  assert.match(await page.locator('#postprocess-footnote').inputValue(),/0\.92/);

  await page.locator('#header-bg-hex').fill('#264653');
  const [brandRgb,titleBarRgb]=await page.evaluate(()=>{
    const ctx=document.querySelector('#postprocess-canvas').getContext('2d');
    const brand=ctx.getImageData(120,20,1,1).data;
    const bar=ctx.getImageData(400,20,1,1).data;
    return [[brand[0],brand[1],brand[2]],[bar[0],bar[1],bar[2]]];
  });
  assert.deepEqual(brandRgb,[255,102,113]);
  assert.deepEqual(titleBarRgb,[38,70,83]);

  await page.locator('[data-postprocess-mode="favorite"]').click();
  await waitPostprocessMode(page,'favorite');
  assert.match(await page.locator('#postprocess-footnote').inputValue(),/5~1/);
  await page.locator('#postprocess-footnote').fill('社团喜爱榜独立脚注');

  await page.locator('[data-postprocess-mode="red"]').click();
  await waitPostprocessMode(page,'red');
  assert.match(await page.locator('#postprocess-footnote').inputValue(),/0\.92/);

  await page.locator('[data-postprocess-mode="favorite"]').click();
  await waitPostprocessMode(page,'favorite');
  assert.equal(await page.locator('#postprocess-footnote').inputValue(),'社团喜爱榜独立脚注');
  assert.equal(await page.locator('#header-bg-hex').inputValue(),'#264653');

  // Use real browser-created images and the actual file inputs. Wide background
  // must retain the pixels outside the 1200x1800 viewport in the PSD.
  for(const [id,width,height,color] of [
    ['bg',400,300,'#ebf6ff'],
    ['logo',344,200,'#1450b4'],
    ['decoration',120,120,'#ffd250'],
    ['decoration-tr',80,80,'#e06b58'],
  ]){
    const data=await page.evaluate(({width,height,color})=>{
      const canvas=document.createElement('canvas');
      canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=color;
      ctx.fillRect(10,10,width-10,height-10);
      return canvas.toDataURL('image/png').split(',')[1];
    },{width,height,color});
    await page.locator('#'+id+'-file-input').setInputFiles({name:id+'.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')});
    await page.waitForFunction(id=>document.querySelector('#'+id+'-status').textContent.includes('已载入')&&!document.querySelector('#postprocess-workspace').inert,id);
  }
  const downloadPromise=page.waitForEvent('download');
  await page.locator('#download-postprocess-psd').click();
  const download=await downloadPromise;
  assert.match(download.suggestedFilename(),/\.psd$/);
  const psdBytes=await readFile(await download.path());
  assert.equal(psdBytes.subarray(0,4).toString('ascii'),'8BPS');
  const result=await page.evaluate(async encoded=>{
    const {readPsd}=await import('/src/vendor/ag-psd/ag-psd.mjs');
    const psd=readPsd(Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),{useImageData:true});
    const [bg,ranking,logo,dec,decTr,text]=psd.children;
    const pixel=(layer,x,y)=>Array.from(layer.imageData.data.slice((y*layer.imageData.width+x)*4,(y*layer.imageData.width+x)*4+4));
    return {size:[psd.width,psd.height],layers:psd.children.map(l=>l.name),
      background:[bg.left,bg.top,bg.right,bg.bottom],backgroundWidth:bg.imageData.width,
      titleBar:pixel(ranking,400,20),footer:pixel(ranking,600,1720),
      logoTop:logo.top,logoMask:logo.mask?[logo.mask.left,logo.mask.top,logo.mask.right,logo.mask.bottom]:null,
      logoAlpha:pixel(logo,0,0)[3],decAlpha:pixel(dec,0,0)[3],
      decShadow:Boolean(dec.effects?.dropShadow?.[0]?.enabled),
      decTrShadow:Boolean(decTr.effects?.dropShadow?.[0]?.enabled),
      text:text.text?.text,font:text.text?.style?.font?.name,tracking:text.text?.style?.tracking,
      alignment:text.text?.paragraphStyle?.justification,strokeSize:text.effects?.stroke?.[0]?.size?.value};
  },psdBytes.toString('base64'));
  assert.deepEqual(result.size,[1200,1800]);
  assert.deepEqual(result.layers,['背景','榜单','Logo','前景装饰','右上前景装饰','右下描述文案']);
  assert.deepEqual(result.background,[-600,0,1800,1800]);
  assert.equal(result.backgroundWidth,2400);
  assert.deepEqual(result.titleBar,[38,70,83,255]);
  assert.equal(result.footer[3],0);
  assert.equal(result.logoTop,0);
  assert.deepEqual(result.logoMask,[0,0,344,146]);
  assert.equal(result.logoAlpha,0);
  assert.equal(result.decAlpha,0);
  assert.equal(result.decShadow,true);
  assert.equal(result.decTrShadow,true);
  assert.equal(result.text,'社团喜爱榜独立脚注');
  assert.equal(result.font,'NotoSansSC-Bold');
  assert.equal(result.tracking,100);
  assert.equal(result.alignment,'left');
  assert.equal(result.strokeSize,4);

  // Verify real Chrome renders outer drop shadow halo without triple-compositing translucent pixels.
  const shadowProbe=await page.evaluate(async()=>{
    const {renderPostprocessPreview}=await import('/src/poster/psd-export.js');
    const {createDefaultPostprocess}=await import('/src/poster/postprocess-model.js');
    const makeImg=(rgba)=>{
      const c=document.createElement('canvas');c.width=40;c.height=40;
      const ctx=c.getContext('2d');ctx.fillStyle=rgba;ctx.fillRect(0,0,40,40);
      return c;
    };
    const opaqueImg=makeImg('rgba(255,210,80,1)');
    const semiImg=makeImg('rgba(40,160,220,0.5)');
    const run=(img,shadow)=>{
      const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=1800;
      const cfg=createDefaultPostprocess();
      cfg.decoration={...cfg.decoration,asset:{assetId:'a'.repeat(64)+'.png'},x:60,y:1680,shadow};
      renderPostprocessPreview(canvas,{mode:'midseason-change',items:[]},cfg,{decorationImage:img});
      const ctx=canvas.getContext('2d');
      return {
        haloAlpha:ctx.getImageData(58,1700,1,1).data[3],
        centerAlpha:ctx.getImageData(80,1700,1,1).data[3],
      };
    };
    return {
      opaqueOff:run(opaqueImg,false),
      opaqueOn:run(opaqueImg,true),
      semiOff:run(semiImg,false),
      semiOn:run(semiImg,true),
    };
  });
  assert.equal(shadowProbe.opaqueOff.haloAlpha,0);
  assert.ok(shadowProbe.opaqueOn.haloAlpha>10,'expected visible outer drop-shadow halo in browser canvas: '+JSON.stringify(shadowProbe));
  assert.ok(Math.abs(shadowProbe.semiOff.centerAlpha-128)<=2);
  assert.ok(shadowProbe.semiOn.centerAlpha<210,'semi-transparent interior must not triple-composite: '+JSON.stringify(shadowProbe));

  // Verify 5-board collision check panel renders all 5 boards, detects overlap, and ignores opacity=0.
  await page.locator('#five-ranking-collision-panel > summary').click();
  await page.waitForFunction(()=>document.querySelectorAll('#five-ranking-collision-grid .postprocess-collision-card').length===5);
  await page.locator('#decoration-tr-x').evaluate(e=>{e.value='1020';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.locator('#decoration-tr-y').evaluate(e=>{e.value='140';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.waitForFunction(()=>document.querySelector('#five-ranking-collision-badge').textContent.includes('可能撞字'));
  await page.locator('#decoration-tr-opacity').evaluate(e=>{e.value='0';e.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.waitForFunction(()=>document.querySelector('#five-ranking-collision-badge').textContent==='五榜安全');

  await page.locator('#clear-decoration').click();
  await page.locator('#clear-decoration-tr').click();
  const noDecPromise=page.waitForEvent('download');
  await page.locator('#download-postprocess-psd').click();
  const noDec=await readFile(await (await noDecPromise).path());
  const names=await page.evaluate(async encoded=>{
    const {readPsd}=await import('/src/vendor/ag-psd/ag-psd.mjs');
    return readPsd(Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),{skipLayerImageData:true,skipCompositeImageData:true}).children.map(l=>l.name);
  },noDec.toString('base64'));
  assert.deepEqual(names,['背景','榜单','Logo','右下描述文案']);
});


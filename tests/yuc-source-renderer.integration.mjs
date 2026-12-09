import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renderSourceBatch } from '../scripts/yuc-source-renderer.mjs';
import { exportYucAssets } from '../scripts/yuc-exporter.mjs';

function assertBackground(png, color) {
  const python = process.env.BANGUMI_VOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const result = spawnSync(python,['-c',
    'import sys,io; from PIL import Image; im=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB"); '
    + 'c=tuple(map(int,sys.argv[1:])); colors=im.crop((600,0,im.width,im.height)).getcolors(im.width*im.height); '
    + 'matched=sum(n for n,p in colors if max(abs(a-b) for a,b in zip(p,c))<=1); '
    + 'assert matched>100, (c,matched,sorted(colors,reverse=True)[:8])',
    ...color.map(String)],{input:png,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr || String(result.error || 'CSS background not found'));
}

test('batch renderer uses original style and returns both images, with no browser', async () => {
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  const counts = new Map();
  const server = createServer((req, res) => {
    counts.set(req.url, (counts.get(req.url) || 0) + 1);
    if (req.url === '/style.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end('table{border-collapse:collapse} td{vertical-align:middle} .title_cn_r{font-size:24px;color:white;background:#12ab56}.special .title_cn_r{background:#ab1256}.staff_r,.cast_r{font-size:16px;line-height:18px;vertical-align:top}.link_a_r{width:100px}');
    } else if (req.url === '/visual.gif') {
      res.setHeader('Content-Type', 'image/gif'); res.end(gif);
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const card = (title, platform='', visual='/visual.gif') => '<div style="float:left"><img width="180px" data-src="'+visual+'" referrerpolicy="no-referrer"></div><div><table width="500px"><tr><td colspan="2" rowspan="2"><p class="title_cn_r">'+title+'</p></td><td>type</td></tr><tr><td>tag</td></tr><tr><td class="staff_r" rowspan="2">STAFF<br>A<br>B</td><td class="cast_r" rowspan="2">CAST<br>C<br>D</td><td class="link_a_r">PV</td></tr><tr><td class="link_b_r">'+platform+'</td></tr></table></div>';
  const sourceHtml = '<html lang="zh-CN"><head><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/print.css" media="print"></head><body><article><div class="post-body">'+card('动画甲')+card('未选择','','/unselected.gif')+'</div><div class="special">'+card('动画乙','Platform')+'</div></article></body></html>';
  let batch;
  try {
    batch = await renderSourceBatch({sourceUrl:url,sourceHtml,entries:[{index:0,match:{title:'动画甲'}},{index:1,match:{title:'动画乙'}},{index:2,match:{title:'不存在'}}]});
    for (const index of [0,1]) {
      const result = await batch.get(index);
      assert.deepEqual(result.visual, gif);
      assert.equal(result.card.subarray(1,4).toString(), 'PNG');
      assert.ok(Math.abs(result.card.readUInt32BE(16) - 2267) <= 1);
      assertBackground(result.card,index===0?[18,171,86]:[171,18,86]);
    }
    await assert.rejects(batch.get(2), /无法唯一定位/);
    assert.equal(counts.get('/visual.gif'), 1);
    assert.equal(counts.get('/style.css'), 1);
    assert.equal(counts.get('/print.css'), undefined);
    assert.equal(counts.get('/unselected.gif'), undefined);
  } finally {
    if(batch) await batch.cleanup();
    await new Promise(resolve => server.close(resolve));
  }
});

test('first group is delivered before the next group finishes downloading', async () => {
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  let release;
  const gate = new Promise(resolve => { release=resolve; });
  let lateStarted = false;
  const server=createServer(async(req,res)=>{
    if(req.url==='/late.gif'){lateStarted=true; await gate;}
    res.setHeader('Content-Type','image/gif');res.end(gif);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/';
  const cards=Array.from({length:7},(_,i)=>'<div style="float:left"><img width="180px" data-src="'+(i===6?'/late.gif':'/early.gif')+'"></div><div><table width="500px"><tr><td><p class="title_cn_r">Card '+i+'</p></td></tr></table></div>');
  let batch;
  try {
    batch=await renderSourceBatch({sourceUrl:url,sourceHtml:'<html><body><article>'+cards.join('')+'</article></body></html>',entries:cards.map((_,index)=>({index,match:{title:'Card '+index}}))});
    const first=await batch.get(0);
    assert.deepEqual(first.visual,gif);
    assert.ok(first.card.length>0);
    // If rendering were still waiting for the complete batch, this gate would
    // time out and the final card could not succeed.
    release();
    assert.deepEqual((await batch.get(6)).visual,gif);
    assert.equal(lateStarted,true);
  }finally{
    release();
    if(batch)await batch.cleanup();
    await new Promise(resolve=>server.close(resolve));
  }
});

test('completed results survive a worker crash; pending entries report errors', async () => {
  const dir=await mkdtemp(path.join(os.tmpdir(),'yuc-crash-test-'));
  const script=path.join(dir,'worker.py');
  await writeFile(script, [
    'import json, pathlib, sys, os',
    'request=json.loads(sys.stdin.buffer.read())',
    'out=pathlib.Path(request["outputDirectory"])',
    '(out/"0.visual").write_bytes(b"visual")',
    '(out/"0.png").write_bytes(b"card")',
    '(out/"0.tmp").write_text(json.dumps({"index":0,"status":"ok","contentType":"image/png"}), encoding="utf-8")',
    '(out/"0.tmp").replace(out/"0.json")',
    'sys.stderr.write("simulated worker crash\\n")',
    'sys.stderr.flush()',
    'os._exit(3)',
  ].join('\n'),'utf8');
  let batch;
  try {
    batch=await renderSourceBatch({sourceUrl:'https://yuc.wiki/',sourceHtml:'',entries:[0,1].map(index=>({index,match:{title:'Card '+index}})),workerScript:script});
    assert.equal((await batch.get(0)).card.toString(),'card');
    await assert.rejects(batch.get(1),/simulated worker crash/);
    assert.equal((await batch.get(0)).visual.toString(),'visual');
  }finally{
    if(batch)await batch.cleanup();
    await rm(dir,{recursive:true,force:true});
  }
});

test('HTTP stylesheet and visual are both fetched again across imports', async () => {
  const directory=await mkdtemp(path.join(os.tmpdir(),'yuc-public-cache-'));
  const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
  const counts=new Map();
  const server=createServer((req,res)=>{
    counts.set(req.url,(counts.get(req.url)||0)+1);
    if(req.url==='/style.css'){
      res.setHeader('Content-Type','text/css');
      res.setHeader('Cache-Control','public, max-age=3600');
      res.end('td { color: #000 }');
    }else{
      res.setHeader('Content-Type','image/gif');res.end(gif);
    }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/';
  const sourceHtml='<html><head><link rel="stylesheet" href="/style.css"></head><body><div><div style="float:left"><img width="180px" data-src="/visual.gif"></div><div><table width="500px"><tr><td><p class="title_cn_r">Card</p></td></tr></table></div></div></body></html>';
  try {
    let previous;
    for(let i=0;i<2;i++){
      const batch=await renderSourceBatch({sourceUrl:url,sourceHtml,publicCacheDirectory:directory,entries:[{index:0,match:{title:'Card'}}]});
      try{
        const result=await batch.get(0);
        assert.deepEqual(result.visual,gif);
        if(previous)assert.deepEqual(result.card,previous);
        previous=result.card;
      }finally{await batch.cleanup();}
    }
    assert.equal(counts.get('/style.css'),2);
    assert.equal(counts.get('/visual.gif'),2);
  }finally{
    await new Promise(resolve=>server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  }
});


test('missing required stylesheet retries then fails rather than exporting an unstyled card', async () => {
  let attempts=0, visualRequests=0;
  const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
  const server=createServer((req,res)=>{
    if(req.url==='/style.css'){attempts++;res.writeHead(503);res.end('unavailable');}
    else{visualRequests++;res.setHeader('Content-Type','image/gif');res.end(gif);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/';
  const sourceHtml='<html><head><link rel="stylesheet" href="/style.css"></head><body><div><div><img width="180" src="/visual.gif"></div><div><table width="500"><tr><td><p class="title_cn_r">Card</p></td></tr></table></div></div></body></html>';
  let batch;
  try{
    batch=await renderSourceBatch({sourceUrl:url,sourceHtml,entries:[{index:0,match:{title:'Card'}}]});
    await assert.rejects(batch.get(0),/必需样式表加载失败/);
    assert.equal(attempts,2);
    assert.equal(visualRequests,0);
  }finally{
    if(batch)await batch.cleanup();
    await new Promise(resolve=>server.close(resolve));
  }
});

test('redirected image reports final URL without caching the visual',async()=>{
  const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
  const server=createServer((req,res)=>{
    if(req.url==='/visual'){res.writeHead(302,{Location:'/actual.gif'});res.end('redirect');}
    else{res.setHeader('Content-Type','image/gif');res.end(gif);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+'/';
  let batch;
  try{
    batch=await renderSourceBatch({sourceUrl:url,sourceHtml:'<html><body><article><div><img width="180" src="/visual"></div><div><table width="500"><tr><td><p class="title_cn_r">Card</p></td></tr></table></div></article></body></html>',entries:[{index:0,match:{title:'Card'}}]});
    const result=await batch.get(0);
    assert.equal(result.visualUrl,url+'actual.gif');
    assert.deepEqual(result.visual,gif);
  }finally{
    if(batch)await batch.cleanup();
    await new Promise(resolve=>server.close(resolve));
  }
});

test('exporter uses source rendering without backend selection', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(),'yuc-default-export-'));
  const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
  const server = createServer((req,res) => {
    if (req.url === '/visual.gif') {
      res.setHeader('Content-Type','image/gif');
      res.end(gif);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url = 'http://127.0.0.1:'+server.address().port+'/';
  const sourceUrl = 'https://yuc.wiki/202607/';
  const sourceHtml = '<html><body><article><!--#B1--><div style="float:left"><img width="180px" data-src="/visual.gif"></div><div><table width="500px"><tr><td><p class="title_cn_r">Card</p></td></tr></table></div></article></body></html>';
  const events = [];
  // Only the initial catalog fetch is mocked; the real Python worker downloads
  // the fixture image and renders the card through the normal exporter.
  t.mock.method(globalThis,'fetch',async requested=>{
    assert.equal(String(requested),sourceUrl);
    return {ok:true,url,text:async()=>sourceHtml};
  });
  try {
    const result = await exportYucAssets({rootDirectory:directory,sourceUrl,
      entries:[{entryId:'selected',title:'Card'},{entryId:'missing',title:'Absent'}],
      onProgress:async event=>events.push(event)});
    assert.deepEqual(result.results.map(item=>item.status),['ok','not-found']);
    const selected = result.results[0];
    assert.deepEqual(await readFile(path.join(result.outputDirectory,selected.visual.filename)),gif);
    const png = await readFile(path.join(result.outputDirectory,selected.infoCard.filename));
    assert.equal(png.subarray(1,4).toString(),'PNG');
    assert.ok(Math.abs(png.readUInt32BE(16)-2267)<=1);
    const credit = await readFile(path.join(result.outputDirectory,'01-Card-来源.txt'),'utf8');
    assert.match(credit,/長門有C/);
    assert.ok(credit.includes(sourceUrl));
    assert.match(credit,/CC BY-NC-SA/);
    assert.deepEqual(events.filter(event=>event.type==='entry-result').map(event=>event.result),result.results);
  } finally {
    await new Promise(resolve=>server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  }
});

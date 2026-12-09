import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { startServer } from '../scripts/serve.mjs';
import { parseYucCatalog } from '../scripts/yuc-exporter.mjs';
import { readYucImportEvents } from '../src/yuc-import.js';

const [season='202607', mode='sample', backend='chromium'] = process.argv.slice(2);
assert.ok(['sample','all'].includes(mode));
assert.ok(['chromium','weasyprint'].includes(backend));
process.env.BANGUMI_VOTE_YUC_RENDERER=backend;
const sourceUrl='https://yuc.wiki/'+season+'/';
const catalogResponse=await fetch(sourceUrl,{signal:AbortSignal.timeout(30000)});
assert.ok(catalogResponse.ok);
const catalog=parseYucCatalog(await catalogResponse.text());
const picks=mode==='all'?catalog:catalog.filter((_,i)=>[0,3,12,19,39,61].includes(i));
const entries=picks.map(({title},i)=>({entryId:'benchmark-'+i,title}));
assert.ok(entries.length);
const directory=await mkdtemp(path.join(os.tmpdir(),'yuc-benchmark-'));
const server=startServer({rootDirectory:directory,port:0});
const report={platform:process.platform,season,mode,backend,requested:entries.length,titles:entries.map(e=>e.title),success:0};
try {
  if(!server.listening) await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/yuc/import-stream';
  const started=performance.now();
  const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sourceUrl,entries}),signal:AbortSignal.timeout(360000)});
  let completed;
  await readYucImportEvents(response,async event=>{
    if(event.type==='error') throw new Error(event.message);
    if(event.type==='entry-result'&&event.result.status==='ok'){
      report.success++;
      report.firstResultSeconds??=(performance.now()-started)/1000;
    }
    if(event.type==='complete') completed=event.result;
  });
  report.totalSeconds=(performance.now()-started)/1000;
  assert.ok(completed);
  assert.equal(completed.results.length,entries.length);
  const errors=[];
  for(const result of completed.results){
    if(result.status!=='ok'){errors.push({title:result.requestedTitle,status:result.status,message:result.message});continue;}
    const visual=await readFile(path.join(directory,'exports',season,result.visual.filename));
    const card=await readFile(path.join(directory,'exports',season,result.infoCard.filename));
    assert.ok(visual.length);
    assert.equal(card.subarray(1,4).toString(),'PNG');
    assert.ok(Math.abs(card.readUInt32BE(16)-2267)<=2);
  }
  report.errors=errors;
  assert.equal(report.success,entries.length,'incomplete export');
  report.valid=true;
}catch(error){
  report.valid=false;
  report.error=String(error);
  process.exitCode=1;
}finally{
  await mkdir('benchmark-results',{recursive:true});
  await writeFile('benchmark-results/'+season+'-'+mode+'-'+backend+'.json',JSON.stringify(report,null,2));
  console.log('BENCHMARK',JSON.stringify({...report,titles:undefined}));
  await new Promise(resolve=>server.close(resolve));
  await rm(directory,{recursive:true,force:true});
}

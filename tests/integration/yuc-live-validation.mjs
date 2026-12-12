// Live end-to-end validation, deliberately separate from offline unit tests.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { readYucImportEvents } from '../../web/src/images/yuc-stream.js';

const [season = '202607', mode = 'all'] = process.argv.slice(2);
assert.match(season, /^20\d{4}$/);
assert.ok(['all', 'sample'].includes(mode));
const sourceUrl = 'https://yuc.wiki/' + season + '/';
const python = process.env.BANGUMI_VOTE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const source = spawnSync(python, ['-X','utf8','-c',
  'import sys,json,contextlib,requests\n'
  + 'sys.path.insert(0,"server")\n'
  + 'with contextlib.redirect_stdout(sys.stderr):\n'
  + ' from yuc.renderer import parse_source,UA\n'
  + ' u=sys.argv[1]; r=requests.get(u,headers={"User-Agent":UA},timeout=30); r.raise_for_status()\n'
  + ' catalog=[{"title":c.title} for c in parse_source(r.text,r.url)[1]]\n'
  + 'print(json.dumps(catalog,ensure_ascii=False))',
  sourceUrl], {encoding:'utf8',timeout:45000});
assert.equal(source.status,0,source.stderr || String(source.error || 'catalog read failed'));
const catalog = JSON.parse(source.stdout);
assert.ok(catalog.length > 0, 'empty live catalog');
const picks = mode === 'all' ? catalog : catalog.filter((_, i) => [0, 3, 12, 19, 39, 61].includes(i));
const entries = picks.map(({title}, i) => ({entryId: 'validation-' + i, title}));
const missing = {entryId: 'validation-missing', title: 'UNMATCHABLE-YUC-VALIDATION-7A9E'};
const requested = [...entries, missing];
const rootDirectory = process.cwd();
const server = spawn(python,['-X','utf8','server/app.py','--no-browser','--port','0'],
  {cwd:rootDirectory,stdio:['ignore','pipe','inherit']});
const originReady = new Promise((resolve,reject) => {
  let output = '';
  const timer = setTimeout(()=>reject(new Error('Python server did not start')),30000);
  server.stdout.on('data',chunk=>{
    output += chunk.toString('utf8');
    const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
    if(match){clearTimeout(timer);resolve(match[0]);}
  });
  server.once('error',error=>{clearTimeout(timer);reject(error);});
  server.once('exit',code=>{clearTimeout(timer);reject(new Error('Python server exited '+code));});
});
const events = [];
let firstResultMs = null;
let completed;
const start = performance.now();
const report = {season, mode, platform: process.platform, requested: entries.length, catalogSize: catalog.length};
try {
  const origin = await originReady;
  const res = await fetch(origin + '/api/yuc/import-stream', {
    method: 'POST', headers: {'content-type':'application/json'},
    body: JSON.stringify({sourceUrl,projectId:'validation-'+season, entries: requested}), signal: AbortSignal.timeout(360000),
  });
  await readYucImportEvents(res, async event => {
    events.push(event);
    if (event.type === 'error') throw new Error(event.message);
    if (event.type === 'entry-result' && event.result.status === 'ok' && firstResultMs === null)
      firstResultMs = performance.now() - start;
    if (event.type === 'complete') completed = event.result;
  });
  report.importSeconds = (performance.now() - start) / 1000;
  report.firstResultSeconds = firstResultMs === null ? null : firstResultMs / 1000;
  assert.ok(completed, 'missing completion event');
  report.results = completed.results;
  assert.equal(events[0]?.type, 'catalog');
  assert.equal(events.at(-1)?.type, 'complete');
  assert.deepEqual(completed.results.map(r=>r.entryId), requested.map(r=>r.entryId));
  assert.deepEqual(events.filter(e=>e.type==='entry-start').map(e=>e.entryId), requested.map(r=>r.entryId));
  assert.deepEqual(events.filter(e=>e.type==='entry-result').map(e=>e.result), completed.results);
  assert.equal(completed.results.at(-1).status, 'not-found');
  for (const result of completed.results.slice(0,-1)) {
    if(result.status !== 'ok') {
      console.error('IMPORT_FAILURE', result.requestedTitle, result.message || result.status);
      continue;
    }
    assert.equal(result.matchedTitle, result.requestedTitle);
    for (const asset of [result.infoCard, result.visual]) {
      const file = await readFile(path.join(rootDirectory,asset.relativePath));
      assert.ok(file.length > 0, asset.filename);
      const served = await fetch(origin + asset.url);
      assert.ok(served.ok, asset.url);
      assert.deepEqual(Buffer.from(await served.arrayBuffer()), file, asset.filename);
      if (asset === result.infoCard) {
        assert.equal(file.subarray(1,4).toString(),'PNG');
        assert.ok(Math.abs(file.readUInt32BE(16)-2267)<=2, asset.filename+' width');
        assert.ok(file.readUInt32BE(20)>0, asset.filename+' height');
      }
    }
  }
  const projectId='validation-'+season;
  const projectUrl=origin+'/api/questionnaire/projects/'+projectId;
  const previous=await (await fetch(projectUrl)).json();
  const saved=await fetch(projectUrl,{
    method:'PUT',headers:{'content-type':'application/json'},
    body:JSON.stringify({revision:previous.revision,project:{id:projectId,entries:completed.results
      .filter(r=>r.status==='ok').map(r=>({id:r.entryId,title:r.matchedTitle,
        visualAssetId:r.visual.id,infoCardAssetId:r.infoCard.id,selectedAssetId:r.infoCard.id}))}}),
  });
  assert.ok(saved.ok,await saved.text());
  report.success = completed.results.filter(r=>r.status==='ok').length;
  assert.equal(report.success, entries.length, 'not all selected cards exported');
  if (mode === 'all' && entries.length > 24) {
    assert.ok(report.firstResultSeconds < report.importSeconds - 0.5, 'first result must precede batch completion');
  }
} finally {
  await mkdir('validation-results',{recursive:true});
  await writeFile(path.join('validation-results',season+'.json'),JSON.stringify(report,null,2));
  console.log('VALIDATION',JSON.stringify({...report,results:undefined}));
  if(server.exitCode===null && server.pid){const done=once(server,'exit');server.kill();await done;}
}

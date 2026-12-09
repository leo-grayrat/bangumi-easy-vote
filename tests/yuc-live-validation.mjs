// Live end-to-end validation, deliberately separate from offline unit tests.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { startServer } from '../scripts/serve.mjs';
import { parseYucCatalog } from '../scripts/yuc-exporter.mjs';
import { readYucImportEvents } from '../src/yuc-import.js';

const [season = '202607', mode = 'all'] = process.argv.slice(2);
assert.match(season, /^20\d{4}$/);
assert.ok(['all', 'sample'].includes(mode));
assert.equal(process.env.BANGUMI_VOTE_YUC_RENDERER, 'weasyprint');
const sourceUrl = 'https://yuc.wiki/' + season + '/';
const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(30000) });
assert.ok(response.ok, 'Live YUC catalog HTTP ' + response.status);
const catalog = parseYucCatalog(await response.text());
assert.ok(catalog.length > 0, 'empty live catalog');
const picks = mode === 'all' ? catalog : catalog.filter((_, i) => [0, 3, 12, 19, 39, 61].includes(i));
const entries = picks.map(({title}, i) => ({entryId: 'validation-' + i, title}));
const missing = {entryId: 'validation-missing', title: 'UNMATCHABLE-YUC-VALIDATION-7A9E'};
const requested = [...entries, missing];
const rootDirectory = process.cwd();
const server = startServer({rootDirectory, port: 0});
const events = [];
let firstResultMs = null;
let completed;
const start = performance.now();
const report = {season, mode, platform: process.platform, requested: entries.length, catalogSize: catalog.length};
try {
  if (!server.listening) await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const res = await fetch(origin + '/api/yuc/import-stream', {
    method: 'POST', headers: {'content-type':'application/json'},
    body: JSON.stringify({sourceUrl, entries: requested}), signal: AbortSignal.timeout(360000),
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
      const file = await readFile(path.join(rootDirectory,'exports',season,asset.filename));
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
  report.success = completed.results.filter(r=>r.status==='ok').length;
  assert.equal(report.success, entries.length, 'not all selected cards exported');
  if (mode === 'all' && entries.length > 24) {
    assert.ok(report.firstResultSeconds < report.importSeconds - 0.5, 'first result must precede batch completion');
  }
} finally {
  await mkdir('validation-results',{recursive:true});
  await writeFile(path.join('validation-results',season+'.json'),JSON.stringify(report,null,2));
  console.log('VALIDATION',JSON.stringify({...report,results:undefined}));
  await new Promise(resolve=>server.close(resolve));
}

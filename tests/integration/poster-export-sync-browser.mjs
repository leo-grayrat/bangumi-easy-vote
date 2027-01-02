import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inflateRawSync} from 'node:zlib';
import {chromium} from 'playwright-core';
import {POSTER_MODES, posterDisplayRows} from '../../web/src/poster/model.js';

const root = await mkdtemp(path.join(tmpdir(), 'easy-vote-export-sync-'));
const source = fileURLToPath(new URL('../../', import.meta.url));
let server;
let browser;
let origin;

before(async () => {
  await cp(path.join(source, 'web'), path.join(root, 'web'), {recursive: true});
  server = spawn('python', ['-X', 'utf8', path.join(source, 'server/app.py'), '--root', root, '--port', '0', '--no-browser'], {stdio: ['ignore', 'pipe', 'pipe']});
  origin = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Server startup timeout: ' + output)), 30000);
    const onData = (chunk) => {
      output += chunk.toString();
      const match = output.match(/127\.0\.0\.1:(\d+)\//);
      if (match) { clearTimeout(timer); resolve('http://127.0.0.1:' + match[1]); }
    };
    server.stdout.on('data', onData);
    server.stderr.on('data', onData);
    server.once('error', (err) => { clearTimeout(timer); reject(err); });
    server.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited ${code}: ${output}`)); });
  });
  browser = await chromium.launch({channel: 'chrome', headless: true, args: ['--no-sandbox']});
});

after(async () => {
  await browser?.close();
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const done = once(server, 'exit');
    server.kill();
    await done;
  }
  await rm(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 50});
});

function scenario(name, run) {
  test(name, async () => {
    for (const entry of ['poster-projects', 'poster-visuals.json', 'poster-assets']) {
      await rm(path.join(root, '.local', entry), {recursive: true, force: true, maxRetries: 10, retryDelay: 50});
    }
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, acceptDownloads: true});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    try {
      await run(page, context);
      assert.deepEqual(errors, []);
    } finally {
      await page.unrouteAll({behavior: 'ignoreErrors'}).catch(() => {});
      await context.close();
    }
  });
}

const diskPath = (mode) => path.join(root, '.local', 'poster-projects', `${mode}.json`);

async function readDiskProject(mode) {
  try { return JSON.parse(await readFile(diskPath(mode), 'utf8')); }
  catch (err) { if (err?.code === 'ENOENT') return null; throw err; }
}

async function waitForDiskProject(mode, predicate = Boolean, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await readDiskProject(mode);
    if (last && predicate(last)) return last;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for ${mode}.json; last=${JSON.stringify(last)?.slice(0, 300)}`);
}

async function openPoster(page, scope = '') {
  await page.goto(origin + '/poster.html' + (scope ? '?project=' + scope : ''));
  await page.locator('#poster-workspace').waitFor({state: 'visible'});
}

async function switchModeAndWait(page, mode) {
  await page.locator(`#load-${mode}-sample`).click();
  await page.waitForFunction((m) => {
    const btn = document.querySelector(`[data-poster-mode="${m}"]`);
    return btn?.getAttribute('aria-pressed') === 'true' && !btn.disabled && !document.querySelector('#poster-workspace')?.inert;
  }, mode);
  await waitForDiskProject(mode, (p) => p.mode === mode);
}

async function decodePngMeta(page, buf) {
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  return page.evaluate(async (b64) => {
    const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
    const ctx = Object.assign(document.createElement('canvas'), {width: bm.width, height: bm.height}).getContext('2d');
    ctx.drawImage(bm, 0, 0);
    return {width: bm.width, height: bm.height, blankAlpha: ctx.getImageData(0, bm.height - 1, 1, 1).data[3], headerAlpha: ctx.getImageData(10, 10, 1, 1).data[3]};
  }, buf.toString('base64'));
}

function parseZipEntries(buf) {
  assert.ok(buf.length >= 22 && buf.readUInt32LE(0) === 0x04034b50);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0);
  const total = buf.readUInt16LE(eocd + 10);
  let cur = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < total; i += 1) {
    assert.equal(buf.readUInt32LE(cur), 0x02014b50);
    const [method, comp, uncomp, nameLen, local] = [buf.readUInt16LE(cur + 10), buf.readUInt32LE(cur + 20), buf.readUInt32LE(cur + 24), buf.readUInt16LE(cur + 28), buf.readUInt32LE(cur + 42)];
    const name = buf.subarray(cur + 46, cur + 46 + nameLen).toString('utf8');
    cur += 46 + nameLen + buf.readUInt16LE(cur + 30) + buf.readUInt16LE(cur + 32);
    if (name.endsWith('/')) continue;
    assert.equal(buf.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + comp);
    const data = method === 0 ? Buffer.from(raw) : inflateRawSync(raw);
    assert.equal(data.length, uncomp);
    entries.set(name, data);
  }
  return entries;
}

async function pngMismatchAgainstProject(page, pngBuffer, rawProject) {
  return page.evaluate(async ({b64, project}) => {
    const {renderPoster} = await import('/src/poster/renderer.js');
    const {loadTrendIcons} = await import('/src/poster/assets.js');
    const {materializePosterProject, normalizePosterProject, normalizePosterVisual, normalizePosterWorkspace} = await import('/src/poster/model.js');
    const {posterAssetUrl} = await import('/src/poster/persistence.js');
    const trendIcons = await loadTrendIcons();
    const visuals = ((await (await fetch('/api/poster/visuals')).json()).visuals || []).map(normalizePosterVisual);
    const byId = new Map(visuals.map((v) => [v.visualId, v]));
    const mat = project.items.some((it) => it.visualId && !it.imageAsset)
      ? materializePosterProject(normalizePosterWorkspace(project), visuals)
      : normalizePosterProject(project);
    const images = new Map();
    for (const item of mat.items) {
      const asset = item.imageAsset || byId.get(item.visualId)?.asset;
      if (!asset) continue;
      const img = Object.assign(new Image(), {src: posterAssetUrl(asset)});
      await img.decode();
      images.set(item.id, img);
    }
    const expCanvas = Object.assign(document.createElement('canvas'), {width: 1200, height: 1800});
    renderPoster(expCanvas, mat, {trendIcons, images});
    const exp = expCanvas.getContext('2d').getImageData(0, 0, 1200, 1800).data;
    const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
    const actCanvas = Object.assign(document.createElement('canvas'), {width: bm.width, height: bm.height});
    actCanvas.getContext('2d').drawImage(bm, 0, 0);
    const act = actCanvas.getContext('2d').getImageData(0, 0, bm.width, bm.height).data;
    let diff = 0;
    for (let i = 0; i < exp.length; i += 4) {
      if (Math.abs(exp[i] - act[i]) > 2 || Math.abs(exp[i + 1] - act[i + 1]) > 2
          || Math.abs(exp[i + 2] - act[i + 2]) > 2 || Math.abs(exp[i + 3] - act[i + 3]) > 2) diff += 1;
    }
    return diff / (exp.length / 4);
  }, {b64: pngBuffer.toString('base64'), project: rawProject});
}

scenario('PNG export waits for disk PUT, persists final order and lastExported, and survives reload', async (page) => {
  await openPoster(page, 'export-sync-flush');
  await switchModeAndWait(page, 'controversy');

  const secondCard = page.locator('.poster-entry-card').nth(1);
  const promotedTitle = await secondCard.locator('label', {hasText: /^标题/}).locator('input').inputValue();
  await page.locator('#poster-subtitle').fill('OCTOBER MIDSEASON CONTROVERSY');
  await page.locator('#threshold-down').fill('-0.35');
  await page.locator('#threshold-up').fill('0.8');
  await waitForDiskProject('controversy', (p) => p.thresholds?.controversyUp === 0.8);

  const putLog = [];
  const downloads = [];
  let holdSaves = true;
  let releaseGate;
  const gate = new Promise((r) => { releaseGate = r; });
  let notifyFirstPut;
  const firstPutStarted = new Promise((r) => { notifyFirstPut = r; });

  page.on('download', (download) => downloads.push({download, at: Date.now()}));
  await page.route('**/api/poster/state**', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const entry = {finishedAt: 0};
    putLog.push(entry);
    if (putLog.length === 1) notifyFirstPut();
    if (holdSaves) await gate;
    const response = await route.fetch();
    entry.finishedAt = Date.now();
    await route.fulfill({response});
  });

  try {
    await page.locator('#poster-title').fill('10月新番中期争议度（终稿）');
    await secondCard.locator('label', {hasText: '社内 SD'}).locator('input').fill('4.85');
    await page.locator('#download-poster').click();

    await Promise.race([firstPutStarted, new Promise((_, rej) => setTimeout(() => rej(new Error('Expected PUT')), 4000))]);
    await page.waitForTimeout(350);
    assert.equal(downloads.length, 0, 'PNG download must wait until disk PUT finishes');

    holdSaves = false;
    releaseGate();
    const deadline = Date.now() + 8000;
    while (downloads.length === 0 && Date.now() < deadline) await page.waitForTimeout(40);
    assert.equal(downloads.length, 1);
    assert.ok(putLog[0].finishedAt > 0 && downloads[0].at >= putLog[0].finishedAt);
    assert.deepEqual(await decodePngMeta(page, await readFile(await downloads[0].download.path())), {width: 1200, height: 1800, blankAlpha: 0, headerAlpha: 255});
    await page.waitForTimeout(350);
    assert.equal(putLog.length, 1, 'Normal PNG export must cancel pending debounce and issue exactly 1 PUT');
  } finally {
    holdSaves = false;
    releaseGate();
    await page.unroute('**/api/poster/state**');
  }

  const disk = await readDiskProject('controversy');
  assert.equal(disk.title, '10月新番中期争议度（终稿）');
  assert.equal(posterDisplayRows(disk.items, 'controversy')[0].item.title, promotedTitle);
  assert.equal(disk.lastExported?.title, '10月新番中期争议度（终稿）');
  assert.equal(disk.lastExported?.thresholds?.controversyUp, 0.8);
  assert.ok(Number.isFinite(Date.parse(disk.lastExported?.exportedAt)));

  await page.reload();
  await page.locator('#poster-workspace').waitFor({state: 'visible'});
  assert.equal(await page.locator('#poster-title').inputValue(), '10月新番中期争议度（终稿）');
  assert.equal(await page.locator('#poster-export-status').getAttribute('data-export-state'), 'synced');
});

scenario('editing title during in-flight PNG PUT renders frozen candidate PNG and preserves snapshot divergence', async (page) => {
  await openPoster(page, 'export-frozen-candidate');
  await waitForDiskProject('red', (p) => p.mode === 'red');

  let holdFirstPut = true;
  let releaseFirstPut;
  const gate = new Promise((r) => { releaseFirstPut = r; });
  let notifyFirstPut;
  const firstPutStarted = new Promise((r) => { notifyFirstPut = r; });
  let putIndex = 0;
  await page.route('**/api/poster/state**', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    if (++putIndex === 1) { notifyFirstPut(); if (holdFirstPut) await gate; }
    await route.continue();
  });

  try {
    await page.locator('#poster-title').fill('冻结导出标题A');
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#download-poster').click();
    await firstPutStarted;

    // Mutate title while the export PUT is still pending.
    await page.locator('#poster-title').fill('保存期间修改标题B');
    await page.waitForTimeout(260);
    holdFirstPut = false;
    releaseFirstPut();

    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), '冻结导出标题A.png');
    const pngBytes = await readFile(await download.path());
    const finalDisk = await waitForDiskProject('red', (p) => p.title === '保存期间修改标题B');
    assert.equal(finalDisk.lastExported?.title, '冻结导出标题A');
    assert.equal(await page.locator('#poster-export-status').getAttribute('data-export-state'), 'diverged');

    const mismatchA = await pngMismatchAgainstProject(page, pngBytes, {...finalDisk, title: '冻结导出标题A'});
    const mismatchB = await pngMismatchAgainstProject(page, pngBytes, finalDisk);
    assert.ok(mismatchA < 0.002, `PNG must match frozen title A (mismatch=${mismatchA})`);
    assert.ok(mismatchB > mismatchA, `PNG must not match mutated title B (A=${mismatchA}, B=${mismatchB})`);
  } finally {
    holdFirstPut = false;
    releaseFirstPut();
    await page.unroute('**/api/poster/state**');
  }
});

scenario('visibilitychange during in-flight PNG PUT waits for full export commit without overwriting lastExported', async (page) => {
  await openPoster(page, 'export-visibility-race');
  await waitForDiskProject('red', (p) => p.mode === 'red');

  let releasePut;
  const gate = new Promise((r) => { releasePut = r; });
  let notifyPut;
  const putStarted = new Promise((r) => { notifyPut = r; });
  let putCount = 0;
  await page.route('**/api/poster/state**', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    if (++putCount === 1) { notifyPut(); await gate; }
    await route.continue();
  });

  try {
    await page.locator('#poster-title').fill('切标签页并发导出标题');
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#download-poster').click();
    await putStarted;

    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => 'hidden'});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForTimeout(100);
    releasePut();
    await (await downloadPromise).path();
    await page.waitForTimeout(350);

    assert.equal(putCount, 1, 'visibilitychange flush must await full export commit and not send a stale PUT');
    assert.equal((await readDiskProject('red')).lastExported?.title, '切标签页并发导出标题');
    assert.equal(await page.locator('#poster-export-status').getAttribute('data-export-state'), 'synced');
  } finally {
    releasePut();
    await page.unroute('**/api/poster/state**');
  }
});

scenario('PNG encoding null and disk write failures preserve previous lastExported without corrupting state', async (page) => {
  await openPoster(page, 'export-rollback-png');
  await waitForDiskProject('red', (p) => p.mode === 'red');

  await page.locator('#poster-title').fill('上次成功导出标题');
  const [okPng] = await Promise.all([page.waitForEvent('download'), page.locator('#download-poster').click()]);
  await okPng.path();
  const baseline = await waitForDiskProject('red', (p) => p.lastExported?.title === '上次成功导出标题');

  // 1. canvas.toBlob returns null: abort before disk PUT and keep previous lastExported.
  let putCount = 0;
  const countPuts = async (route) => { if (route.request().method() === 'PUT') putCount += 1; await route.continue(); };
  await page.route('**/api/poster/state**', countPuts);
  await page.evaluate(() => { window.__origToBlob = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = (cb) => cb(null); });

  const downloads = [];
  page.on('download', (d) => downloads.push(d));
  await page.locator('#poster-title').fill('编码失败的新标题');
  await page.locator('#download-poster').click();
  await page.waitForTimeout(350);

  assert.equal(putCount, 0, 'Null PNG blob must abort before disk PUT');
  assert.equal(downloads.length, 0);
  assert.match(await page.locator('#poster-output-message').textContent(), /未能生成 PNG/);
  assert.equal(await page.locator('#poster-export-status').getAttribute('data-export-state'), 'diverged');
  assert.equal((await readDiskProject('red')).lastExported?.exportedAt, baseline.lastExported.exportedAt);

  // 2. Restore toBlob, simulate HTTP 400 disk failure on export, then verify recovery keeps baseline snapshot.
  await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = window.__origToBlob; });
  await page.unroute('**/api/poster/state**', countPuts);

  putCount = 0;
  const failPut = async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    putCount += 1;
    await route.fulfill({status: 400, contentType: 'application/json', body: JSON.stringify({error: '模拟写盘失败'})});
  };
  await page.route('**/api/poster/state**', failPut);
  await page.locator('#download-poster').click();
  await page.waitForTimeout(350);
  assert.equal(putCount, 1);
  assert.equal(downloads.length, 0);
  assert.match(await page.locator('#poster-output-message').textContent(), /模拟写盘失败/);

  await page.unroute('**/api/poster/state**', failPut);
  await page.locator('#poster-subtitle').fill('RECOVERED SUBTITLE');
  const recovered = await waitForDiskProject('red', (p) => p.subtitle === 'RECOVERED SUBTITLE');
  assert.equal(recovered.lastExported?.title, '上次成功导出标题');
  assert.equal(recovered.lastExported?.exportedAt, baseline.lastExported.exportedAt);
});

scenario('export status badge tracks synced/diverged across reload and legacy archives upgrade cleanly', async (page) => {
  await mkdir(path.join(root, '.local', 'poster-projects'), {recursive: true});
  await writeFile(diskPath('black'), JSON.stringify({
    version: 1, mode: 'black', title: '旧版黑榜存档', subtitle: 'LEGACY BLACK',
    thresholds: {scoreBgmDown: -0.2, scoreBgmUp: 0.65},
    style: {headerLineGap: 22, deltaMinusYOffset: 5},
    items: [{id: 'blk-1', title: '旧版黑榜第一', score: 4.1, voters: 18, bgmScore: 5.5}],
  }, null, 2), 'utf8');

  await openPoster(page, 'export-status-legacy');
  await switchModeAndWait(page, 'black');
  assert.equal(await page.locator('#poster-export-status').getAttribute('data-export-state'), 'none');

  const [png1] = await Promise.all([page.waitForEvent('download'), page.locator('#download-poster').click()]);
  await png1.path();
  assert.equal(await page.locator('#poster-export-status').getAttribute('data-export-state'), 'synced');
  await page.reload();
  await page.locator('#poster-workspace').waitFor({state: 'visible'});
  assert.equal(await page.locator('#poster-export-status').getAttribute('data-export-state'), 'synced');

  await page.locator('#threshold-up').fill('1.25');
  await waitForDiskProject('black', (p) => p.thresholds?.scoreBgmUp === 1.25);
  assert.equal(await page.locator('#poster-export-status').getAttribute('data-export-state'), 'diverged');
  await page.reload();
  await page.locator('#poster-workspace').waitFor({state: 'visible'});
  assert.equal(await page.locator('#poster-export-status').getAttribute('data-export-state'), 'diverged');

  const [png2] = await Promise.all([page.waitForEvent('download'), page.locator('#download-poster').click()]);
  await png2.path();
  assert.equal(await page.locator('#poster-export-status').getAttribute('data-export-state'), 'synced');
  const upgraded = await readDiskProject('black');
  assert.equal(upgraded.style.headerLineGap, 22);
  assert.equal(upgraded.lastExported?.thresholds?.scoreBgmUp, 1.25);
});

scenario('archive ZIP exports all saved modes, rolls back partial failures, and isolates shared workspaceRevisions', async (page, context) => {
  await openPoster(page, 'export-archive-sync');
  await waitForDiskProject('red', (p) => p.mode === 'red');

  await page.locator('#poster-title').fill('10月新番评分 TOP 10');
  await page.locator('#threshold-up').fill('0.85');
  const [redPng] = await Promise.all([page.waitForEvent('download'), page.locator('#download-poster').click()]);
  await redPng.path();
  const redBaseline = await waitForDiskProject('red', (p) => p.lastExported?.title === '10月新番评分 TOP 10');

  await switchModeAndWait(page, 'black');
  await page.locator('#poster-title').fill('10月新番黑榜 TOP 10');
  await page.locator('#threshold-down').fill('-0.25');
  await waitForDiskProject('black', (p) => p.title === '10月新番黑榜 TOP 10');

  // 1. Mid-archive PNG encoding failure on 2nd mode must abort with zero PUTs and intact red baseline.
  let archivePuts = 0;
  const countArchivePuts = async (route) => { if (route.request().method() === 'PUT') archivePuts += 1; await route.continue(); };
  await page.route('**/api/poster/state**', countArchivePuts);
  await page.evaluate(() => {
    window.__origToBlob = HTMLCanvasElement.prototype.toBlob;
    let calls = 0;
    HTMLCanvasElement.prototype.toBlob = function patched(cb, ...rest) {
      return ++calls === 2 ? cb(null) : window.__origToBlob.call(this, cb, ...rest);
    };
  });
  await page.locator('#download-poster-archive').click();
  await page.waitForFunction(() => document.querySelector('#poster-output-message')?.textContent?.includes('未能生成'));
  assert.equal(archivePuts, 0, 'Encoding failure during ZIP build must not write any mode to disk');
  assert.equal((await readDiskProject('red')).lastExported?.exportedAt, redBaseline.lastExported.exportedAt);
  await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = window.__origToBlob; });
  await page.unroute('**/api/poster/state**', countArchivePuts);

  // 2. Mid-archive disk PUT failure on black must roll back red's lastExported and skip ZIP download.
  const failBlackPut = async (route) => {
    if (route.request().method() === 'PUT' && route.request().url().includes('mode=black')) {
      return route.fulfill({status: 400, contentType: 'application/json', body: JSON.stringify({error: '黑榜落盘失败'})});
    }
    return route.continue();
  };
  await page.route('**/api/poster/state**', failBlackPut);
  const failedDownloads = [];
  const onDownload = (d) => failedDownloads.push(d);
  page.on('download', onDownload);
  await page.locator('#download-poster-archive').click();
  await page.waitForFunction(() => document.querySelector('#poster-output-message')?.textContent?.includes('黑榜落盘失败'));
  assert.equal(failedDownloads.length, 0);
  assert.equal((await readDiskProject('red')).lastExported?.exportedAt, redBaseline.lastExported.exportedAt);
  page.off('download', onDownload);
  await page.unroute('**/api/poster/state**', failBlackPut);

  // 3. Normal single-tab archive export downloads valid ZIP and keeps current tab editable without 409.
  const [zipDownload] = await Promise.all([page.waitForEvent('download'), page.locator('#download-poster-archive').click()]);
  assert.match(zipDownload.suggestedFilename(), /\.zip$/i);
  const entries = parseZipEntries(await readFile(await zipDownload.path()));
  const jsonByMode = {};
  for (const [name, data] of entries.entries()) {
    if (!name.endsWith('.json')) continue;
    const parsed = JSON.parse(data.toString('utf8'));
    if (POSTER_MODES.includes(parsed.mode)) jsonByMode[parsed.mode] = parsed;
  }
  assert.deepEqual(Object.keys(jsonByMode).sort(), ['black', 'red']);
  for (const mode of ['red', 'black']) {
    const pngData = entries.get(`${mode}.png`);
    assert.ok(pngData, `Missing ${mode}.png in ZIP`);
    const mismatch = await pngMismatchAgainstProject(page, pngData, jsonByMode[mode]);
    assert.ok(mismatch < 0.002, `${mode}.png mismatch=${mismatch}`);
  }
  await page.locator('#poster-title').fill('归档后继续编辑黑榜');
  const editedBlack = await waitForDiskProject('black', (p) => p.title === '归档后继续编辑黑榜');
  assert.equal(editedBlack.lastExported?.title, '10月新番黑榜 TOP 10');

  // 4. Stale-tab protection: Tab 2 updates black; Tab 1 exports ZIP, then stale edit hits 409.
  const tab2 = await context.newPage();
  await openPoster(tab2, 'export-archive-sync');
  await tab2.locator('#poster-title').fill('其他标签页保存的新黑榜');
  await waitForDiskProject('black', (p) => p.title === '其他标签页保存的新黑榜');
  await tab2.close();

  const [staleTabZip] = await Promise.all([page.waitForEvent('download'), page.locator('#download-poster-archive').click()]);
  const staleEntries = parseZipEntries(await readFile(await staleTabZip.path()));
  assert.equal(JSON.parse(staleEntries.get('black.json').toString('utf8')).title, '其他标签页保存的新黑榜');

  let conflictStatus = 0;
  page.on('response', (res) => {
    if (res.request().method() === 'PUT' && res.url().includes('mode=black')) conflictStatus = res.status();
  });
  await page.locator('#poster-subtitle').fill('STALE TAB OVERWRITE ATTEMPT');
  await page.waitForTimeout(400);
  assert.equal(conflictStatus, 409, 'Stale tab edit after archive export must be rejected with 409');
  assert.equal((await readDiskProject('black')).title, '其他标签页保存的新黑榜');
});

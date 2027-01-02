import assert from 'node:assert/strict';
import {test, before, after} from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, cp, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root = await mkdtemp(path.join(tmpdir(), 'easy-vote-postprocess-'));
const source = fileURLToPath(new URL('../../', import.meta.url));
let server;
let browser;
let origin;

function parseStoreZipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries = [];
  let offset = 0;
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLen));
    const dataStart = offset + 30 + nameLen + extraLen;
    entries.push({name, data: bytes.subarray(dataStart, dataStart + compSize)});
    offset = dataStart + compSize;
  }
  return entries;
}

before(async () => {
  await cp(path.join(source, 'web'), path.join(root, 'web'), {recursive: true});
  server = spawn(
    'python',
    ['-X', 'utf8', path.join(source, 'server/app.py'), '--root', root, '--port', '0', '--no-browser'],
    {stdio: ['ignore', 'pipe', 'pipe']},
  );
  origin = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error(`Server startup timeout: ${output}`)), 30000);
    const append = (chunk) => {
      output += chunk.toString();
      const match = output.match(/127\.0\.0\.1:(\d+)\//);
      if (match) {
        clearTimeout(timeout);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    };
    server.stdout.on('data', append);
    server.stderr.on('data', append);
    server.once('error', (error) => { clearTimeout(timeout); reject(error); });
    server.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${output}`)); });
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
  await rm(root, {recursive: true, force: true});
});

function scenario(name, run, viewport = {width: 1440, height: 1000}) {
  test(name, async () => {
    for (const entry of ['poster-projects', 'poster-visuals.json', 'poster-postprocess.json', 'poster-assets']) {
      await rm(path.join(root, '.local', entry), {recursive: true, force: true});
    }
    const context = await browser.newContext({viewport});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await run(page);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
}

async function openPostprocess(page) {
  await page.goto(`${origin}/postprocess.html`);
  await page.locator('#postprocess-workspace').waitFor({state: 'visible'});
}

async function makePngBuffer(page, width, height, bands) {
  const b64 = await page.evaluate(({width, height, bands}) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const bandWidth = Math.ceil(width / bands.length);
    bands.forEach((color, idx) => {
      ctx.fillStyle = color;
      ctx.fillRect(idx * bandWidth, 0, bandWidth, height);
    });
    return canvas.toDataURL('image/png').split(',')[1];
  }, {width, height, bands});
  return Buffer.from(b64, 'base64');
}

scenario('background color suggestions, interactive drag/wheel crop, and narrow-screen layout', async (page) => {
  await openPostprocess(page);

  // Without background, touch-action must NOT block browser scrolling.
  const touchActionBefore = await page.locator('#postprocess-canvas').evaluate((el) => getComputedStyle(el).touchAction);
  assert.notEqual(touchActionBefore, 'none');

  // Narrow viewport (900x700) must uncap preview frame height so the lower half and footnote are not clipped.
  await page.setViewportSize({width: 900, height: 700});
  const narrowMetrics = await page.evaluate(() => {
    const frame = document.querySelector('.postprocess-preview-panel .poster-canvas-frame');
    const canvas = document.querySelector('#postprocess-canvas');
    return {
      frameMaxHeight: getComputedStyle(frame).maxHeight,
      frameHeight: frame.getBoundingClientRect().height,
      canvasHeight: canvas.getBoundingClientRect().height,
    };
  });
  assert.equal(narrowMetrics.frameMaxHeight, 'none');
  assert.ok(narrowMetrics.frameHeight + 2 >= narrowMetrics.canvasHeight, JSON.stringify(narrowMetrics));
  await page.setViewportSize({width: 1440, height: 1000});

  // Upload wide landscape background with trap colors; verify 4-6 swatches, click sync, and drag+wheel crop.
  const bgPng = await makePngBuffer(page, 1600, 900, ['#b86f3a', '#ff6671', '#3b6c94']);
  await page.locator('#bg-file-input').setInputFiles({name: 'landscape.png', mimeType: 'image/png', buffer: bgPng});
  await page.waitForFunction(() => document.querySelector('#bg-status').textContent.includes('已载入'));

  const touchActionWithBg = await page.locator('#postprocess-canvas').evaluate((el) => getComputedStyle(el).touchAction);
  assert.equal(touchActionWithBg, 'none');

  const chips = page.locator('#header-bg-suggestions .postprocess-swatch-chip');
  const chipCount = await chips.count();
  assert.ok(chipCount >= 4 && chipCount <= 6, `expected 4-6 swatches, got ${chipCount}`);
  const firstHex = await chips.first().getAttribute('data-suggested-hex');
  await chips.first().click();
  assert.equal(await page.locator('#header-bg-hex').inputValue(), firstHex);

  // Drag on canvas to pan and wheel to zoom, then reload and verify persistence.
  const box = await page.locator('#postprocess-canvas').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 - 40, {steps: 5});
  await page.mouse.up();
  await page.mouse.wheel(0, -120);

  const movedX = Number(await page.locator('#bg-x').inputValue());
  const movedY = Number(await page.locator('#bg-y').inputValue());
  const zoomedScale = Number(await page.locator('#bg-scale').inputValue());
  assert.ok(movedX > 20, `expected positive X pan, got ${movedX}`);
  assert.ok(movedY < -20, `expected negative Y pan, got ${movedY}`);
  assert.ok(zoomedScale > 1.05, `expected wheel zoom > 1, got ${zoomedScale}`);

  await page.waitForFunction(async (expectedX) => {
    const saved = (await (await fetch('/api/poster/postprocess')).json()).postprocess;
    return saved?.background?.x === expectedX;
  }, movedX);
  await page.reload();
  await page.locator('#postprocess-workspace').waitFor({state: 'visible'});
  assert.equal(Number(await page.locator('#bg-x').inputValue()), movedX);
  assert.equal(Number(await page.locator('#bg-scale').inputValue()), zoomedScale);
});

scenario('batch ZIP export reads latest saved rankings and reports degraded or skipped modes', async (page) => {
  await openPostprocess(page);

  // Save two rankings (red + black) on disk with initial title OLD.
  await page.evaluate(async () => {
    const red = {mode: 'red', title: 'OLD-RED-TITLE', items: [{id: 'r1', title: '作品一', score: 8.5, voters: 20, bgmScore: 7.5}]};
    const black = {mode: 'black', title: 'OLD-BLACK-TITLE', items: [{id: 'b1', title: '作品二', score: 4.5, voters: 12, bgmScore: 6.2}]};
    for (const proj of [red, black]) {
      const res = await fetch(`/api/poster/state?mode=${proj.mode}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({project: proj, revision: null}),
      });
      if (!res.ok) throw new Error(`save ${proj.mode} failed: ${res.status}`);
    }
  });

  // Reload so initial batchSavedCache has OLD-RED-TITLE, then update disk to NEW-RED-TITLE
  // and stall background dialog refresh to prove confirm-export awaits fresh disk state.
  await page.reload();
  await page.locator('#postprocess-workspace').waitFor({state: 'visible'});

  await page.evaluate(async () => {
    const cur = await (await fetch('/api/poster/state?mode=red')).json();
    const updated = {...cur.project, title: 'NEW-RED-TITLE'};
    const res = await fetch('/api/poster/state?mode=red', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({project: updated, revision: cur.revision}),
    });
    if (!res.ok) throw new Error(`update red failed: ${res.status}`);
  });

  await page.locator('#download-postprocess-batch-png').click();
  await page.locator('#batch-export-dialog').waitFor({state: 'visible'});
  await page.locator('#batch-include-psd').check();
  const zipPromise = page.waitForEvent('download');
  await page.locator('#confirm-batch-export').click();
  const zipDownload = await zipPromise;
  const zipBytes = await readFile(await zipDownload.path());
  const entries = parseStoreZipEntries(zipBytes);
  const names = entries.map((e) => e.name);
  assert.ok(names.some((n) => n.includes('NEW-RED-TITLE') && n.endsWith('.png')), `expected NEW-RED-TITLE png in ${JSON.stringify(names)}`);
  assert.ok(names.some((n) => n.includes('NEW-RED-TITLE') && n.endsWith('.psd')), `expected NEW-RED-TITLE psd in ${JSON.stringify(names)}`);
  assert.ok(!names.some((n) => n.includes('OLD-RED-TITLE')), `stale title leaked into ZIP: ${JSON.stringify(names)}`);

  // Now simulate 1 degraded image (missing asset -> placeholder) AND 1 PNG encoding failure (toBlob -> null).
  await page.evaluate(async () => {
    const validPngRes = await fetch('/api/poster/assets?filename=ok.png', {
      method: 'POST',
      headers: {'Content-Type': 'image/png'},
      body: Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0)),
    });
    const asset = (await validPngRes.json()).asset;
    await fetch('/api/poster/visuals/v-broken', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({visual: {visualId: 'v-broken', animeTitle: '坏图番', asset, label: 'broken'}, revision: null}),
    });
    const curRed = await (await fetch('/api/poster/state?mode=red')).json();
    await fetch('/api/poster/state?mode=red', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        project: {...curRed.project, items: [{id: 'r1', title: '坏图番', visualId: 'v-broken', score: 8.5, voters: 20, bgmScore: 7.5}]},
        revision: curRed.revision,
      }),
    });
  });

  // Fail asset decode via 404 route AND fail the 2nd canvas.toBlob call to verify warning + skip reporting.
  await page.route('**/api/poster/assets/**', (route) => route.fulfill({status: 404, body: 'missing'}));
  await page.evaluate(() => {
    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    let calls = 0;
    HTMLCanvasElement.prototype.toBlob = function patched(cb, ...rest) {
      calls += 1;
      if (calls === 2) {
        cb(null);
        return;
      }
      return origToBlob.call(this, cb, ...rest);
    };
  });

  await page.locator('#download-postprocess-batch-png').click();
  await page.locator('#batch-export-dialog').waitFor({state: 'visible'});
  const warnZipPromise = page.waitForEvent('download');
  await page.locator('#confirm-batch-export').click();
  const warnZip = await warnZipPromise;
  const warnEntries = parseStoreZipEntries(await readFile(await warnZip.path()));
  assert.equal(warnEntries.length, 1);

  const outputText = await page.locator('#postprocess-output-message').textContent();
  assert.match(outputText, /降级警告/);
  assert.match(outputText, /坏图番/);
  assert.match(outputText, /跳过 1 张/);
  assert.match(outputText, /PNG 编码失败/);
});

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
  server = spawn(
    'python',
    ['-X', 'utf8', path.join(source, 'server/app.py'), '--root', root, '--port', '0', '--no-browser'],
    {stdio: ['ignore', 'pipe', 'pipe']},
  );
  origin = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(() => reject(new Error('Server startup timeout: ' + output)), 30000);
    const append = (chunk) => {
      output += chunk.toString();
      const match = output.match(/127\.0\.0\.1:(\d+)\//);
      if (match) {
        clearTimeout(timeout);
        resolve('http://127.0.0.1:' + match[1]);
      }
    };
    server.stdout.on('data', append);
    server.stderr.on('data', append);
    server.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    server.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error('Server exited ' + code + ': ' + output));
    });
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
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await run(page);
      assert.deepEqual(errors, []);
    } catch (error) {
      const detail = await page.locator('#load-error').textContent().catch(() => null);
      if (detail) error.message += '\nWorkspace: ' + detail;
      throw error;
    } finally {
      await page.unrouteAll({behavior: 'ignoreErrors'}).catch(() => {});
      await context.close();
    }
  });
}

function diskProjectPath(mode) {
  return path.join(root, '.local', 'poster-projects', `${mode}.json`);
}

async function readDiskProject(mode) {
  try {
    return JSON.parse(await readFile(diskProjectPath(mode), 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function waitForDiskProject(mode, predicate = (value) => Boolean(value), timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await readDiskProject(mode);
    if (last && predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Timed out waiting for .local/poster-projects/${mode}.json; last=${JSON.stringify(last)?.slice(0, 300)}`);
}

async function openPoster(page, scope = '') {
  await page.goto(origin + '/poster.html' + (scope ? '?project=' + scope : ''));
  await page.locator('#poster-workspace').waitFor({state: 'visible'});
}

async function switchModeAndWait(page, mode) {
  await page.locator(`#load-${mode}-sample`).click();
  await page.waitForFunction((targetMode) => {
    const button = document.querySelector(`[data-poster-mode="${targetMode}"]`);
    return button?.getAttribute('aria-pressed') === 'true'
      && !button.disabled
      && !document.querySelector('#poster-workspace')?.inert;
  }, mode);
  await waitForDiskProject(mode, (project) => project.mode === mode);
}

async function decodePngMeta(page, pngBuffer) {
  assert.equal(pngBuffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  return page.evaluate(async (base64) => {
    const blob = await (await fetch('data:image/png;base64,' + base64)).blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    return {
      width: bitmap.width,
      height: bitmap.height,
      blankAlpha: ctx.getImageData(0, bitmap.height - 1, 1, 1).data[3],
      headerAlpha: ctx.getImageData(10, 10, 1, 1).data[3],
    };
  }, pngBuffer.toString('base64'));
}

function parseZipEntries(buffer) {
  assert.ok(buffer.length >= 22, 'ZIP file is too small');
  assert.equal(buffer.readUInt32LE(0), 0x04034b50, 'ZIP must start with PK\\x03\\x04 signature');
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65558); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, 'ZIP End-of-Central-Directory record not found');
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let cursor = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50, 'Invalid ZIP central directory header');
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50, `Invalid local header for ${name}`);
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) {
      data = Buffer.from(compressed);
    } else if (method === 8) {
      data = inflateRawSync(compressed);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    assert.equal(data.length, uncompressedSize, `Uncompressed size mismatch for ${name}`);
    entries.set(name, data);
  }
  return entries;
}

async function findArchiveExportButton(page) {
  const candidates = page.locator(
    '#poster-workspace button:not(#download-poster):not(#download-poster-project):not([data-poster-mode])',
  );
  const count = await candidates.count();
  const pattern = /全套|归档|打包|全部榜单|整套|压缩包|zip|bundle|archive|package/i;
  for (let i = 0; i < count; i += 1) {
    const button = candidates.nth(i);
    if (!(await button.isVisible())) continue;
    const descriptor = [
      await button.textContent(),
      await button.getAttribute('aria-label'),
      await button.getAttribute('title'),
      await button.getAttribute('id'),
    ].filter(Boolean).join(' ');
    if (pattern.test(descriptor)) return button;
  }
  const extraInExportActions = page.locator(
    '.poster-export-actions button:not(#download-poster):not(#download-poster-project)',
  );
  if ((await extraInExportActions.count()) > 0 && (await extraInExportActions.first().isVisible())) {
    return extraInExportActions.first();
  }
  return null;
}

async function readExportStatusView(page) {
  return page.evaluate(() => {
    const scopes = [
      document.querySelector('.poster-preview-panel'),
      document.querySelector('[aria-labelledby="poster-data-heading"]'),
      document.querySelector('header.app-header'),
    ].filter(Boolean);

    const texts = [];
    const warningSignals = [];
    const stateSignals = [];

    for (const scope of scopes) {
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
      let node = walker.currentNode;
      while (node) {
        const el = node;
        const hidden = el.hidden || getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden';
        const skip = el.id === 'save-status'
          || el.id === 'download-poster'
          || el.id === 'download-poster-project'
          || el.closest('#save-status, #poster-entry-list, #poster-style-list, .poster-toolbar, canvas');
        if (!hidden && !skip) {
          const ownText = [...el.childNodes]
            .filter((child) => child.nodeType === Node.TEXT_NODE)
            .map((child) => child.textContent.trim())
            .filter(Boolean)
            .join(' ');
          if (ownText) texts.push(ownText);

          const className = typeof el.className === 'string' ? el.className : '';
          const dataAttrs = Object.entries(el.dataset || {})
            .map(([k, v]) => `${k}=${v}`)
            .join(',');
          const signature = `${el.id}|${className}|${dataAttrs}|${el.getAttribute('aria-invalid') || ''}`;
          if (/warning|dirty|stale|diverg|outdated|unsynced|changed|diff/i.test(signature)) {
            warningSignals.push(signature);
          }
          if (/export|snapshot|sync|dirty|stale|diverg/i.test(signature)) {
            stateSignals.push(signature);
          }
        }
        node = walker.nextNode();
      }
    }
    return {
      text: texts.join('\n'),
      warningSignals,
      stateSignals,
    };
  });
}

scenario('exporting PNG immediately after edits waits for disk flush, persists final order and lastExported, and survives reload', async (page) => {
  await openPoster(page, 'export-sync-flush');
  await switchModeAndWait(page, 'controversy');

  const secondCard = page.locator('.poster-entry-card').nth(1);
  const promotedTitle = await secondCard.locator('label', {hasText: /^标题/}).locator('input').inputValue();
  assert.ok(promotedTitle, 'Second entry card should have a non-empty title');

  const putLog = [];
  const downloads = [];
  let holdSaves = true;
  let releaseGate;
  const gate = new Promise((resolve) => { releaseGate = resolve; });
  let notifyFirstPut;
  const firstPutStarted = new Promise((resolve) => { notifyFirstPut = resolve; });

  page.on('download', (download) => {
    downloads.push({download, at: Date.now()});
  });

  await page.route('**/api/poster/state**', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const entry = {
      url: route.request().url(),
      body: route.request().postDataJSON(),
      startedAt: Date.now(),
      finishedAt: 0,
    };
    putLog.push(entry);
    if (putLog.length === 1) notifyFirstPut();
    if (holdSaves) await gate;
    try {
      const response = await route.fetch();
      entry.finishedAt = Date.now();
      await route.fulfill({response});
    } catch {
      // Page may close early if an assertion failed while the route was held.
    }
  });

  try {
    await page.locator('#poster-title').fill('10月新番中期争议度（终稿）');
    await page.locator('#poster-subtitle').fill('OCTOBER MIDSEASON CONTROVERSY');
    await page.locator('#threshold-down').fill('-0.35');
    await page.locator('#threshold-up').fill('0.8');
    await secondCard.locator('label', {hasText: '社内 SD'}).locator('input').fill('4.85');
    await page.locator('#download-poster').click();

    await Promise.race([
      firstPutStarted,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Expected export PNG to trigger disk save PUT')), 4000)),
    ]);

    // While the disk write PUT is held open, wait longer than a full 1200x1800 PNG toBlob cycle;
    // PNG download MUST NOT fire before disk write completes.
    await page.evaluate(() => new Promise((resolve) => {
      const probe = document.createElement('canvas');
      probe.width = 1200;
      probe.height = 1800;
      probe.toBlob(() => resolve(), 'image/png');
    }));
    await page.waitForTimeout(350);
    assert.equal(downloads.length, 0, 'PNG download must wait until disk save PUT finishes');

    holdSaves = false;
    releaseGate();

    // Wait for PNG download after releasing the save gate.
    const deadline = Date.now() + 8000;
    while (downloads.length === 0 && Date.now() < deadline) {
      await page.waitForTimeout(40);
    }
    assert.equal(downloads.length, 1, 'PNG download should complete after disk write succeeds');
    assert.ok(putLog[0].finishedAt > 0 && downloads[0].at >= putLog[0].finishedAt, 'Download must occur after PUT completes');

    const pngBytes = await readFile(await downloads[0].download.path());
    const meta = await decodePngMeta(page, pngBytes);
    assert.deepEqual(meta, {width: 1200, height: 1800, blankAlpha: 0, headerAlpha: 255});

    // Ensure no trailing redundant debounced PUT fires after export completes.
    const putCountAfterDownload = putLog.length;
    await page.waitForTimeout(400);
    assert.equal(putLog.length, putCountAfterDownload, 'No redundant trailing PUT should fire after PNG export');
    const serializedBodies = putLog.map((entry) => JSON.stringify(entry.body?.project));
    assert.equal(new Set(serializedBodies).size, serializedBodies.length, 'No duplicate identical PUT payloads should be sent');
  } finally {
    holdSaves = false;
    releaseGate();
    await page.unroute('**/api/poster/state**');
  }

  // Verify `.local/poster-projects/controversy.json` on disk locked final fields, order, and lastExported.
  const disk = await readDiskProject('controversy');
  assert.ok(disk, 'controversy.json should exist on disk');
  assert.equal(disk.title, '10月新番中期争议度（终稿）');
  assert.equal(disk.subtitle, 'OCTOBER MIDSEASON CONTROVERSY');
  assert.equal(disk.thresholds.controversyDown, -0.35);
  assert.equal(disk.thresholds.controversyUp, 0.8);
  assert.equal(posterDisplayRows(disk.items, 'controversy')[0].item.title, promotedTitle);
  assert.ok(disk.lastExported && typeof disk.lastExported === 'object', 'Disk project must record lastExported snapshot');
  assert.equal(disk.lastExported.title, '10月新番中期争议度（终稿）');
  assert.equal(disk.lastExported.subtitle, 'OCTOBER MIDSEASON CONTROVERSY');
  assert.equal(disk.lastExported.thresholds?.controversyDown, -0.35);
  assert.equal(disk.lastExported.thresholds?.controversyUp, 0.8);
  assert.ok(
    typeof disk.lastExported.exportedAt === 'string' && Number.isFinite(Date.parse(disk.lastExported.exportedAt)),
    `lastExported.exportedAt must be a valid timestamp, got: ${disk.lastExported.exportedAt}`,
  );

  // Verify full persistence after page reload.
  await page.reload();
  await page.locator('#poster-workspace').waitFor({state: 'visible'});
  assert.equal(await page.locator('#poster-title').inputValue(), '10月新番中期争议度（终稿）');
  assert.equal(await page.locator('#poster-subtitle').inputValue(), 'OCTOBER MIDSEASON CONTROVERSY');
  assert.equal(Number(await page.locator('#threshold-down').inputValue()), -0.35);
  assert.equal(Number(await page.locator('#threshold-up').inputValue()), 0.8);
  const reloadedFirstTitle = await page.locator('.poster-entry-card').first().locator('label', {hasText: /^标题/}).locator('input').inputValue();
  assert.equal(reloadedFirstTitle, promotedTitle);
});

scenario('disk write failure during PNG export reports error, prevents lastExported pollution, and avoids redundant PUTs', async (page) => {
  await openPoster(page, 'export-sync-failure');
  await waitForDiskProject('red', (project) => project.mode === 'red');

  const pngDownloads = [];
  page.on('download', (download) => {
    if (download.suggestedFilename().toLowerCase().endsWith('.png')) {
      pngDownloads.push(download);
    }
  });

  // Case A: Dirty state edit followed by immediate export when disk PUT fails.
  let putCount = 0;
  const failRoute = async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    putCount += 1;
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({error: '模拟写盘失败：磁盘不可写'}),
    });
  };
  await page.route('**/api/poster/state**', failRoute);

  await page.locator('#poster-title').fill('写盘失败未导出标题');
  await page.locator('#threshold-up').fill('1.15');
  await page.locator('#download-poster').click();

  await page.waitForTimeout(450);
  assert.equal(putCount, 1, 'Failed export flush must send exactly one PUT without redundant timer retries');
  assert.equal(pngDownloads.length, 0, 'PNG download must not proceed when disk flush fails');

  const feedbackA = [
    await page.locator('#poster-output-message').textContent(),
    await page.locator('#poster-data-message').textContent(),
    await page.locator('#save-status').textContent(),
  ].join(' ');
  assert.match(feedbackA, /模拟写盘失败|失败/, 'Write failure must be visibly reported to the user');

  // Exported project JSON must NOT be polluted with an unpersisted lastExported snapshot.
  const [jsonDownloadA] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#download-poster-project').click(),
  ]);
  const exportedJsonA = JSON.parse(await readFile(await jsonDownloadA.path(), 'utf8'));
  assert.equal(exportedJsonA.lastExported == null, true, 'Memory/JSON must not contain failed lastExported snapshot');

  // Recover by unrouting and doing a normal subtitle edit; disk must save edits without failed lastExported.
  await page.unroute('**/api/poster/state**', failRoute);
  await page.locator('#poster-subtitle').fill('SUBTITLE AFTER FIRST RECOVERY');
  const diskAfterA = await waitForDiskProject('red', (project) => project.subtitle === 'SUBTITLE AFTER FIRST RECOVERY');
  assert.equal(diskAfterA.title, '写盘失败未导出标题');
  assert.equal(diskAfterA.lastExported == null, true, 'Subsequent save must not leak failed lastExported to disk');

  // Case B: Clean state (stateDirty === false) where the export PUT itself writes lastExported and fails.
  putCount = 0;
  await page.route('**/api/poster/state**', failRoute);
  await page.locator('#download-poster').click();

  await page.waitForTimeout(450);
  assert.equal(putCount, 1, 'Clean-state failed export must attempt exactly one PUT without redundant retries');
  assert.equal(pngDownloads.length, 0, 'PNG download must not proceed when clean-state snapshot save fails');

  const feedbackB = [
    await page.locator('#poster-output-message').textContent(),
    await page.locator('#poster-data-message').textContent(),
    await page.locator('#save-status').textContent(),
  ].join(' ');
  assert.match(feedbackB, /模拟写盘失败|失败/, 'Clean-state snapshot write failure must be visibly reported');

  const [jsonDownloadB] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#download-poster-project').click(),
  ]);
  const exportedJsonB = JSON.parse(await readFile(await jsonDownloadB.path(), 'utf8'));
  assert.equal(exportedJsonB.lastExported == null, true, 'Clean-state failed export must not pollute in-memory lastExported');

  await page.unroute('**/api/poster/state**', failRoute);
  await page.locator('#poster-subtitle').fill('SUBTITLE AFTER SECOND RECOVERY');
  const diskAfterB = await waitForDiskProject('red', (project) => project.subtitle === 'SUBTITLE AFTER SECOND RECOVERY');
  assert.equal(diskAfterB.lastExported == null, true, 'Disk must remain clean of unpersisted lastExported after recovery');
});

scenario('export snapshot status is visible on page, signals divergence after edits and across reload, and clears after re-export', async (page) => {
  await openPoster(page, 'export-sync-status');
  await waitForDiskProject('red', (project) => project.mode === 'red');

  await page.locator('#poster-title').fill('导出状态测试榜');
  await page.locator('#threshold-up').fill('0.85');
  const [firstPng] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#download-poster').click(),
  ]);
  await firstPng.path();

  const exportedDisk = await waitForDiskProject(
    'red',
    (project) => project.lastExported?.title === '导出状态测试榜' && project.lastExported?.thresholds?.scoreBgmUp === 0.85,
  );
  assert.ok(exportedDisk.lastExported?.exportedAt);

  // Reload to verify persisted snapshot status (not merely a transient toast).
  await page.reload();
  await page.locator('#poster-workspace').waitFor({state: 'visible'});

  const syncedPattern = /上次导出|最近导出|已导出|导出快照|快照|同步|exported|导出状态测试榜|0\.85/i;
  const divergedTextPattern = /偏离|不一致|未导出|未重新导出|待重新导出|重新导出|变更|变化|已修改|过期|陈旧|不同步|stale|outdated|diverged|dirty|changed/i;

  const syncedView = await readExportStatusView(page);
  assert.match(
    syncedView.text,
    syncedPattern,
    `Expected visible persisted export snapshot status after reload, got:\n${syncedView.text}`,
  );
  assert.doesNotMatch(
    syncedView.text,
    /偏离|不一致|未重新导出|待重新导出|过期|陈旧|不同步|stale|outdated|diverged/i,
    `Synced state after export should not report divergence, got:\n${syncedView.text}`,
  );

  // Modify parameters after export and let normal debounced save commit to disk.
  await page.locator('#threshold-up').fill('1.35');
  await page.locator('#poster-title').fill('导出后已修改标题');
  await waitForDiskProject(
    'red',
    (project) => project.title === '导出后已修改标题' && project.thresholds?.scoreBgmUp === 1.35,
  );

  const divergedView = await readExportStatusView(page);
  const statusChanged = divergedView.text !== syncedView.text
    || divergedView.warningSignals.length > syncedView.warningSignals.length;
  assert.ok(statusChanged, 'Editing parameters after export must update visible export status');
  const indicatesDivergence = divergedTextPattern.test(divergedView.text)
    || divergedView.warningSignals.length > syncedView.warningSignals.length;
  assert.ok(
    indicatesDivergence,
    `Expected visible divergence signal after post-export edit, got text:\n${divergedView.text}\nwarnings: ${JSON.stringify(divergedView.warningSignals)}`,
  );

  // Reload while diverged: divergence must still be perceivable from disk state vs lastExported.
  await page.reload();
  await page.locator('#poster-workspace').waitFor({state: 'visible'});
  const reloadedDivergedView = await readExportStatusView(page);
  const stillDiverged = divergedTextPattern.test(reloadedDivergedView.text)
    || reloadedDivergedView.warningSignals.length > syncedView.warningSignals.length;
  assert.ok(
    stillDiverged,
    `Expected divergence to remain visible after reload, got text:\n${reloadedDivergedView.text}\nwarnings: ${JSON.stringify(reloadedDivergedView.warningSignals)}`,
  );

  // Re-export PNG: status should return to synced.
  const [secondPng] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#download-poster').click(),
  ]);
  await secondPng.path();
  await waitForDiskProject(
    'red',
    (project) => project.lastExported?.title === '导出后已修改标题' && project.lastExported?.thresholds?.scoreBgmUp === 1.35,
  );

  await page.reload();
  await page.locator('#poster-workspace').waitFor({state: 'visible'});
  const resyncedView = await readExportStatusView(page);
  assert.match(resyncedView.text, /上次导出|最近导出|已导出|导出快照|快照|同步|exported|导出后已修改标题|1\.35/i);
  assert.doesNotMatch(
    resyncedView.text,
    /偏离|不一致|未重新导出|待重新导出|过期|陈旧|不同步|stale|outdated|diverged/i,
    `Re-exporting PNG should clear divergence indicator, got:\n${resyncedView.text}`,
  );
  assert.ok(
    resyncedView.warningSignals.length <= syncedView.warningSignals.length,
    `Warning signals should clear after re-export: ${JSON.stringify(resyncedView.warningSignals)}`,
  );
});

scenario('legacy disk archives and imported JSON without lastExported load cleanly and upgrade on export', async (page) => {
  // Pre-seed a legacy black.json on disk without lastExported.
  const legacyBlack = {
    version: 1,
    mode: 'black',
    title: '旧版黑榜本地存档',
    subtitle: 'LEGACY BLACK ARCHIVE',
    comparisonLabel: 'VS BANGUMI',
    thresholds: {
      scoreBgmDown: -0.2,
      scoreBgmUp: 0.65,
      controversyDown: -0.5,
      controversyUp: 0.5,
      favoriteDown: 0,
      favoriteUp: 5,
      midseasonDown: 0,
      midseasonUp: 0,
    },
    style: {
      headerLineGap: 22,
      deltaMinusYOffset: 5,
    },
    items: [
      {id: 'blk-1', title: '旧版黑榜第一', score: 4.1, voters: 18, bgmScore: 5.5},
      {id: 'blk-2', title: '旧版黑榜第二', score: 4.6, voters: 14, bgmScore: 5.2},
    ],
  };
  await mkdir(path.join(root, '.local', 'poster-projects'), {recursive: true});
  await writeFile(diskProjectPath('black'), JSON.stringify(legacyBlack, null, 2), 'utf8');

  await openPoster(page, 'export-sync-legacy');
  await switchModeAndWait(page, 'black');

  assert.equal(await page.locator('#load-error').isHidden(), true);
  assert.equal(await page.locator('#poster-title').inputValue(), '旧版黑榜本地存档');
  assert.equal(await page.locator('#poster-subtitle').inputValue(), 'LEGACY BLACK ARCHIVE');
  assert.equal(Number(await page.locator('#threshold-down').inputValue()), -0.2);
  assert.equal(Number(await page.locator('#threshold-up').inputValue()), 0.65);

  const [legacyJsonDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#download-poster-project').click(),
  ]);
  const exportedLegacy = JSON.parse(await readFile(await legacyJsonDownload.path(), 'utf8'));
  assert.equal(exportedLegacy.title, '旧版黑榜本地存档');
  assert.equal(exportedLegacy.style.headerLineGap, 22);
  assert.equal(exportedLegacy.items[0].id, 'blk-1');
  assert.equal(exportedLegacy.lastExported == null, true);

  // Import a legacy favorite JSON without lastExported via file input.
  const legacyFavorite = {
    mode: 'favorite',
    title: '旧版喜爱榜导入存档',
    subtitle: 'LEGACY FAVORITE IMPORT',
    thresholds: {favoriteDown: -1, favoriteUp: 7},
    items: [
      {id: 'fav-1', title: '旧版喜爱第一', favoritePoints: 40, top5Count: 9, scoreRank: 12},
      {id: 'fav-2', title: '旧版喜爱第二', favoritePoints: 25, top5Count: 5, scoreRank: 3},
    ],
  };
  await page.locator('#poster-project-file').setInputFiles({
    name: 'legacy-favorite.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(legacyFavorite)),
  });
  await page.waitForFunction(() => document.querySelector('#poster-title')?.value === '旧版喜爱榜导入存档');

  // Exporting PNG upgrades the legacy archive by adding lastExported without destroying existing fields.
  const [pngDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#download-poster').click(),
  ]);
  await pngDownload.path();

  const upgradedDisk = await readDiskProject('favorite');
  assert.ok(upgradedDisk, 'favorite.json must exist on disk after export');
  assert.equal(upgradedDisk.title, '旧版喜爱榜导入存档');
  assert.equal(upgradedDisk.subtitle, 'LEGACY FAVORITE IMPORT');
  assert.equal(upgradedDisk.thresholds.favoriteDown, -1);
  assert.equal(upgradedDisk.thresholds.favoriteUp, 7);
  assert.equal(upgradedDisk.items[0].id, 'fav-1');
  assert.equal(upgradedDisk.items[0].favoritePoints, 40);
  assert.ok(upgradedDisk.lastExported && typeof upgradedDisk.lastExported === 'object', 'Exporting legacy project must record lastExported');
  assert.equal(upgradedDisk.lastExported.title, '旧版喜爱榜导入存档');
  assert.equal(upgradedDisk.lastExported.subtitle, 'LEGACY FAVORITE IMPORT');
  assert.equal(upgradedDisk.lastExported.thresholds?.favoriteDown, -1);
  assert.equal(upgradedDisk.lastExported.thresholds?.favoriteUp, 7);
  assert.ok(Number.isFinite(Date.parse(upgradedDisk.lastExported.exportedAt)));
});

scenario('one-click archive export downloads a ZIP with PNG and matching final JSON for every saved mode', async (page) => {
  await openPoster(page, 'export-sync-archive');
  await waitForDiskProject('red', (project) => project.mode === 'red');

  // 1. Configure red mode and attach a distinctive colored visual image to card #1.
  await page.locator('#poster-title').fill('10月新番评分 TOP 10');
  await page.locator('#poster-subtitle').fill('OCTOBER SCORE TOP 10');
  await page.locator('#threshold-up').fill('0.85');
  const redVisualPng = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 600;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ff00ff';
    ctx.fillRect(0, 0, 600, 600);
    ctx.fillStyle = '#00ffff';
    ctx.fillRect(600, 0, 600, 600);
    return canvas.toDataURL('image/png').split(',')[1];
  }), 'base64');
  await page.locator('.poster-entry-card').first().locator('input[type=file]').setInputFiles({
    name: 'red-top1.png',
    mimeType: 'image/png',
    buffer: redVisualPng,
  });
  await waitForDiskProject('red', (project) => Boolean(project.items[0]?.visualId));

  // 2. Switch to black mode and customize it.
  await switchModeAndWait(page, 'black');
  await page.locator('#poster-title').fill('10月新番黑榜 TOP 10');
  await page.locator('#poster-subtitle').fill('OCTOBER BOTTOM TOP 10');
  await page.locator('#threshold-down').fill('-0.25');

  // 3. Switch to controversy mode, then apply immediate edits WITHOUT waiting for debounce.
  await switchModeAndWait(page, 'controversy');
  const secondControversyCard = page.locator('.poster-entry-card').nth(1);
  const promotedControversyTitle = await secondControversyCard.locator('label', {hasText: /^标题/}).locator('input').inputValue();

  const archiveButton = await findArchiveExportButton(page);
  assert.ok(archiveButton, 'Poster page must provide a one-click button to export the full saved PNG + JSON archive package');

  await page.locator('#poster-title').fill('10月新番争议度终榜');
  await page.locator('#poster-subtitle').fill('OCTOBER CONTROVERSY FINAL');
  await page.locator('#threshold-down').fill('-0.35');
  await page.locator('#threshold-up').fill('0.8');
  await secondControversyCard.locator('label', {hasText: '社内 SD'}).locator('input').fill('4.9');

  const [archiveDownload] = await Promise.all([
    page.waitForEvent('download'),
    archiveButton.click(),
  ]);
  assert.match(
    archiveDownload.suggestedFilename(),
    /\.zip$/i,
    `Archive download should be a .zip file, got: ${archiveDownload.suggestedFilename()}`,
  );

  const zipBytes = await readFile(await archiveDownload.path());
  const entries = parseZipEntries(zipBytes);

  // Separate poster mode JSON files and PNG files from the ZIP.
  const jsonByMode = {};
  const pngEntries = [];
  for (const [name, data] of entries.entries()) {
    const lower = name.toLowerCase();
    if (lower.endsWith('.json')) {
      const parsed = JSON.parse(data.toString('utf8'));
      if (parsed && typeof parsed === 'object' && POSTER_MODES.includes(parsed.mode)) {
        assert.equal(jsonByMode[parsed.mode], undefined, `Duplicate JSON for mode ${parsed.mode} in archive`);
        jsonByMode[parsed.mode] = parsed;
      }
    } else if (lower.endsWith('.png')) {
      pngEntries.push({name, data});
    }
  }

  assert.deepEqual(
    Object.keys(jsonByMode).sort(),
    ['black', 'controversy', 'red'],
    `Archive JSONs should match the exact set of saved modes, got: ${JSON.stringify([...entries.keys()])}`,
  );
  assert.equal(
    pngEntries.length,
    3,
    `Archive should contain one PNG per saved mode (3), got: ${JSON.stringify(pngEntries.map((entry) => entry.name))}`,
  );

  // Validate final JSON parameters match edits (including pending controversy edits flushed on export).
  assert.equal(jsonByMode.red.title, '10月新番评分 TOP 10');
  assert.equal(jsonByMode.red.subtitle, 'OCTOBER SCORE TOP 10');
  assert.equal(jsonByMode.red.thresholds.scoreBgmUp, 0.85);
  assert.equal(jsonByMode.black.title, '10月新番黑榜 TOP 10');
  assert.equal(jsonByMode.black.subtitle, 'OCTOBER BOTTOM TOP 10');
  assert.equal(jsonByMode.black.thresholds.scoreBgmDown, -0.25);
  assert.equal(jsonByMode.controversy.title, '10月新番争议度终榜');
  assert.equal(jsonByMode.controversy.subtitle, 'OCTOBER CONTROVERSY FINAL');
  assert.equal(jsonByMode.controversy.thresholds.controversyDown, -0.35);
  assert.equal(jsonByMode.controversy.thresholds.controversyUp, 0.8);
  assert.equal(posterDisplayRows(jsonByMode.controversy.items, 'controversy')[0].item.title, promotedControversyTitle);

  // Active mode pending edits must also have been flushed to disk.
  const flushedControversy = await readDiskProject('controversy');
  assert.equal(flushedControversy?.title, '10月新番争议度终榜');
  assert.equal(flushedControversy?.thresholds?.controversyUp, 0.8);
  assert.equal(posterDisplayRows(flushedControversy.items, 'controversy')[0].item.title, promotedControversyTitle);

  // Verify every PNG in the ZIP is a valid 1200x1800 transparent PNG AND matches its mode's JSON render.
  for (const entry of pngEntries) {
    const meta = await decodePngMeta(page, entry.data);
    assert.deepEqual(meta, {width: 1200, height: 1800, blankAlpha: 0, headerAlpha: 255}, entry.name);
  }

  const pixelMatches = await page.evaluate(async ({modesJson, pngList}) => {
    const {renderPoster} = await import('/src/poster/renderer.js');
    const {loadTrendIcons} = await import('/src/poster/assets.js');
    const {
      materializePosterProject,
      normalizePosterProject,
      normalizePosterVisual,
      normalizePosterWorkspace,
    } = await import('/src/poster/model.js');
    const {posterAssetUrl} = await import('/src/poster/persistence.js');

    const trendIcons = await loadTrendIcons();
    const visualsBody = await (await fetch('/api/poster/visuals')).json();
    const visuals = (visualsBody.visuals || []).map(normalizePosterVisual);
    const visualById = new Map(visuals.map((v) => [v.visualId, v]));

    async function decodeBase64Png(base64) {
      const blob = await (await fetch('data:image/png;base64,' + base64)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    }

    async function decodeUrl(url) {
      const img = new Image();
      img.src = url;
      if (img.decode) await img.decode();
      else await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
      return img;
    }

    const decodedPngs = [];
    for (const entry of pngList) {
      decodedPngs.push({name: entry.name, data: await decodeBase64Png(entry.base64)});
    }

    function mismatchRatio(a, b) {
      if (a.length !== b.length) return 1;
      const total = a.length / 4;
      let diff = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (
          Math.abs(a[i] - b[i]) > 2
          || Math.abs(a[i + 1] - b[i + 1]) > 2
          || Math.abs(a[i + 2] - b[i + 2]) > 2
          || Math.abs(a[i + 3] - b[i + 3]) > 2
        ) {
          diff += 1;
        }
      }
      return diff / total;
    }

    const results = {};
    for (const [mode, rawJson] of Object.entries(modesJson)) {
      const needsMaterialize = rawJson.items.some((item) => item.visualId && !item.imageAsset);
      const materialized = needsMaterialize
        ? materializePosterProject(normalizePosterWorkspace(rawJson), visuals)
        : normalizePosterProject(rawJson);

      const images = new Map();
      for (const item of materialized.items) {
        const asset = item.imageAsset || visualById.get(item.visualId)?.asset;
        if (!asset) continue;
        const url = posterAssetUrl(asset);
        if (url) images.set(item.id, await decodeUrl(url));
      }

      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 1800;
      renderPoster(canvas, materialized, {trendIcons, images});
      const expected = canvas.getContext('2d').getImageData(0, 0, 1200, 1800).data;

      let bestName = null;
      let bestRatio = 1;
      for (const candidate of decodedPngs) {
        const ratio = mismatchRatio(expected, candidate.data);
        if (ratio < bestRatio) {
          bestRatio = ratio;
          bestName = candidate.name;
        }
      }
      results[mode] = {bestName, bestRatio};
    }
    return results;
  }, {
    modesJson: jsonByMode,
    pngList: pngEntries.map((entry) => ({name: entry.name, base64: entry.data.toString('base64')})),
  });

  const matchedNames = new Set();
  for (const mode of ['red', 'black', 'controversy']) {
    const match = pixelMatches[mode];
    assert.ok(
      match && match.bestRatio < 0.002,
      `PNG for mode ${mode} did not match its JSON render: ${JSON.stringify(pixelMatches)}`,
    );
    matchedNames.add(match.bestName);
  }
  assert.equal(matchedNames.size, 3, `Each saved mode must match a distinct PNG in the ZIP: ${JSON.stringify(pixelMatches)}`);
});

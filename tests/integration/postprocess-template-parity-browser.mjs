import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test, before, after} from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, cp, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inflateRawSync} from 'node:zlib';
import {chromium} from 'playwright-core';

const root = await mkdtemp(path.join(tmpdir(), 'easy-vote-parity-browser-'));
const source = fileURLToPath(new URL('../../', import.meta.url));
let server;
let browser;
let origin;

before(async () => {
  await cp(path.join(source, 'web'), path.join(root, 'web'), {recursive: true});
  server = spawn('python', ['-X', 'utf8', path.join(source, 'server/app.py'), '--root', root, '--port', '0', '--no-browser'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
  await rm(root, {recursive: true, force: true});
});

function scenario(name, run) {
  test(name, async () => {
    for (const entry of ['poster-projects', 'poster-visuals.json', 'poster-postprocess.json', 'poster-assets']) {
      await rm(path.join(root, '.local', entry), {recursive: true, force: true});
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
      await context.close();
    }
  });
}

async function openPostprocess(page) {
  await page.goto(origin + '/postprocess.html');
  await page.locator('#postprocess-workspace').waitFor({state: 'visible'});
}

async function waitPostprocessMode(page, mode) {
  await page.waitForFunction((targetMode) => {
    const button = document.querySelector(`[data-postprocess-mode="${targetMode}"]`);
    return button?.getAttribute('aria-pressed') === 'true'
      && !button.disabled
      && !document.querySelector('#postprocess-workspace').inert;
  }, mode);
}

async function waitIdle(page) {
  await page.waitForFunction(() => !document.querySelector('#postprocess-workspace')?.inert);
}

async function makeSolidPng(page, width, height, color, inset = 0) {
  const b64 = await page.evaluate(({w, h, fill, pad}) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = fill;
    ctx.fillRect(pad, pad, w - pad * 2, h - pad * 2);
    return canvas.toDataURL('image/png').split(',')[1];
  }, {w: width, h: height, fill: color, pad: inset});
  return Buffer.from(b64, 'base64');
}

async function uploadToInput(page, selectorOrLocator, name, buffer) {
  const locator = typeof selectorOrLocator === 'string' ? page.locator(selectorOrLocator) : selectorOrLocator;
  await locator.setInputFiles({name, mimeType: 'image/png', buffer});
  await waitIdle(page);
}

function rgbFromHex(hex) {
  const norm = String(hex).trim().toLowerCase();
  assert.match(norm, /^#[0-9a-f]{6}$/);
  return [
    Number.parseInt(norm.slice(1, 3), 16),
    Number.parseInt(norm.slice(3, 5), 16),
    Number.parseInt(norm.slice(5, 7), 16),
  ];
}

function colorDistance(hexA, hexB) {
  const [r1, g1, b1] = rgbFromHex(hexA);
  const [r2, g2, b2] = rgbFromHex(hexB);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

function relativeLuminance([r, g, b]) {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastWithWhite(hex) {
  const lum = relativeLuminance(rgbFromHex(hex));
  return (1.0 + 0.05) / (lum + 0.05);
}

function readZipEntries(buf) {
  // Locate End of Central Directory (0x06054b50) scanning backwards from the end.
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, 'invalid ZIP archive: missing EOCD signature');
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  const entries = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    assert.equal(buf.readUInt32LE(cursor), 0x02014b50, 'invalid ZIP central directory entry');
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    assert.equal(buf.readUInt32LE(localHeaderOffset), 0x04034b50, 'invalid ZIP local file header');
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) {
      data = Buffer.from(raw);
    } else if (method === 8) {
      data = inflateRawSync(raw);
    } else {
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }
    entries.push({name, data});
  }
  return entries;
}

async function decodePngPixels(page, pngBuffer, points) {
  return page.evaluate(async ({b64, pts}) => {
    const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const samples = {};
    for (const [key, x, y] of pts) {
      samples[key] = Array.from(ctx.getImageData(x, y, 1, 1).data);
    }
    return {width: bitmap.width, height: bitmap.height, samples};
  }, {b64: pngBuffer.toString('base64'), pts: points});
}

async function extractHeaderPaletteSwatches(page) {
  return page.evaluate(() => {
    const hexInput = document.querySelector('#header-bg-hex');
    const card = hexInput?.closest('.postprocess-card') || hexInput?.closest('section') || document.body;
    const candidates = [...card.querySelectorAll('button, [role="button"]')].filter((el) => {
      if (el.id === 'reset-header-bg') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });

    const toHex = (raw) => {
      const m = String(raw ?? '').match(/#([0-9a-f]{6})\b/i);
      if (m) return `#${m[1].toLowerCase()}`;
      const rgb = String(raw ?? '').match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (rgb) {
        const parts = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])].map((n) => n.toString(16).padStart(2, '0'));
        return `#${parts.join('')}`;
      }
      return null;
    };

    const out = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      const bg = getComputedStyle(el).backgroundColor;
      const hex = toHex(el.dataset.color)
        || toHex(el.dataset.hex)
        || toHex(el.getAttribute('value'))
        || toHex(el.getAttribute('aria-label'))
        || toHex(el.getAttribute('title'))
        || toHex(el.textContent)
        || (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'rgb(255, 255, 255)' ? toHex(bg) : null);
      if (hex) out.push({index: i, hex});
    }
    return out;
  });
}

scenario('footnote Canvas pixels and exported PSD match template defaults (30px, tracking 100, white + 4px outside stroke, left-block, <=2 lines) (#72)', async (page) => {
  await openPostprocess(page);
  await waitPostprocessMode(page, 'red');

  // Verify default footnote style controls reflect real PSD template defaults.
  assert.equal(await page.locator('#footnote-font-size').inputValue(), '30');
  assert.equal(await page.locator('#footnote-line-height').inputValue(), '36');
  assert.equal((await page.locator('#footnote-color-hex').inputValue()).toLowerCase(), '#ffffff');

  // Check all 5 main ranking presets are non-empty and wrap to <= 2 lines under real browser font metrics.
  for (const mode of ['red', 'black', 'bgm-deviation', 'favorite', 'controversy']) {
    await page.locator(`[data-postprocess-mode="${mode}"]`).click();
    await waitPostprocessMode(page, mode);
    const text = await page.locator('#postprocess-footnote').inputValue();
    assert.ok(text.trim().length > 0, `${mode} preset footnote must be non-empty`);
    const lines = await page.evaluate(async (rawText) => {
      const {layoutFootnoteText} = await import('/src/poster/psd-export.js');
      const {DEFAULT_FOOTNOTE_STYLE} = await import('/src/poster/postprocess-model.js');
      const ctx = document.querySelector('#postprocess-canvas').getContext('2d');
      return layoutFootnoteText(ctx, rawText, DEFAULT_FOOTNOTE_STYLE)?.lines ?? [];
    }, text);
    assert.ok(lines.length >= 1 && lines.length <= 2, `${mode} preset wrapped to ${lines.length} lines: ${JSON.stringify(lines)}`);
  }

  // Upload dark background so white fill and colored outside stroke stand out clearly in Canvas pixels.
  const darkBg = await makeSolidPng(page, 1200, 1800, '#102030');
  await uploadToInput(page, '#bg-file-input', 'dark-bg.png', darkBg);

  // Set a 2-line footnote where line 1 is much longer than line 2 to verify left-aligned block anchored on right edge.
  await page.locator('#postprocess-footnote').fill('第一行用于检验左对齐块整体右缘收边效果\n短二行');

  const pixelAudit = await page.evaluate(async () => {
    const {DEFAULT_FOOTNOTE_STYLE} = await import('/src/poster/postprocess-model.js');
    const {hexToRgb} = await import('/src/poster/psd-export.js');
    const strokeHex = DEFAULT_FOOTNOTE_STYLE?.strokeColor ?? DEFAULT_FOOTNOTE_STYLE?.stroke?.color ?? '#d89b7e';
    const strokeRgb = hexToRgb(strokeHex);

    const canvas = document.querySelector('#postprocess-canvas');
    const ctx = canvas.getContext('2d');
    const bandTop = 1650;
    const bandHeight = 150;
    const img = ctx.getImageData(0, bandTop, 1200, bandHeight).data;
    const isBg = (r, g, b) => Math.abs(r - 16) <= 6 && Math.abs(g - 32) <= 6 && Math.abs(b - 48) <= 6;
    const isWhite = (r, g, b) => r >= 240 && g >= 240 && b >= 240;
    const isStroke = (r, g, b) => Math.hypot(r - strokeRgb.r, g - strokeRgb.g, b - strokeRgb.b) < 55;

    let whiteCount = 0;
    let strokeCount = 0;
    const rowRanges = [];
    for (let y = 0; y < bandHeight; y += 1) {
      let minX = Infinity;
      let maxX = -1;
      for (let x = 200; x < 1200; x += 1) {
        const idx = (y * 1200 + x) * 4;
        const r = img[idx];
        const g = img[idx + 1];
        const b = img[idx + 2];
        if (isBg(r, g, b)) continue;
        if (isWhite(r, g, b)) {
          whiteCount += 1;
        } else if (isStroke(r, g, b)) {
          strokeCount += 1;
        }
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
      if (maxX >= 0) rowRanges.push({y: bandTop + y, minX, maxX});
    }

    // Split painted rows into line 1 (top cluster) and line 2 (bottom cluster) using the largest vertical gap.
    let splitIdx = Math.floor(rowRanges.length / 2);
    let maxGap = -1;
    for (let i = 1; i < rowRanges.length; i += 1) {
      const gap = rowRanges[i].y - rowRanges[i - 1].y;
      if (gap > maxGap) {
        maxGap = gap;
        splitIdx = i;
      }
    }
    const line1 = rowRanges.slice(0, splitIdx);
    const line2 = rowRanges.slice(splitIdx);
    const stats = (rows) => ({
      minX: Math.min(...rows.map((r) => r.minX)),
      maxX: Math.max(...rows.map((r) => r.maxX)),
      count: rows.length,
    });
    return {
      whiteCount,
      strokeCount,
      line1: line1.length ? stats(line1) : null,
      line2: line2.length ? stats(line2) : null,
    };
  });

  assert.ok(pixelAudit.whiteCount > 100, `expected white footnote glyph pixels on canvas, got ${pixelAudit.whiteCount}`);
  assert.ok(pixelAudit.strokeCount > 80, `expected colored outside stroke pixels around footnote glyphs, got ${pixelAudit.strokeCount}`);
  assert.ok(pixelAudit.line1 && pixelAudit.line2, `expected 2 rendered lines in footer band: ${JSON.stringify(pixelAudit)}`);
  assert.ok(
    Math.abs(pixelAudit.line1.minX - pixelAudit.line2.minX) <= 14,
    `left-block alignment requires line 1 and line 2 to share the same left edge: ${JSON.stringify(pixelAudit)}`,
  );
  assert.ok(
    pixelAudit.line1.maxX - pixelAudit.line2.maxX >= 100,
    `short line 2 must NOT be flush-right when left-block aligned: ${JSON.stringify(pixelAudit)}`,
  );

  // Export layered PSD and verify TySh metadata + effects.stroke.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#download-postprocess-psd').click(),
  ]);
  const psdBytes = await readFile(await download.path());
  const psdMeta = await page.evaluate(async (b64) => {
    const {readPsd} = await import('/src/vendor/ag-psd/ag-psd.mjs');
    const psd = readPsd(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), {useImageData: true});
    const textLayer = psd.children.find((l) => l.text);
    const stroke = textLayer?.effects?.stroke?.find((s) => s.enabled !== false) || null;
    return {
      fontSize: textLayer?.text?.style?.fontSize,
      leading: textLayer?.text?.style?.leading,
      tracking: textLayer?.text?.style?.tracking,
      fontName: textLayer?.text?.style?.font?.name,
      justification: textLayer?.text?.paragraphStyle?.justification,
      fillColor: textLayer?.text?.style?.fillColor,
      strokePosition: stroke?.position,
      strokeSize: typeof stroke?.size === 'object' ? stroke?.size?.value : stroke?.size,
    };
  }, psdBytes.toString('base64'));

  assert.equal(psdMeta.fontSize, 30);
  assert.equal(psdMeta.leading, 36);
  assert.equal(psdMeta.tracking, 100);
  assert.match(psdMeta.fontName ?? '', /NotoSansSC.*Bold/i);
  assert.equal(psdMeta.justification, 'left');
  assert.ok(psdMeta.fillColor?.r >= 250 && psdMeta.fillColor?.g >= 250 && psdMeta.fillColor?.b >= 250);
  assert.equal(psdMeta.strokePosition, 'outside');
  assert.equal(psdMeta.strokeSize, 4);
});

scenario('logo defaults to top-left brand block, clips strictly to 0..344 x 0..146 in Canvas & PSD, and supports toggle (#73)', async (page) => {
  await openPostprocess(page);
  await waitPostprocessMode(page, 'red');

  assert.equal(await page.locator('#logo-x').inputValue(), '0');
  assert.equal(await page.locator('#logo-y').inputValue(), '0');
  assert.equal(await page.locator('#logo-width').inputValue(), '344');

  const squareLogo = await makeSolidPng(page, 400, 400, '#0055ff');
  await uploadToInput(page, '#logo-file-input', 'square-logo.png', squareLogo);

  const sampleCanvas = () => page.evaluate(() => {
    const ctx = document.querySelector('#postprocess-canvas').getContext('2d');
    const px = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
    return {
      inside: px(150, 70),
      belowBrand: px(150, 200),
      rightOfBrand: px(370, 70),
      outsideSpot: px(550, 550),
    };
  });
  const isBlue = ([r, g, b, a]) => a > 200 && b > 200 && r < 50 && g < 130;

  const clippedCanvas = await sampleCanvas();
  assert.ok(isBlue(clippedCanvas.inside), `expected blue logo inside brand block: ${clippedCanvas.inside}`);
  assert.equal(isBlue(clippedCanvas.belowBrand), false, `square logo overflowed below y=146: ${clippedCanvas.belowBrand}`);
  assert.equal(isBlue(clippedCanvas.rightOfBrand), false, `square logo overflowed past x=344: ${clippedCanvas.rightOfBrand}`);

  // Export PSD and verify strict clipping in PSD composite + mask/clipping/bounds on Logo layer.
  const [clippedDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#download-postprocess-psd').click(),
  ]);
  const clippedPsdBytes = await readFile(await clippedDl.path());
  const clippedPsdCheck = await page.evaluate(async (b64) => {
    const {readPsd} = await import('/src/vendor/ag-psd/ag-psd.mjs');
    const psd = readPsd(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), {useImageData: true});
    const px = (x, y) => Array.from(psd.imageData.data.slice((y * psd.width + x) * 4, (y * psd.width + x) * 4 + 4));
    const idx = psd.children.findIndex((l) => l.name === 'Logo');
    const logo = idx >= 0 ? psd.children[idx] : null;
    const prev = idx > 0 ? psd.children[idx - 1] : null;
    return {
      inside: px(150, 70),
      belowBrand: px(150, 200),
      rightOfBrand: px(370, 70),
      hasLogo: Boolean(logo),
      bounds: logo ? [logo.left, logo.top, logo.right, logo.bottom] : null,
      mask: logo?.mask ? [logo.mask.left, logo.mask.top, logo.mask.right, logo.mask.bottom] : null,
      clipping: Boolean(logo?.clipping),
      prevBounds: prev ? [prev.left, prev.top, prev.right, prev.bottom] : null,
    };
  }, clippedPsdBytes.toString('base64'));

  assert.ok(clippedPsdCheck.hasLogo, 'PSD must contain Logo layer');
  assert.ok(isBlue(clippedPsdCheck.inside), `PSD composite missing blue logo inside brand block: ${clippedPsdCheck.inside}`);
  assert.equal(isBlue(clippedPsdCheck.belowBrand), false, `PSD composite leaked logo below y=146: ${clippedPsdCheck.belowBrand}`);
  assert.equal(isBlue(clippedPsdCheck.rightOfBrand), false, `PSD composite leaked logo past x=344: ${clippedPsdCheck.rightOfBrand}`);
  const validPsdClip = (
    (clippedPsdCheck.mask && clippedPsdCheck.mask[0] >= 0 && clippedPsdCheck.mask[1] >= 0 && clippedPsdCheck.mask[2] <= 344 && clippedPsdCheck.mask[3] <= 146)
    || (clippedPsdCheck.clipping && clippedPsdCheck.prevBounds && clippedPsdCheck.prevBounds[2] <= 344 && clippedPsdCheck.prevBounds[3] <= 146)
    || (clippedPsdCheck.bounds && clippedPsdCheck.bounds[0] >= 0 && clippedPsdCheck.bounds[1] >= 0 && clippedPsdCheck.bounds[2] <= 344 && clippedPsdCheck.bounds[3] <= 146)
  );
  assert.ok(validPsdClip, `PSD Logo layer must carry brand-block mask/clipping or clipped bounds: ${JSON.stringify(clippedPsdCheck)}`);

  // Move Logo completely outside brand block (500, 500): neither Canvas nor PSD should leak blue pixels.
  await page.locator('#logo-x').fill('500');
  await page.locator('#logo-y').fill('500');
  const movedOutCanvas = await sampleCanvas();
  assert.equal(isBlue(movedOutCanvas.outsideSpot), false, `moved-out logo leaked at (550, 550): ${movedOutCanvas.outsideSpot}`);
  assert.equal(isBlue(movedOutCanvas.inside), false, `moved-out logo should not appear inside brand block: ${movedOutCanvas.inside}`);

  // Restore to (0, 0) and uncheck brand-block clip toggle: overflowing logo should now appear below y=146.
  await page.locator('#logo-x').fill('0');
  await page.locator('#logo-y').fill('0');
  const logoCard = page.locator('#logo-file-input').locator('xpath=ancestor::div[contains(@class,"postprocess-card")][1]');
  const clipToggle = logoCard.locator('input[type="checkbox"]').first();
  assert.ok((await clipToggle.count()) > 0, 'Logo card must provide a brand-block clipping checkbox');
  if (await clipToggle.isChecked()) {
    await clipToggle.uncheck();
  }
  const unclippedCanvas = await sampleCanvas();
  assert.ok(isBlue(unclippedCanvas.belowBrand), `disabling brand-block clip must allow logo below y=146: ${unclippedCanvas.belowBrand}`);
});

scenario('dual decorations render tight drop shadows on Canvas & PSD, show safe zones, and support 5-ranking collision preview (#73)', async (page) => {
  await openPostprocess(page);
  await waitPostprocessMode(page, 'red');

  // Use clean white background so tight drop shadows around decorations are clearly measurable.
  const whiteBg = await makeSolidPng(page, 1200, 1800, '#ffffff');
  await uploadToInput(page, '#bg-file-input', 'white-bg.png', whiteBg);

  const blDec = await makeSolidPng(page, 160, 160, '#ffd250', 30);
  const trDec = await makeSolidPng(page, 120, 120, '#2ec4b6', 25);

  await uploadToInput(page, '#decoration-file-input', 'maple-bl.png', blDec);

  // Locate second decoration file input semantically (any image file input other than bg/logo/decoration).
  const secondInputId = await page.evaluate(() => {
    const known = new Set(['bg-file-input', 'logo-file-input', 'decoration-file-input']);
    const inputs = [...document.querySelectorAll('input[type="file"]')].filter((el) => !known.has(el.id));
    if (!inputs.length) return null;
    if (!inputs[0].id) inputs[0].setAttribute('data-test-second-dec', '1');
    return inputs[0].id ? `#${inputs[0].id}` : '[data-test-second-dec="1"]';
  });
  assert.ok(secondInputId, 'workbench must provide a second file input for top-right foreground decoration');
  await uploadToInput(page, secondInputId, 'maple-tr.png', trDec);

  // Verify Canvas renders BOTH decorations outside top-left brand block AND renders tight drop shadow around bottom-left shape.
  const canvasAudit = await page.evaluate(() => {
    const canvas = document.querySelector('#postprocess-canvas');
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, 1200, 1800).data;
    const isYellow = (r, g, b) => r > 220 && g > 180 && b < 120;
    const isTeal = (r, g, b) => r < 90 && g > 165 && b > 155;

    let yellowCount = 0;
    let tealCount = 0;
    let brandOverlap = 0;
    let shadowDarkenedCount = 0;

    for (let y = 0; y < 1800; y += 2) {
      for (let x = 0; x < 1200; x += 2) {
        const idx = (y * 1200 + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const yHit = isYellow(r, g, b);
        const tHit = isTeal(r, g, b);
        if (yHit) yellowCount += 1;
        if (tHit) tealCount += 1;
        if ((yHit || tHit) && x < 344 && y < 146) brandOverlap += 1;
      }
    }

    // Check tight drop shadow pixels adjacent to yellow decoration on the white footer (y >= 1652).
    for (let y = 1654; y < 1796; y += 1) {
      for (let x = 2; x < 500; x += 1) {
        const idx = (y * 1200 + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        if (isYellow(r, g, b)) continue;
        // Neutral darkened gray on white background (r,g,b close to each other and noticeably < 248).
        if (r < 245 && g < 245 && b < 245 && Math.abs(r - g) < 20 && Math.abs(g - b) < 20) {
          shadowDarkenedCount += 1;
        }
      }
    }

    return {yellowCount, tealCount, brandOverlap, shadowDarkenedCount};
  });

  assert.ok(canvasAudit.yellowCount > 100, `expected bottom-left decoration pixels on canvas: ${JSON.stringify(canvasAudit)}`);
  assert.ok(canvasAudit.tealCount > 50, `expected top-right decoration pixels on canvas: ${JSON.stringify(canvasAudit)}`);
  assert.equal(canvasAudit.brandOverlap, 0, `default dual decorations must not overlap top-left brand block: ${JSON.stringify(canvasAudit)}`);
  assert.ok(canvasAudit.shadowDarkenedCount > 20, `expected tight drop shadow pixels around decoration on canvas: ${JSON.stringify(canvasAudit)}`);

  // Verify exported PSD has TWO decoration layers, both with dropShadow (distance=0, size=3px).
  const [psdDl] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#download-postprocess-psd').click(),
  ]);
  const psdBytes = await readFile(await psdDl.path());
  const decPsdLayers = await page.evaluate(async (b64) => {
    const {readPsd} = await import('/src/vendor/ag-psd/ag-psd.mjs');
    const psd = readPsd(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), {useImageData: true});
    return psd.children
      .filter((l) => !['背景', '榜单', 'Logo', '右下描述文案'].includes(l.name) && !l.text)
      .map((l) => {
        const s = l.effects?.dropShadow?.find((item) => item.enabled !== false) || null;
        return {
          name: l.name,
          hasShadow: Boolean(s),
          distance: typeof s?.distance === 'object' ? s?.distance?.value : s?.distance,
          size: typeof s?.size === 'object' ? s?.size?.value : s?.size,
        };
      });
  }, psdBytes.toString('base64'));

  assert.equal(decPsdLayers.length, 2, `expected 2 decoration layers in PSD: ${JSON.stringify(decPsdLayers)}`);
  for (const layer of decPsdLayers) {
    assert.equal(layer.hasShadow, true, `PSD layer ${layer.name} missing dropShadow`);
    assert.equal(layer.distance, 0, `PSD layer ${layer.name} dropShadow distance must be 0`);
    assert.equal(layer.size, 3, `PSD layer ${layer.name} dropShadow size must be 3px`);
  }

  // Verify cross-ranking safe-zone reference guide control exists and affects preview overlay/canvas.
  const safeZoneControl = page.locator('label, button').filter({hasText: /安全区|参考线|防撞/}).first();
  assert.ok((await safeZoneControl.count()) > 0, 'workbench must provide a cross-ranking safe-zone guide control');
  const beforeSafeShot = await page.locator('#postprocess-canvas').evaluate((c) => c.toDataURL());
  const checkboxInside = safeZoneControl.locator('input[type="checkbox"]');
  if (await checkboxInside.count()) {
    if (!(await checkboxInside.isChecked())) await checkboxInside.check();
  } else {
    await safeZoneControl.click();
  }
  const hasVisibleSafeOverlay = await page.evaluate((prevDataUrl) => {
    const afterDataUrl = document.querySelector('#postprocess-canvas').toDataURL();
    if (afterDataUrl !== prevDataUrl) return true;
    const overlays = [...document.querySelectorAll('[class*="safe"], [data-safe-zone], svg, .poster-canvas-frame *')];
    return overlays.some((el) => {
      if (el.id === 'postprocess-canvas') return false;
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 20 && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
    });
  }, beforeSafeShot);
  assert.ok(hasVisibleSafeOverlay, 'enabling cross-ranking safe-zone guide must visibly display safe-zone guides');

  // Verify 5-ranking thumbnail collision check covers all 5 main rankings (including longest subtitle & VS SCORE RANK).
  const alreadyVisiblePreviews = await page.evaluate(() => (
    [...document.querySelectorAll('canvas')].filter((c) => c.id !== 'postprocess-canvas' && c.width > 0 && c.height > 0).length
  ));
  if (alreadyVisiblePreviews < 5) {
    const fiveCheckTrigger = page.locator('button, summary').filter({hasText: /五榜|联动|防撞检查|缩略/}).first();
    if (await fiveCheckTrigger.count()) {
      const isOpenSummary = await fiveCheckTrigger.evaluate((el) => (
        el.tagName === 'SUMMARY' && Boolean(el.closest('details')?.open)
      ));
      if (!isOpenSummary) await fiveCheckTrigger.click();
    }
  }
  await page.waitForFunction(() => {
    const canvases = [...document.querySelectorAll('canvas')].filter((c) => c.id !== 'postprocess-canvas' && c.width > 0 && c.height > 0);
    const imgs = [...document.querySelectorAll('img')].filter((img) => img.naturalWidth > 0 && /榜|红|黑|争议|喜爱|偏差|bgm|favorite/i.test(img.alt + (img.closest('[data-mode], figure, li, div')?.textContent || '')));
    return canvases.length >= 5 || imgs.length >= 5;
  }, {timeout: 15000});

  const fiveSummary = await page.evaluate(() => {
    const bodyText = document.body.innerText;
    const extraCanvases = [...document.querySelectorAll('canvas')].filter((c) => c.id !== 'postprocess-canvas' && c.width > 0 && c.height > 0).length;
    const extraImgs = [...document.querySelectorAll('img')].filter((img) => img.naturalWidth > 0).length;
    return {
      previewCount: Math.max(extraCanvases, extraImgs),
      mentionsBgmDev: /BGM|偏差|MOST ABOVE BANGUMI/i.test(bodyText),
      mentionsFavorite: /喜爱|VS SCORE RANK/i.test(bodyText),
    };
  });
  assert.ok(fiveSummary.previewCount >= 5, `expected at least 5 ranking collision thumbnails, got ${JSON.stringify(fiveSummary)}`);
  assert.ok(fiveSummary.mentionsBgmDev && fiveSummary.mentionsFavorite, `5-ranking collision check must cover BGM deviation and Favorite rankings`);
});

scenario('background upload recommends 4-6 clean header colors avoiding muddy ochre and #FF6671, with one-click canvas sync (#74)', async (page) => {
  await openPostprocess(page);
  await waitPostprocessMode(page, 'red');

  // Image A: Multicolor palette containing crisp sky/autumn tones PLUS muddy brown-yellow (#B86F3A / #B87A3C) and #FF6671 pink traps.
  const trapBgB64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 1800;
    const ctx = canvas.getContext('2d');
    const stripes = [
      [0, 320, '#4E6B8A'],
      [320, 280, '#B86F3A'],
      [600, 240, '#B87A3C'],
      [840, 260, '#FF6671'],
      [1100, 350, '#C4532D'],
      [1450, 350, '#2D5A4C'],
    ];
    for (const [y, h, color] of stripes) {
      ctx.fillStyle = color;
      ctx.fillRect(0, y, 1200, h);
    }
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await uploadToInput(page, '#bg-file-input', 'multicolor-traps.png', Buffer.from(trapBgB64, 'base64'));

  const validateSwatches = (swatches, label) => {
    assert.ok(
      swatches.length >= 4 && swatches.length <= 6,
      `${label}: expected 4-6 recommended header swatches, got ${swatches.length}: ${JSON.stringify(swatches)}`,
    );
    const uniqueHexes = new Set(swatches.map((s) => s.hex));
    assert.equal(uniqueHexes.size, swatches.length, `${label}: recommended swatches must be distinct: ${JSON.stringify(swatches)}`);

    for (const {hex} of swatches) {
      assert.ok(
        colorDistance(hex, '#b86f3a') > 35 && colorDistance(hex, '#b87a3c') > 35,
        `${label}: swatch ${hex} is too close to muddy brown-yellow (#B86F3A / #B87A3C)`,
      );
      assert.ok(
        colorDistance(hex, '#ff6671') > 65,
        `${label}: swatch ${hex} clashes with brand block pink #FF6671`,
      );
      const contrast = contrastWithWhite(hex);
      assert.ok(
        contrast >= 3.5,
        `${label}: swatch ${hex} lacks white-text contrast (ratio=${contrast.toFixed(2)})`,
      );
    }
  };

  const swatchesA = await extractHeaderPaletteSwatches(page);
  validateSwatches(swatchesA, 'multicolor trap background');

  // Click one recommended swatch and verify header hex input + Canvas title bar update immediately.
  const currentHex = (await page.locator('#header-bg-hex').inputValue()).toLowerCase();
  const targetSwatch = swatchesA.find((s) => s.hex !== currentHex) || swatchesA[0];
  await page.evaluate((targetIdx) => {
    const hexInput = document.querySelector('#header-bg-hex');
    const card = hexInput?.closest('.postprocess-card') || hexInput?.closest('section') || document.body;
    const buttons = [...card.querySelectorAll('button, [role="button"]')].filter((el) => {
      if (el.id === 'reset-header-bg') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    buttons[targetIdx].click();
  }, targetSwatch.index);

  assert.equal((await page.locator('#header-bg-hex').inputValue()).toLowerCase(), targetSwatch.hex);
  const titleBarRgb = await page.evaluate(() => {
    const ctx = document.querySelector('#postprocess-canvas').getContext('2d');
    const px = ctx.getImageData(400, 20, 1, 1).data;
    return [px[0], px[1], px[2]];
  });
  assert.deepEqual(titleBarRgb, rgbFromHex(targetSwatch.hex));

  // Image B: Low-saturation near-solid misty landscape must STILL produce 4-6 clean high-contrast recommendations.
  const lowSatB64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 1800;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 1800);
    grad.addColorStop(0, '#d2d8de');
    grad.addColorStop(0.5, '#c4ccd4');
    grad.addColorStop(1, '#b6c0ca');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1200, 1800);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await uploadToInput(page, '#bg-file-input', 'low-sat-mist.png', Buffer.from(lowSatB64, 'base64'));

  const swatchesB = await extractHeaderPaletteSwatches(page);
  validateSwatches(swatchesB, 'low-saturation landscape background');
});

scenario('large wide background (2400x1800) supports interactive mouse drag and zoom cropping to frame a scenery corner (#74)', async (page) => {
  await openPostprocess(page);
  await waitPostprocessMode(page, 'red');

  // Build a 2400x1800 4-quadrant image so panning/zooming into a corner unmistakably changes footer pixels.
  const quadBgB64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2400;
    canvas.height = 1800;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#c1121f'; // top-left
    ctx.fillRect(0, 0, 1200, 900);
    ctx.fillStyle = '#2a9d8f'; // top-right
    ctx.fillRect(1200, 0, 1200, 900);
    ctx.fillStyle = '#6a4c93'; // bottom-left
    ctx.fillRect(0, 900, 1200, 900);
    ctx.fillStyle = '#1d4ed8'; // bottom-right scenery corner
    ctx.fillRect(1200, 900, 1200, 900);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await uploadToInput(page, '#bg-file-input', 'wide-scenery-2400x1800.png', Buffer.from(quadBgB64, 'base64'));

  const snapshotFooter = () => page.evaluate(() => {
    const ctx = document.querySelector('#postprocess-canvas').getContext('2d');
    const px = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
    return {
      leftFooter: px(120, 1720),
      midFooter: px(600, 1720),
      rightFooter: px(1080, 1720),
      bgX: document.querySelector('#bg-x')?.value,
      bgY: document.querySelector('#bg-y')?.value,
      bgScale: document.querySelector('#bg-scale')?.value,
    };
  });

  const beforeDrag = await snapshotFooter();

  // Trigger interactive background crop if a dedicated button/toggle exists; otherwise interact directly with canvas.
  const bgCard = page.locator('#bg-file-input').locator('xpath=ancestor::div[contains(@class,"postprocess-card")][1]');
  const cropTrigger = bgCard.locator('button').filter({hasText: /裁切|构图|风景|拖拽|定位|调整/}).first();
  if (await cropTrigger.count()) {
    await cropTrigger.click();
  }

  // Locate visible interactive crop surface (modal/dialog/cropper viewport if opened, otherwise main preview canvas).
  const openDialog = page.locator('dialog[open], [role="dialog"]:visible, .poster-crop-dialog:visible, [class*="crop-dialog"]:visible, [class*="modal"]:visible').first();
  const hasDialog = (await openDialog.count()) > 0;
  const surface = hasDialog
    ? openDialog.locator('.cropper-container, canvas, [class*="viewport"], [class*="crop"]').first()
    : page.locator('.cropper-container:visible, #postprocess-canvas').first();
  await surface.waitFor({state: 'visible'});
  const box = await surface.boundingBox();
  assert.ok(box && box.width > 100 && box.height > 100, 'interactive background crop surface must be visible');

  // Zoom in (using crop zoom slider inside dialog if present, otherwise wheel zoom over the surface).
  if (hasDialog) {
    const zoomSlider = openDialog.locator('input[type="range"]').first();
    if (await zoomSlider.count()) {
      await zoomSlider.evaluate((el) => {
        el.value = String(Math.min(Number(el.max || 4), Math.max(Number(el.min || 1), 2.2)));
        el.dispatchEvent(new Event('input', {bubbles: true}));
        el.dispatchEvent(new Event('change', {bubbles: true}));
      });
    }
  } else {
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6);
    await page.mouse.wheel(0, -300);
  }

  // Perform a real mouse drag leftward & upward to pull the bottom-right blue scenery corner into the viewport.
  const startX = box.x + box.width * 0.75;
  const startY = box.y + box.height * 0.75;
  const endX = box.x + box.width * 0.15;
  const endY = box.y + box.height * 0.2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(endX, endY, {steps: 10});
  await page.mouse.up();

  if (hasDialog) {
    const confirmBtn = openDialog.locator('button').filter({hasText: /完成|确定|应用|保存/}).first();
    if (await confirmBtn.count()) await confirmBtn.click();
    await openDialog.waitFor({state: 'hidden'}).catch(() => {});
  }
  await waitIdle(page);

  const afterDrag = await snapshotFooter();
  const transformChanged = (
    afterDrag.bgX !== beforeDrag.bgX
    || afterDrag.bgY !== beforeDrag.bgY
    || afterDrag.bgScale !== beforeDrag.bgScale
  );
  const footerPixelsChanged = (
    JSON.stringify(afterDrag.leftFooter) !== JSON.stringify(beforeDrag.leftFooter)
    || JSON.stringify(afterDrag.midFooter) !== JSON.stringify(beforeDrag.midFooter)
    || JSON.stringify(afterDrag.rightFooter) !== JSON.stringify(beforeDrag.rightFooter)
  );

  assert.ok(
    transformChanged || footerPixelsChanged,
    `mouse drag/zoom must update background framing and canvas pixels: before=${JSON.stringify(beforeDrag)} after=${JSON.stringify(afterDrag)}`,
  );
  assert.ok(
    footerPixelsChanged,
    `canvas footer pixels must visibly update after interactive drag/zoom: before=${JSON.stringify(beforeDrag)} after=${JSON.stringify(afterDrag)}`,
  );
});

scenario('batch export outputs valid 1200x1800 PNGs for multiple saved rankings with shared packaging applied (#74)', async (page) => {
  await openPostprocess(page);

  // Seed 3 saved rankings with distinct titles via the local backend API.
  const targetModes = [
    ['red', '/samples/sample.json', '批量验收-红榜 TOP 10'],
    ['favorite', '/samples/sample-favorite.json', '批量验收-喜爱榜 TOP 10'],
    ['bgm-deviation', '/samples/sample-bgm-deviation.json', '批量验收-BGM 评分偏差'],
  ];
  await page.evaluate(async (modes) => {
    for (const [mode, samplePath, title] of modes) {
      const sample = await (await fetch(samplePath)).json();
      const project = {
        ...sample,
        mode,
        title,
        items: (sample.items || []).map(({imageAsset, imageName, imageUrl, crop, brightness, ...rest}, idx) => ({
          ...rest,
          id: rest.id || `${mode}-${idx + 1}`,
          visualId: '',
        })),
      };
      const current = await (await fetch(`/api/poster/state?mode=${encodeURIComponent(mode)}`)).json();
      const res = await fetch(`/api/poster/state?mode=${encodeURIComponent(mode)}`, {
        method: 'PUT',
        headers: {'content-type': 'application/json'},
        body: JSON.stringify({project, revision: current.revision}),
      });
      if (!res.ok) throw new Error(`seed ${mode} failed: ${await res.text()}`);
    }
  }, targetModes);

  await page.reload();
  await page.locator('#postprocess-workspace').waitFor({state: 'visible'});
  await waitPostprocessMode(page, 'red');

  // Apply distinctive shared packaging across all rankings.
  await page.locator('#header-bg-hex').fill('#264653');
  const tealBg = await makeSolidPng(page, 1200, 1800, '#2a9d8f');
  await uploadToInput(page, '#bg-file-input', 'shared-bg.png', tealBg);
  const yellowLogo = await makeSolidPng(page, 344, 146, '#e9c46a');
  await uploadToInput(page, '#logo-file-input', 'shared-logo.png', yellowLogo);

  // Locate batch export control semantically.
  const batchTrigger = page.locator('button').filter({hasText: /批量导出|整套导出|导出全部|导出已选|打包导出/}).first();
  assert.ok((await batchTrigger.count()) > 0, 'workbench must provide a batch export button for exporting multiple rankings');

  // If inline mode checkboxes exist inside the same container as batchTrigger, ensure our 3 saved modes are checked.
  const inlineContainer = batchTrigger.locator('xpath=ancestor::*[self::section or contains(@class,"card") or contains(@class,"batch")][1]');
  if (await inlineContainer.count()) {
    const inlineBoxes = inlineContainer.locator('input[type="checkbox"]');
    const inlineCount = await inlineBoxes.count();
    for (let i = 0; i < inlineCount; i += 1) {
      const cb = inlineBoxes.nth(i);
      const labelText = await cb.evaluate((el) => el.closest('label')?.textContent || el.value || el.name || '');
      if (/红榜|喜爱|BGM|偏差|red|favorite|bgm-deviation/i.test(labelText)) {
        if (!(await cb.isChecked())) await cb.check();
      }
    }
  }

  const downloads = [];
  page.on('download', (dl) => downloads.push(dl));

  await batchTrigger.click();

  // If clicking opened a batch selection modal/dialog, ensure our 3 saved modes are checked and trigger its export button.
  const dialog = page.locator('dialog[open], [role="dialog"]:visible, [class*="modal"]:visible').first();
  if (await dialog.count()) {
    const checkboxes = dialog.locator('input[type="checkbox"]');
    const cbCount = await checkboxes.count();
    for (let i = 0; i < cbCount; i += 1) {
      const cb = checkboxes.nth(i);
      const labelText = await cb.evaluate((el) => el.closest('label')?.textContent || el.value || el.name || '');
      if (/红榜|喜爱|BGM|偏差|red|favorite|bgm-deviation/i.test(labelText)) {
        if (!(await cb.isChecked())) await cb.check();
      }
    }
    const confirmExport = dialog.locator('button').filter({hasText: /导出|开始|下载|打包/}).first();
    assert.ok((await confirmExport.count()) > 0, 'batch export dialog must contain a confirm export button');
    await confirmExport.click();
  }

  // Wait for either 1 ZIP archive OR >= 3 PNG downloads.
  const deadline = Date.now() + 25000;
  let pngFiles = [];
  while (Date.now() < deadline) {
    if (downloads.length > 0) {
      const first = downloads[0];
      const firstPath = await first.path();
      if (firstPath) {
        const firstBytes = await readFile(firstPath);
        if (firstBytes.length >= 4 && firstBytes.readUInt32LE(0) === 0x04034b50) {
          const entries = readZipEntries(firstBytes);
          pngFiles = entries.filter((e) => /\.png$/i.test(e.name)).map((e) => ({name: e.name, bytes: e.data}));
          break;
        }
      }
      if (downloads.length >= 3) {
        const resolved = [];
        for (const dl of downloads) {
          const filePath = await dl.path();
          if (filePath) {
            const bytes = await readFile(filePath);
            if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
              resolved.push({name: dl.suggestedFilename(), bytes});
            }
          }
        }
        if (resolved.length >= 3) {
          pngFiles = resolved;
          break;
        }
      }
    }
    await page.waitForTimeout(200);
  }

  assert.ok(pngFiles.length >= 3, `expected at least 3 exported PNGs (in ZIP or multi-file download), got ${pngFiles.length}`);

  const digests = new Set();
  for (const file of pngFiles) {
    assert.equal(file.bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${file.name} must be a valid PNG`);
    digests.add(createHash('sha256').update(file.bytes).digest('hex'));
    const decoded = await decodePngPixels(page, file.bytes, [
      ['titleBar', 400, 20],
      ['logoBrand', 100, 60],
      ['footerBg', 150, 1720],
    ]);
    assert.equal(decoded.width, 1200, `${file.name} width must be 1200`);
    assert.equal(decoded.height, 1800, `${file.name} height must be 1800`);
    assert.deepEqual(decoded.samples.titleBar, [38, 70, 83, 255], `${file.name} must apply shared headerBackgroundColor #264653`);
    assert.deepEqual(decoded.samples.logoBrand.slice(0, 3), [233, 196, 106], `${file.name} must apply shared Logo`);
    assert.deepEqual(decoded.samples.footerBg.slice(0, 3), [42, 157, 143], `${file.name} must apply shared background`);
  }

  assert.ok(digests.size >= 3, `exported batch PNGs must render distinct rankings, got only ${digests.size} unique image(s)`);
});

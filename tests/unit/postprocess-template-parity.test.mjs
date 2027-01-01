import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readPsd} from '../../web/src/vendor/ag-psd/ag-psd.mjs';
import {
  DEFAULT_FOOTNOTE_STYLE,
  POSTPROCESS_DEFAULTS,
  normalizePosterPostprocess,
  presetFootnoteForProject,
} from '../../web/src/poster/postprocess-model.js';
import {
  PSD_LAYER_NAMES,
  activePostprocessLayers,
  buildLayeredPsd,
  computeBackgroundDrawRect,
  hexToRgb,
  layoutFootnoteText,
  renderPostprocessPreview,
} from '../../web/src/poster/psd-export.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

function parseCssColor(style) {
  const str = String(style ?? '').trim().toLowerCase();
  if (str.startsWith('#') && str.length === 7) {
    return [
      Number.parseInt(str.slice(1, 3), 16),
      Number.parseInt(str.slice(3, 5), 16),
      Number.parseInt(str.slice(5, 7), 16),
      255,
    ];
  }
  if (str.startsWith('#') && str.length === 4) {
    return [
      Number.parseInt(str[1] + str[1], 16),
      Number.parseInt(str[2] + str[2], 16),
      Number.parseInt(str[3] + str[3], 16),
      255,
    ];
  }
  const rgba = str.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/);
  if (rgba) {
    return [
      Math.round(Number(rgba[1])),
      Math.round(Number(rgba[2])),
      Math.round(Number(rgba[3])),
      rgba[4] === undefined ? 255 : Math.round(Number(rgba[4]) * 255),
    ];
  }
  return [0, 0, 0, 0];
}

function createMockPixelCanvas(width = 1200, height = 1800) {
  let w = Math.max(1, Math.round(width));
  let h = Math.max(1, Math.round(height));
  let data = new Uint8ClampedArray(w * h * 4);

  let state = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    filter: 'none',
    font: '16px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineWidth: 1,
    lineJoin: 'miter',
    miterLimit: 10,
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    clipRect: {x0: 0, y0: 0, x1: w, y1: h},
  };
  const stack = [];
  let pendingRect = null;

  function blendPixel(px, py, r, g, b, a) {
    if (px < state.clipRect.x0 || px >= state.clipRect.x1 || py < state.clipRect.y0 || py >= state.clipRect.y1) {
      return;
    }
    if (px < 0 || px >= w || py < 0 || py >= h) return;
    const srcA = (a / 255) * state.globalAlpha;
    if (srcA <= 0) return;
    const idx = (py * w + px) * 4;
    const dstA = data[idx + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0) return;
    data[idx] = Math.round((r * srcA + data[idx] * dstA * (1 - srcA)) / outA);
    data[idx + 1] = Math.round((g * srcA + data[idx + 1] * dstA * (1 - srcA)) / outA);
    data[idx + 2] = Math.round((b * srcA + data[idx + 2] * dstA * (1 - srcA)) / outA);
    data[idx + 3] = Math.round(outA * 255);
  }

  const ctx = {
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v) { state.globalAlpha = Number(v); },
    get filter() { return state.filter; },
    set filter(v) { state.filter = v; },
    get font() { return state.font; },
    set font(v) { state.font = v; },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = Number(v); },
    get lineJoin() { return state.lineJoin; },
    set lineJoin(v) { state.lineJoin = v; },
    get miterLimit() { return state.miterLimit; },
    set miterLimit(v) { state.miterLimit = Number(v); },
    get shadowColor() { return state.shadowColor; },
    set shadowColor(v) { state.shadowColor = v; },
    get shadowBlur() { return state.shadowBlur; },
    set shadowBlur(v) { state.shadowBlur = Number(v); },
    get shadowOffsetX() { return state.shadowOffsetX; },
    set shadowOffsetX(v) { state.shadowOffsetX = Number(v); },
    get shadowOffsetY() { return state.shadowOffsetY; },
    set shadowOffsetY(v) { state.shadowOffsetY = Number(v); },
    save() {
      stack.push({...state, clipRect: {...state.clipRect}});
    },
    restore() {
      if (stack.length) state = stack.pop();
    },
    beginPath() {
      pendingRect = null;
    },
    rect(rx, ry, rw, rh) {
      pendingRect = {
        x0: Math.round(rx),
        y0: Math.round(ry),
        x1: Math.round(rx + rw),
        y1: Math.round(ry + rh),
      };
    },
    clip() {
      if (!pendingRect) return;
      state.clipRect = {
        x0: Math.max(state.clipRect.x0, pendingRect.x0),
        y0: Math.max(state.clipRect.y0, pendingRect.y0),
        x1: Math.min(state.clipRect.x1, pendingRect.x1),
        y1: Math.min(state.clipRect.y1, pendingRect.y1),
      };
    },
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    translate() {},
    scale() {},
    createLinearGradient() {
      return {addColorStop() {}};
    },
    measureText(text) {
      const sizeMatch = String(state.font).match(/(\d+(?:\.\d+)?)px/);
      const px = sizeMatch ? Number(sizeMatch[1]) : 16;
      let units = 0;
      for (const ch of String(text ?? '')) {
        units += ch.charCodeAt(0) > 0xff ? 1 : 0.56;
      }
      return {
        width: units * px,
        actualBoundingBoxAscent: px * 0.8,
        actualBoundingBoxDescent: px * 0.2,
      };
    },
    clearRect(x, y, rw, rh) {
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(w, Math.ceil(x + rw));
      const y1 = Math.min(h, Math.ceil(y + rh));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const idx = (py * w + px) * 4;
          data[idx] = 0;
          data[idx + 1] = 0;
          data[idx + 2] = 0;
          data[idx + 3] = 0;
        }
      }
    },
    fillRect(x, y, rw, rh) {
      if (typeof state.fillStyle !== 'string') return;
      const [r, g, b, a] = parseCssColor(state.fillStyle);
      if (a === 0) return;
      const x0 = Math.max(state.clipRect.x0, Math.floor(x));
      const y0 = Math.max(state.clipRect.y0, Math.floor(y));
      const x1 = Math.min(state.clipRect.x1, Math.ceil(x + rw));
      const y1 = Math.min(state.clipRect.y1, Math.ceil(y + rh));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          blendPixel(px, py, r, g, b, a);
        }
      }
    },
    fillText() {},
    strokeText() {},
    drawImage(image, ...args) {
      if (!image) return;
      const srcW = Number(image.naturalWidth || image.width || 0);
      const srcH = Number(image.naturalHeight || image.height || 0);
      if (!srcW || !srcH) return;
      let sx = 0;
      let sy = 0;
      let sw = srcW;
      let sh = srcH;
      let dx = 0;
      let dy = 0;
      let dw = srcW;
      let dh = srcH;
      if (args.length === 2) {
        [dx, dy] = args;
      } else if (args.length === 4) {
        [dx, dy, dw, dh] = args;
      } else if (args.length === 8) {
        [sx, sy, sw, sh, dx, dy, dw, dh] = args;
      }
      if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) return;
      const srcPixels = image._pixels || image.getContext?.('2d')?.getImageData(0, 0, srcW, srcH)?.data;
      if (!srcPixels) return;

      const x0 = Math.max(state.clipRect.x0, Math.floor(dx));
      const y0 = Math.max(state.clipRect.y0, Math.floor(dy));
      const x1 = Math.min(state.clipRect.x1, Math.ceil(dx + dw));
      const y1 = Math.min(state.clipRect.y1, Math.ceil(dy + dh));
      for (let py = y0; py < y1; py += 1) {
        const srcY = Math.min(srcH - 1, Math.max(0, Math.floor(sy + ((py - dy) / dh) * sh)));
        for (let px = x0; px < x1; px += 1) {
          const srcX = Math.min(srcW - 1, Math.max(0, Math.floor(sx + ((px - dx) / dw) * sw)));
          const sIdx = (srcY * srcW + srcX) * 4;
          const sa = srcPixels[sIdx + 3];
          if (sa === 0) continue;
          blendPixel(px, py, srcPixels[sIdx], srcPixels[sIdx + 1], srcPixels[sIdx + 2], sa);
        }
      }
    },
    getImageData(sx, sy, sw, sh) {
      if (sx === 0 && sy === 0 && sw === w && sh === h) {
        return {width: w, height: h, data: new Uint8ClampedArray(data)};
      }
      const out = new Uint8ClampedArray(sw * sh * 4);
      for (let py = 0; py < sh; py += 1) {
        for (let px = 0; px < sw; px += 1) {
          const srcY = sy + py;
          const srcX = sx + px;
          if (srcX < 0 || srcX >= w || srcY < 0 || srcY >= h) continue;
          const sIdx = (srcY * w + srcX) * 4;
          const dIdx = (py * sw + px) * 4;
          out[dIdx] = data[sIdx];
          out[dIdx + 1] = data[sIdx + 1];
          out[dIdx + 2] = data[sIdx + 2];
          out[dIdx + 3] = data[sIdx + 3];
        }
      }
      return {width: sw, height: sh, data: out};
    },
  };

  return {
    get width() { return w; },
    set width(next) {
      w = Math.max(1, Math.round(next));
      data = new Uint8ClampedArray(w * h * 4);
      state.clipRect = {x0: 0, y0: 0, x1: w, y1: h};
    },
    get height() { return h; },
    set height(next) {
      h = Math.max(1, Math.round(next));
      data = new Uint8ClampedArray(w * h * 4);
      state.clipRect = {x0: 0, y0: 0, x1: w, y1: h};
    },
    get naturalWidth() { return w; },
    get naturalHeight() { return h; },
    get _pixels() { return data; },
    getContext(kind) { return kind === '2d' ? ctx : null; },
    pixelAt(x, y) {
      const idx = (y * w + x) * 4;
      return [data[idx], data[idx + 1], data[idx + 2], data[idx + 3]];
    },
  };
}

function makeSolidImage(width, height, hexColor) {
  const canvas = createMockPixelCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = hexColor;
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

function sampleImageData(imageData, x, y) {
  const idx = (y * imageData.width + x) * 4;
  return [imageData.data[idx], imageData.data[idx + 1], imageData.data[idx + 2], imageData.data[idx + 3]];
}

function findSecondDecorationSlot(postprocess) {
  if (postprocess && typeof postprocess.decorationTopRight === 'object') return 'decorationTopRight';
  const candidate = Object.keys(postprocess || {}).find((key) => (
    key !== 'decoration'
    && /decoration|ornament|accent/i.test(key)
    && postprocess[key]
    && typeof postprocess[key] === 'object'
    && 'asset' in postprocess[key]
  ));
  return candidate || null;
}

function sampleProject(mode = 'red', thresholds = {}) {
  return {
    mode,
    title: '10月新番中期评分 TOP 10',
    subtitle: mode === 'bgm-deviation' ? 'MOST ABOVE BANGUMI / MOST BELOW BANGUMI' : 'MIDSEASON TOP 10 ANIME',
    thresholds,
    items: [
      {id: '1', title: '作品 A', score: 8.6, voters: 18, bgmScore: 7.4, favoritePoints: 40, top5Count: 10, scoreRank: 4, stdDev: 1.2, bgmStdDev: 0.9},
      {id: '2', title: '作品 B', score: 7.9, voters: 14, bgmScore: 7.5, favoritePoints: 24, top5Count: 6, scoreRank: 2, stdDev: 0.7, bgmStdDev: 1.1},
    ],
  };
}

function readStrokeStyle(style) {
  return {
    enabled: style?.strokeEnabled ?? style?.stroke?.enabled,
    width: style?.strokeWidth ?? style?.stroke?.width,
    color: style?.strokeColor ?? style?.stroke?.color,
  };
}

function readAlign(style) {
  return style?.align ?? style?.alignment ?? style?.justification;
}

function runPythonSnippet(script, args = []) {
  try {
    return execFileSync('python', ['-X', 'utf8', '-c', script, ...args], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
  } catch {
    return execFileSync('uv', [
      'run', '--no-project', '--python', '3.13', '--with-requirements', 'server/requirements.lock',
      'python', '-X', 'utf8', '-c', script, ...args,
    ], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
  }
}

test('footnote default style aligns 1:1 with real PSD template (#72)', () => {
  assert.equal(DEFAULT_FOOTNOTE_STYLE.fontSize, 30);
  assert.equal(DEFAULT_FOOTNOTE_STYLE.lineHeight, 36);
  assert.equal(DEFAULT_FOOTNOTE_STYLE.tracking, 100);
  assert.equal(DEFAULT_FOOTNOTE_STYLE.color.toLowerCase(), '#ffffff');
  assert.match(DEFAULT_FOOTNOTE_STYLE.psFontName, /NotoSansSC.*Bold/i);
  assert.match(DEFAULT_FOOTNOTE_STYLE.fontFamily, /Noto Sans SC/i);

  const stroke = readStrokeStyle(DEFAULT_FOOTNOTE_STYLE);
  assert.equal(stroke.enabled, true);
  assert.equal(stroke.width, 4);
  assert.match(String(stroke.color ?? ''), /^#[0-9a-f]{6}$/i);
  assert.notEqual(String(stroke.color ?? '').toLowerCase(), '#ffffff');

  const align = readAlign(DEFAULT_FOOTNOTE_STYLE);
  assert.ok(align === 'left-block' || align === 'left', `expected left-block or left align, got ${align}`);
  assert.ok(
    DEFAULT_FOOTNOTE_STYLE.rightX >= 1150 && DEFAULT_FOOTNOTE_STYLE.rightX <= 1180,
    `expected rightX near 1168, got ${DEFAULT_FOOTNOTE_STYLE.rightX}`,
  );

  const normalized = normalizePosterPostprocess();
  assert.equal(normalized.footnoteStyle.fontSize, 30);
  assert.equal(normalized.footnoteStyle.lineHeight, 36);
  assert.equal(normalized.footnoteStyle.tracking, 100);
  assert.equal(normalized.footnoteStyle.color.toLowerCase(), '#ffffff');
});

test('all five main ranking footnote presets stay concise (<= 2 lines) and handle threshold edge cases (#72)', () => {
  const defaultStyle = normalizePosterPostprocess().footnoteStyle;
  assert.equal(defaultStyle.fontSize, 30, 'default style must be updated to 30px before measuring line wrap');
  assert.equal(defaultStyle.tracking, 100, 'default style must include tracking=100 before measuring line wrap');

  const expectConcise = (label, text) => {
    assert.ok(typeof text === 'string' && text.trim().length > 0, `${label}: preset must be non-empty`);
    const layout = layoutFootnoteText(null, text, defaultStyle);
    assert.ok(layout, `${label}: layout must succeed`);
    assert.ok(
      layout.lines.length <= 2,
      `${label}: expected <= 2 lines at 30px/tracking=100, got ${layout.lines.length} lines: ${JSON.stringify(layout.lines)}`,
    );
    return layout;
  };

  const redDefault = presetFootnoteForProject({mode: 'red', thresholds: {scoreBgmDown: 0, scoreBgmUp: 0.7}});
  expectConcise('red default', redDefault);
  assert.match(redDefault, /0\.7/);
  assert.match(redDefault, /↑/);
  assert.match(redDefault, /→/);
  assert.match(redDefault, /↓/);

  const blackDoubleNegative = presetFootnoteForProject({
    mode: 'black',
    thresholds: {scoreBgmDown: -1.1, scoreBgmUp: -0.45},
  });
  expectConcise('black double-negative', blackDoubleNegative);
  assert.match(blackDoubleNegative, /0\.45/);
  assert.match(blackDoubleNegative, /1\.1/);
  assert.match(blackDoubleNegative, /↑/);
  assert.match(blackDoubleNegative, /→/);
  assert.match(blackDoubleNegative, /↓/);

  const bgmDefault = presetFootnoteForProject({mode: 'bgm-deviation', thresholds: {scoreBgmDown: 0, scoreBgmUp: 0.7}});
  expectConcise('bgm-deviation default', bgmDefault);
  assert.match(bgmDefault, /0\.7/);

  const bgmCustom = presetFootnoteForProject({mode: 'bgm-deviation', thresholds: {scoreBgmDown: -0.5, scoreBgmUp: 0.85}});
  expectConcise('bgm-deviation custom', bgmCustom);
  assert.match(bgmCustom, /0\.85/);
  assert.match(bgmCustom, /0\.5/);

  const favoriteDefault = presetFootnoteForProject({mode: 'favorite', thresholds: {favoriteDown: 0, favoriteUp: 5}});
  expectConcise('favorite default', favoriteDefault);
  assert.match(favoriteDefault, /5~1|5～1/);

  const favoriteCustom = presetFootnoteForProject({mode: 'favorite', thresholds: {favoriteDown: 0, favoriteUp: 7}});
  expectConcise('favorite custom up=7', favoriteCustom);
  assert.match(favoriteCustom, /7/);
  assert.notEqual(favoriteCustom, favoriteDefault, 'favorite preset must reflect current rank-difference thresholds');

  // Boundary cases where down === highFlat (flat interval has width 1) must not emit degenerate ranges like 1~1 or 0~0.
  for (const [down, up] of [[1, 2], [0, 1], [-1, 0], [2, 2]]) {
    const text = presetFootnoteForProject({mode: 'favorite', thresholds: {favoriteDown: down, favoriteUp: up}});
    expectConcise(`favorite boundary (${down}, ${up})`, text);
    assert.doesNotMatch(
      text,
      /(?:^|[^\d])([+-]?\d+)\s*[~～\-]\s*\1(?:$|[^\d])/,
      `favorite (${down}, ${up}) must not contain degenerate range: ${text}`,
    );
  }

  const controversy = presetFootnoteForProject({mode: 'controversy'});
  expectConcise('controversy', controversy);
  assert.match(controversy, /标准差|SD/i);
});

test('layered PSD footnote writes tracking=100, NotoSansSC-Bold, white fill, left-block alignment, and 4px outside stroke (#72)', () => {
  const config = normalizePosterPostprocess();
  const project = sampleProject('red', {scoreBgmDown: 0, scoreBgmUp: 0.7});

  // Verify tracking widens measured layout bounds.
  const tightLayout = layoutFootnoteText(null, '仅计入显著评分数作品测试文案', {...config.footnoteStyle, tracking: 0});
  const trackedLayout = layoutFootnoteText(null, '仅计入显著评分数作品测试文案', {...config.footnoteStyle, tracking: 100});
  assert.ok(
    trackedLayout.bounds.width > tightLayout.bounds.width + 15,
    `tracking=100 must noticeably widen footnote layout (${trackedLayout.bounds.width} vs ${tightLayout.bounds.width})`,
  );

  const {bytes} = buildLayeredPsd(project, config, {}, {createCanvas: createMockPixelCanvas});
  const parsed = readPsd(bytes, {useImageData: true});
  const textLayer = parsed.children.find((layer) => layer.text || layer.name === PSD_LAYER_NAMES.footnote);
  assert.ok(textLayer?.text, 'PSD must include an editable footnote TySh text layer');

  assert.equal(textLayer.text.style?.fontSize, 30);
  assert.equal(textLayer.text.style?.leading, 36);
  assert.equal(textLayer.text.style?.tracking, 100);
  assert.match(textLayer.text.style?.font?.name ?? '', /NotoSansSC.*Bold/i);
  assert.equal(textLayer.text.paragraphStyle?.justification, 'left');

  const fill = textLayer.text.style?.fillColor;
  assert.ok(fill && fill.r >= 250 && fill.g >= 250 && fill.b >= 250, `expected white fillColor, got ${JSON.stringify(fill)}`);

  // Left-aligned block anchored near right edge: text transform X sits near left edge, not rightX.
  const anchorX = textLayer.text.transform?.[4];
  assert.ok(
    Number.isFinite(anchorX) && anchorX < config.footnoteStyle.rightX - 100,
    `expected left-block anchorX well left of rightX (${config.footnoteStyle.rightX}), got ${anchorX}`,
  );
  assert.ok(
    textLayer.right >= config.footnoteStyle.rightX - 20 && textLayer.right <= 1200,
    `expected footnote block right edge near rightX, got ${textLayer.right}`,
  );

  const strokes = textLayer.effects?.stroke;
  assert.ok(Array.isArray(strokes) && strokes.length > 0, 'PSD footnote layer must carry effects.stroke');
  const activeStroke = strokes.find((item) => item.enabled !== false);
  assert.ok(activeStroke, 'PSD footnote effects.stroke must be enabled');
  assert.equal(activeStroke.position, 'outside');
  const strokeSize = typeof activeStroke.size === 'object' ? activeStroke.size?.value : activeStroke.size;
  assert.equal(strokeSize, 4);

  const expectedStrokeRgb = hexToRgb(readStrokeStyle(config.footnoteStyle).color);
  assert.ok(
    activeStroke.color
    && Math.abs((activeStroke.color.r ?? 0) - expectedStrokeRgb.r) <= 2
    && Math.abs((activeStroke.color.g ?? 0) - expectedStrokeRgb.g) <= 2
    && Math.abs((activeStroke.color.b ?? 0) - expectedStrokeRgb.b) <= 2,
    `stroke color mismatch: ${JSON.stringify(activeStroke.color)} vs ${JSON.stringify(expectedStrokeRgb)}`,
  );
});

test('logo defaults to top-left brand block (0..344, 0..146), clips strictly in Canvas & PSD, and stays consistent when moved out (#73)', () => {
  assert.equal(POSTPROCESS_DEFAULTS.logo.x, 0);
  assert.equal(POSTPROCESS_DEFAULTS.logo.y, 0);
  assert.equal(POSTPROCESS_DEFAULTS.logo.width, 344);

  const asset = {assetId: `${'1'.repeat(64)}.png`, fileName: 'square-logo.png', source: 'local', contentType: 'image/png'};
  const blueLogo = makeSolidImage(400, 400, '#0055ff');
  const project = sampleProject('red');

  // Case A: Oversized square logo shifted to overflow both right (344) and bottom (146) brand block edges.
  const overflowingConfig = normalizePosterPostprocess({
    headerBackgroundColor: '#1d3557',
    logo: {asset, x: 200, y: 50, width: 300, opacity: 1},
  });
  const previewCanvas = createMockPixelCanvas(1200, 1800);
  renderPostprocessPreview(previewCanvas, project, overflowingConfig, {logoImage: blueLogo}, {createCanvas: createMockPixelCanvas});

  const insideCanvas = previewCanvas.pixelAt(260, 100);
  const rightOverflowCanvas = previewCanvas.pixelAt(370, 100);
  const bottomOverflowCanvas = previewCanvas.pixelAt(260, 200);
  assert.ok(insideCanvas[2] > 200 && insideCanvas[0] < 40, `expected blue logo inside brand block, got ${insideCanvas}`);
  assert.ok(!(rightOverflowCanvas[2] > 200 && rightOverflowCanvas[0] < 40), `logo leaked past x=344 on canvas: ${rightOverflowCanvas}`);
  assert.ok(!(bottomOverflowCanvas[2] > 200 && bottomOverflowCanvas[0] < 40), `logo leaked past y=146 on canvas: ${bottomOverflowCanvas}`);

  const {bytes: clippedBytes} = buildLayeredPsd(project, overflowingConfig, {logoImage: blueLogo}, {createCanvas: createMockPixelCanvas});
  const clippedPsd = readPsd(clippedBytes, {useImageData: true});
  const compositeRight = sampleImageData(clippedPsd.imageData, 370, 100);
  const compositeBottom = sampleImageData(clippedPsd.imageData, 260, 200);
  assert.ok(!(compositeRight[2] > 200 && compositeRight[0] < 40), `logo leaked past x=344 in PSD composite: ${compositeRight}`);
  assert.ok(!(compositeBottom[2] > 200 && compositeBottom[0] < 40), `logo leaked past y=146 in PSD composite: ${compositeBottom}`);

  const logoIdx = clippedPsd.children.findIndex((layer) => layer.name === PSD_LAYER_NAMES.logo);
  assert.ok(logoIdx >= 0, 'PSD must include Logo layer');
  const logoLayer = clippedPsd.children[logoIdx];
  const hasBrandMask = Boolean(
    logoLayer.mask
    && (logoLayer.mask.left ?? 0) >= 0
    && (logoLayer.mask.top ?? 0) >= 0
    && (logoLayer.mask.right ?? 9999) <= 344
    && (logoLayer.mask.bottom ?? 9999) <= 146,
  );
  const prevLayer = logoIdx > 0 ? clippedPsd.children[logoIdx - 1] : null;
  const hasBrandClipping = Boolean(
    logoLayer.clipping === true
    && prevLayer
    && prevLayer.left >= 0 && prevLayer.top >= 0 && prevLayer.right <= 344 && prevLayer.bottom <= 146,
  );
  const hasClippedBounds = Boolean(
    logoLayer.left >= 0 && logoLayer.top >= 0 && logoLayer.right <= 344 && logoLayer.bottom <= 146,
  );
  assert.ok(
    hasBrandMask || hasBrandClipping || hasClippedBounds,
    'PSD Logo layer must preserve brand-block mask/clipping or strict 0..344 x 0..146 bounds',
  );

  // Case B: Logo moved completely outside the 0..344 x 0..146 brand block while clipping is active.
  const outsideConfig = normalizePosterPostprocess({
    headerBackgroundColor: '#1d3557',
    logo: {asset, x: 500, y: 500, width: 200, opacity: 1},
  });
  const outCanvas = createMockPixelCanvas(1200, 1800);
  renderPostprocessPreview(outCanvas, project, outsideConfig, {logoImage: blueLogo}, {createCanvas: createMockPixelCanvas});
  const outCanvasSpot = outCanvas.pixelAt(560, 560);
  assert.ok(!(outCanvasSpot[2] > 200 && outCanvasSpot[0] < 40), `moved-out logo leaked onto canvas: ${outCanvasSpot}`);

  const activeNames = activePostprocessLayers(project, outsideConfig, {logoImage: blueLogo});
  const {bytes: outBytes} = buildLayeredPsd(project, outsideConfig, {logoImage: blueLogo}, {createCanvas: createMockPixelCanvas});
  const outPsd = readPsd(outBytes, {useImageData: true});
  const outCompositeSpot = sampleImageData(outPsd.imageData, 560, 560);
  assert.ok(!(outCompositeSpot[2] > 200 && outCompositeSpot[0] < 40), `moved-out logo leaked into PSD composite: ${outCompositeSpot}`);

  const outLogoLayer = outPsd.children.find((layer) => layer.name === PSD_LAYER_NAMES.logo);
  const activeHasLogo = activeNames.includes(PSD_LAYER_NAMES.logo);
  assert.equal(Boolean(outLogoLayer), activeHasLogo, 'activePostprocessLayers and PSD children must agree on Logo layer presence when moved outside brand block');
  if (outLogoLayer) {
    const maskedOut = Boolean(
      (outLogoLayer.mask && outLogoLayer.mask.right <= 344 && outLogoLayer.mask.bottom <= 146 && (outLogoLayer.mask.defaultColor ?? 0) === 0)
      || outLogoLayer.clipping === true,
    );
    assert.ok(maskedOut, 'if moved-out Logo layer is retained in PSD, it must remain masked/clipped to the brand block');
  }
});

test('dual foreground decorations have safe defaults, legacy compatibility, and tight drop shadow (#73)', () => {
  const defaults = normalizePosterPostprocess();
  const secondSlot = findSecondDecorationSlot(defaults);
  assert.ok(secondSlot, 'postprocess schema must expose a second foreground decoration slot (e.g. decorationTopRight)');

  // Neither decoration slot default should sit inside the top-left brand block (0..344, 0..146).
  const inBrandBlock = (layer) => layer.x >= 0 && layer.x < 344 && layer.y >= 0 && layer.y < 146;
  assert.equal(inBrandBlock(defaults.decoration), false, `bottom-left decoration default must not sit in brand block: (${defaults.decoration.x}, ${defaults.decoration.y})`);
  assert.ok(defaults.decoration.y >= 1100, `bottom-left decoration default Y should sit in lower area, got ${defaults.decoration.y}`);
  assert.equal(inBrandBlock(defaults[secondSlot]), false, `top-right decoration default must not sit in brand block: (${defaults[secondSlot].x}, ${defaults[secondSlot].y})`);
  assert.ok(defaults[secondSlot].x >= 800, `top-right decoration default X should sit in right area, got ${defaults[secondSlot].x}`);

  // Legacy single-slot save must normalize cleanly without dropping existing decoration.
  const assetA = {assetId: `${'a'.repeat(64)}.png`, fileName: 'maple-bl.png', source: 'local', contentType: 'image/png'};
  const assetB = {assetId: `${'b'.repeat(64)}.png`, fileName: 'maple-tr.png', source: 'local', contentType: 'image/png'};
  const legacy = normalizePosterPostprocess({
    version: 1,
    decoration: {asset: assetA, enabled: true, scale: 0.9, x: -20, y: 1480, opacity: 0.85},
  });
  assert.equal(legacy.decoration.asset?.assetId, assetA.assetId);
  assert.equal(legacy.decoration.y, 1480);
  assert.equal(legacy[secondSlot].asset, null);

  // Both decorations export as separate PSD layers with tight drop shadow (distance=0, size=3px).
  const dualConfig = normalizePosterPostprocess({
    decoration: {asset: assetA, enabled: true, scale: 1, x: -10, y: 1450, opacity: 1},
    [secondSlot]: {asset: assetB, enabled: true, scale: 1, x: 1020, y: 90, opacity: 1},
  });
  const media = {
    decorationImage: makeSolidImage(140, 140, '#ffd250'),
    [`${secondSlot}Image`]: makeSolidImage(100, 100, '#2ec4b6'),
  };
  const {bytes} = buildLayeredPsd(sampleProject('red'), dualConfig, media, {createCanvas: createMockPixelCanvas});
  const parsed = readPsd(bytes, {useImageData: true});
  const decLayers = parsed.children.filter((layer) => (
    layer.name !== PSD_LAYER_NAMES.background
    && layer.name !== PSD_LAYER_NAMES.ranking
    && layer.name !== PSD_LAYER_NAMES.logo
    && layer.name !== PSD_LAYER_NAMES.footnote
    && !layer.text
  ));
  assert.equal(decLayers.length, 2, `expected 2 separate foreground decoration PSD layers, found ${JSON.stringify(parsed.children.map((l) => l.name))}`);

  for (const layer of decLayers) {
    const shadows = layer.effects?.dropShadow;
    assert.ok(Array.isArray(shadows) && shadows.length > 0, `decoration layer "${layer.name}" must have effects.dropShadow`);
    const activeShadow = shadows.find((item) => item.enabled !== false);
    assert.ok(activeShadow, `decoration layer "${layer.name}" dropShadow must be enabled`);
    const distance = typeof activeShadow.distance === 'object' ? activeShadow.distance?.value : activeShadow.distance;
    const size = typeof activeShadow.size === 'object' ? activeShadow.size?.value : activeShadow.size;
    assert.equal(distance, 0, `decoration layer "${layer.name}" dropShadow distance must be 0, got ${distance}`);
    assert.equal(size, 3, `decoration layer "${layer.name}" dropShadow size must be 3px, got ${size}`);
    assert.ok((activeShadow.opacity ?? 0) > 0, `decoration layer "${layer.name}" dropShadow opacity must be > 0`);
  }
});

test('poster_store.py GC retains both foreground decoration slot assets and validates second slot (#73)', () => {
  const stateTemplate = normalizePosterPostprocess();
  const secondSlot = findSecondDecorationSlot(stateTemplate) || 'decorationTopRight';
  if (!stateTemplate[secondSlot]) {
    stateTemplate[secondSlot] = {asset: null, enabled: true, scale: 1, x: 1020, y: 90, opacity: 1};
  }
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'postprocess-gc-'));
  try {
    const gcReport = JSON.parse(runPythonSnippet(`
import json, pathlib, sys
from io import BytesIO
from PIL import Image

sys.path.insert(0, str(pathlib.Path(sys.argv[1]) / "server"))
import poster_store

root = pathlib.Path(sys.argv[2])
second_slot = sys.argv[3]
state = json.loads(sys.argv[4])

def make_png(color):
    buf = BytesIO()
    Image.new("RGBA", (4, 4), color).save(buf, format="PNG")
    return buf.getvalue()

bg = poster_store.save_asset(root, "bg.png", "image/png", "local", make_png((10, 20, 30, 255)))
logo = poster_store.save_asset(root, "logo.png", "image/png", "local", make_png((20, 40, 60, 255)))
dec1 = poster_store.save_asset(root, "dec1.png", "image/png", "local", make_png((255, 200, 40, 255)))
dec2 = poster_store.save_asset(root, "dec2.png", "image/png", "local", make_png((40, 200, 180, 255)))
unused = poster_store.save_asset(root, "unused.png", "image/png", "local", make_png((120, 120, 120, 255)))

state["background"]["asset"] = bg
state["logo"]["asset"] = logo
state["decoration"]["asset"] = dec1
state[second_slot]["asset"] = dec2

rev = poster_store.save_postprocess(root, state, None)
(root / ".local" / "poster-visuals.json").write_text("[]", encoding="utf-8")
poster_store.collect_unused_assets(root)

missing_rejected = False
bad_state = json.loads(json.dumps(state))
bad_state[second_slot]["asset"] = {"assetId": "f" * 64 + ".png", "fileName": "missing.png", "source": "local", "contentType": "image/png"}
try:
    poster_store.save_postprocess(root, bad_state, rev)
except ValueError:
    missing_rejected = True

print(json.dumps({
    "bg": poster_store.asset_path(root, bg["assetId"]).is_file(),
    "logo": poster_store.asset_path(root, logo["assetId"]).is_file(),
    "dec1": poster_store.asset_path(root, dec1["assetId"]).is_file(),
    "dec2": poster_store.asset_path(root, dec2["assetId"]).is_file(),
    "unused": poster_store.asset_path(root, unused["assetId"]).is_file(),
    "missingRejected": missing_rejected,
}))
`, [REPO_ROOT, tmpDir, secondSlot, JSON.stringify(stateTemplate)]));

    assert.equal(gcReport.bg, true, 'background asset must survive GC');
    assert.equal(gcReport.logo, true, 'logo asset must survive GC');
    assert.equal(gcReport.dec1, true, 'bottom-left decoration asset must survive GC');
    assert.equal(gcReport.dec2, true, 'top-right decoration asset must survive GC');
    assert.equal(gcReport.unused, false, 'unused asset must be removed by GC');
    assert.equal(gcReport.missingRejected, true, 'save_postprocess must reject missing second-slot asset');
  } finally {
    rmSync(tmpDir, {recursive: true, force: true});
  }
});

test('large background positioning allows panning to the far scenery corner without clamping at +/-2400 (#74)', () => {
  // For a 7016x4961 (or 2400x1800) wide illustration zoomed to 3x in a 1200x1800 viewport,
  // reaching the far right corner requires an offset beyond +/-2400 (or normalized crop offsetX=1).
  const wideOffset = normalizePosterPostprocess({
    background: {fit: 'cover', scale: 3, x: -3200, y: -2600},
  }).background;
  const wideOffsetRect = computeBackgroundDrawRect(wideOffset, 7016, 4961, 1200, 1800);
  const reachedViaXY = wideOffset.x <= -3200 && wideOffsetRect.left + wideOffsetRect.width <= 1250;

  const cropNormalized = normalizePosterPostprocess({
    background: {fit: 'cover', scale: 1, crop: {zoom: 3, offsetX: 1, offsetY: 1}},
  }).background;
  const cropRect = computeBackgroundDrawRect(cropNormalized, 7016, 4961, 1200, 1800);
  const reachedViaCrop = Boolean(cropNormalized.crop) && cropRect.left + cropRect.width <= 1205 && cropRect.top + cropRect.height <= 1805;

  assert.ok(
    reachedViaXY || reachedViaCrop,
    `background must reach far scenery corner of zoomed wide image without small clamp dead-zone (x=${wideOffset.x}, wideRight=${wideOffsetRect.left + wideOffsetRect.width}, crop=${JSON.stringify(cropNormalized.crop)})`,
  );
});

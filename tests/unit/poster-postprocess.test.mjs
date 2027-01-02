import test from 'node:test';
import assert from 'node:assert/strict';
import {readPsd} from '../../web/src/vendor/ag-psd/ag-psd.mjs';
import {favoriteTrendState} from '../../web/src/poster/model.js';
import {
  DEFAULT_FOOTNOTE_STYLE,
  createDefaultPostprocess,
  extractHeaderColorSuggestions,
  normalizePosterPostprocess,
  presetFootnoteForProject,
  resetModeFootnoteToPreset,
  resolveFootnoteText,
  serializePosterPostprocess,
  setModeFootnoteText,
  suggestFootnoteStrokeColor,
} from '../../web/src/poster/postprocess-model.js';
import {buildZip, crc32} from '../../web/src/poster/zip.js';
import {
  PSD_LAYER_NAMES,
  SAFE_ZONE_RECTS,
  activePostprocessLayers,
  buildLayeredPsd,
  computeActiveDecorationBoxes,
  detectRankingCollisions,
  layoutFootnoteText,
  renderPostprocessPreview,
} from '../../web/src/poster/psd-export.js';
import {loadPosterPostprocess, savePosterPostprocess} from '../../web/src/poster/persistence.js';

function createMockCanvas(width = 1200, height = 1800) {
  let w = Math.max(1, Math.round(width));
  let h = Math.max(1, Math.round(height));
  let data = new Uint8ClampedArray(w * h * 4);
  let state = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    filter: 'none',
    font: '30px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineWidth: 1,
    lineJoin: 'round',
    miterLimit: 2,
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    clipRect: {x0: 0, y0: 0, x1: w, y1: h},
  };
  const stack = [];
  let pendingRect = null;

  function blendPixel(px, py, r, g, b, a) {
    if (px < state.clipRect.x0 || px >= state.clipRect.x1 || py < state.clipRect.y0 || py >= state.clipRect.y1) return;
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
    rect(x, y, rw, rh) {
      pendingRect = {x0: x, y0: y, x1: x + rw, y1: y + rh};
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
    setLineDash() {},
    strokeRect() {},
    createLinearGradient() {
      return {addColorStop() {}};
    },
    measureText(text) {
      let units = 0;
      for (const ch of String(text ?? '')) {
        units += ch.charCodeAt(0) > 0xff ? 1 : 0.56;
      }
      const match = String(state.font).match(/(\d+(?:\.\d+)?)px/);
      const size = match ? Number(match[1]) : 30;
      return {
        width: units * size,
        actualBoundingBoxAscent: size * 0.8,
        actualBoundingBoxDescent: size * 0.1,
      };
    },
    clearRect() {
      data.fill(0);
    },
    fillRect(x, y, rw, rh) {
      if (typeof state.fillStyle !== 'string') return;
      const m = state.fillStyle.match(/^#([0-9a-f]{6})$/i);
      if (!m) return;
      const r = Number.parseInt(m[1].slice(0, 2), 16);
      const g = Number.parseInt(m[1].slice(2, 4), 16);
      const b = Number.parseInt(m[1].slice(4, 6), 16);
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(w, Math.floor(x + rw));
      const y1 = Math.min(h, Math.floor(y + rh));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          blendPixel(px, py, r, g, b, 255);
        }
      }
    },
    fillText() {},
    strokeText() {},
    drawImage(src, dx = 0, dy = 0, dw = src.naturalWidth || src.width, dh = src.naturalHeight || src.height) {
      if (!src) return;
      const sw = src.naturalWidth || src.width || 0;
      const sh = src.naturalHeight || src.height || 0;
      const srcPixels = src._pixels || src.getContext?.('2d')?.getImageData(0, 0, sw, sh)?.data;
      if (!sw || !sh || !srcPixels) return;
      const x0 = Math.max(0, Math.floor(dx));
      const y0 = Math.max(0, Math.floor(dy));
      const x1 = Math.min(w, Math.floor(dx + dw));
      const y1 = Math.min(h, Math.floor(dy + dh));
      for (let py = y0; py < y1; py += 1) {
        const sy = Math.min(sh - 1, Math.max(0, Math.floor(((py - dy) / dh) * sh)));
        for (let px = x0; px < x1; px += 1) {
          const sx = Math.min(sw - 1, Math.max(0, Math.floor(((px - dx) / dw) * sw)));
          const sidx = (sy * sw + sx) * 4;
          blendPixel(px, py, srcPixels[sidx], srcPixels[sidx + 1], srcPixels[sidx + 2], srcPixels[sidx + 3]);
        }
      }
    },
    getImageData() {
      return {width: w, height: h, data: new Uint8ClampedArray(data)};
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
    get _pixels() { return data; },
    pixelAt(x, y) {
      const idx = (y * w + x) * 4;
      return [data[idx], data[idx + 1], data[idx + 2], data[idx + 3]];
    },
    getContext(kind) { return kind === '2d' ? ctx : null; },
  };
}

function createSolidMockImage(width, height, rgba) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4] = rgba[0];
    pixels[i * 4 + 1] = rgba[1];
    pixels[i * 4 + 2] = rgba[2];
    pixels[i * 4 + 3] = rgba[3];
  }
  return {width, height, naturalWidth: width, naturalHeight: height, _pixels: pixels};
}

test('footnote presets stay within two lines across all five main modes and dynamically substitute thresholds', () => {
  const cases = [
    {mode: 'red', thresholds: {scoreBgmDown: 0, scoreBgmUp: 0.7}, patterns: [/仅计入有显著评分数/, /高出≥0\.7分↑/, /高0~0\.7分→/, /低于BGM↓/]},
    {mode: 'red', thresholds: {scoreBgmDown: 0.35, scoreBgmUp: 0.95}, patterns: [/高出≥0\.95分↑/, /高0\.35~0\.95分→/, /不足0\.35分↓/]},
    {mode: 'black', thresholds: {scoreBgmDown: -1.1, scoreBgmUp: -0.45}, patterns: [/低≤0\.45分或高↑/, /低0\.45~1\.1分→/, /低>1\.1分↓/]},
    {mode: 'bgm-deviation', thresholds: {scoreBgmDown: -0.8, scoreBgmUp: -0.2}, patterns: [/均分差排序/, /低≤0\.2分或高↑/, /低0\.2~0\.8分→/, /低>0\.8分↓/]},
    {mode: 'controversy', patterns: [/标准差/, /分歧越明显/]},
    {mode: 'favorite', thresholds: {favoriteDown: 0, favoriteUp: 5}, patterns: [/5~1分累计/, /名次高出≥5位↑/, /高0~4位→/, /低于评分榜↓/]},
  ];

  const mockCtx = createMockCanvas(1200, 1800).getContext('2d');
  for (const item of cases) {
    const text = presetFootnoteForProject(item);
    assert.ok(text.split('\n').length <= 2, `raw preset > 2 lines for ${item.mode}: ${text}`);
    for (const pattern of item.patterns) assert.match(text, pattern);
    const layout = layoutFootnoteText(mockCtx, text, DEFAULT_FOOTNOTE_STYLE);
    assert.ok(layout && layout.lines.length <= 2, `wrapped preset > 2 lines for ${item.mode}: ${layout?.joinedText}`);
  }

  assert.equal(presetFootnoteForProject({mode: 'midseason-change'}), '');
  assert.equal(createDefaultPostprocess().logo.y, 0);
  assert.equal(createDefaultPostprocess().logo.width, 344);
  assert.equal(createDefaultPostprocess().logo.clipToBrand, true);
  assert.equal(createDefaultPostprocess().decoration.shadow, true);
  assert.equal(createDefaultPostprocess().decorationTopRight.shadow, true);
});

test('favorite footnote threshold boundaries match favoriteTrendState exactly for decimal thresholds', () => {
  // favoriteUp=4.2 -> delta>=5 is up (delta=4 is flat); favoriteDown=-1.7 -> delta<-1 (i.e. delta<=-2) is down (delta=-1 is flat).
  const mixed = {favoriteDown: -1.7, favoriteUp: 4.2};
  assert.equal(favoriteTrendState(1, 6, mixed), 'up');
  assert.equal(favoriteTrendState(1, 5, mixed), 'flat');
  assert.equal(favoriteTrendState(2, 1, mixed), 'flat');
  assert.equal(favoriteTrendState(3, 1, mixed), 'down');
  const mixedText = presetFootnoteForProject({mode: 'favorite', thresholds: mixed});
  assert.match(mixedText, /名次高出≥5位↑，-1~\+4位→，低>1位↓/);

  // Single-value flat band avoids degenerate "1~1".
  const singleFlat = {favoriteDown: 1, favoriteUp: 2};
  assert.equal(favoriteTrendState(1, 3, singleFlat), 'up');
  assert.equal(favoriteTrendState(1, 2, singleFlat), 'flat');
  assert.equal(favoriteTrendState(1, 1, singleFlat), 'down');
  const singleText = presetFootnoteForProject({mode: 'favorite', thresholds: singleFlat});
  assert.match(singleText, /名次高出≥2位↑，高1位→，不足1位↓/);
  assert.doesNotMatch(singleText, /1~1/);

  // Adjacent fractional thresholds with no integer between them omit the flat range.
  const noFlat = {favoriteDown: 1.1, favoriteUp: 1.9};
  for (let delta = -5; delta <= 5; delta += 1) {
    assert.notEqual(favoriteTrendState(1, 1 + delta, noFlat), 'flat');
  }
  const noFlatText = presetFootnoteForProject({mode: 'favorite', thresholds: noFlat});
  assert.match(noFlatText, /名次高出≥2位↑，不足2位↓/);
  assert.doesNotMatch(noFlatText, /→/);

  // Both negative fractional thresholds: ceil(-3.2)=-3, ceil(-1.7)=-1 -> up: >=-1, flat: -3..-2, down: <-3 (low>3).
  const bothNeg = {favoriteDown: -3.2, favoriteUp: -1.7};
  assert.equal(favoriteTrendState(2, 1, bothNeg), 'up');
  assert.equal(favoriteTrendState(3, 1, bothNeg), 'flat');
  assert.equal(favoriteTrendState(4, 1, bothNeg), 'flat');
  assert.equal(favoriteTrendState(5, 1, bothNeg), 'down');
  assert.match(presetFootnoteForProject({mode: 'favorite', thresholds: bothNeg}), /低≤1位或高↑，低2~3位→，低>3位↓/);
});

test('createDefaultPostprocess uses new PSD footnote defaults while legacy saves keep old footnote behavior', () => {
  const fresh = createDefaultPostprocess();
  assert.deepEqual(fresh.footnoteStyle, {
    color: '#ffffff',
    strokeEnabled: true,
    strokeColor: '#a87656',
    strokeWidth: 4,
    fontSize: 30,
    lineHeight: 36,
    tracking: 100,
    align: 'left-block',
    rightX: 1168,
    bottomY: 1744,
    maxWidth: 880,
    fontFamily: '"Noto Sans SC", "Microsoft YaHei", sans-serif',
    psFontName: 'NotoSansSC-Bold',
  });

  const legacySaved = {
    version: 1,
    headerBackgroundColor: '#123456',
    logo: {
      asset: {assetId: `${'c'.repeat(64)}.png`, fileName: 'footer-logo.png'},
      x: 28,
      y: 1666,
      width: 220,
      opacity: 1,
    },
    decoration: {
      asset: {assetId: `${'d'.repeat(64)}.png`, fileName: 'prop.png'},
      enabled: true,
      scale: 1,
      x: 0,
      y: 0,
      opacity: 1,
    },
    footnoteStyle: {
      color: '#1f1c1c',
      fontSize: 18,
      lineHeight: 26,
      rightX: 1176,
      bottomY: 1772,
      maxWidth: 760,
      fontFamily: '"Microsoft YaHei", "Noto Sans SC", sans-serif',
      psFontName: 'MicrosoftYaHei',
    },
  };
  const migrated = normalizePosterPostprocess(legacySaved);
  assert.equal(migrated.logo.clipToBrand, false);
  assert.equal(migrated.logo.x, 28);
  assert.equal(migrated.logo.y, 1666);
  assert.equal(migrated.decoration.shadow, false);
  assert.equal(migrated.footnoteStyle.color, '#1f1c1c');
  assert.equal(migrated.footnoteStyle.fontSize, 18);
  assert.equal(migrated.footnoteStyle.lineHeight, 26);
  assert.equal(migrated.footnoteStyle.strokeEnabled, false);
  assert.equal(migrated.footnoteStyle.tracking, 0);
  assert.equal(migrated.footnoteStyle.align, 'right');
  assert.equal(migrated.footnoteStyle.psFontName, 'MicrosoftYaHei');

  // Legacy footer logo remains visible on preview canvas after migration.
  const canvas = createMockCanvas(1200, 1800);
  const logoImage = createSolidMockImage(220, 80, [20, 80, 180, 255]);
  renderPostprocessPreview(canvas, {mode: 'red', items: []}, migrated, {logoImage}, {createCanvas: createMockCanvas});
  assert.deepEqual(canvas.pixelAt(40, 1680), [20, 80, 180, 255]);

  // Round-trip serialization remains idempotent for both legacy and new configs.
  assert.deepEqual(serializePosterPostprocess(migrated), migrated);
  assert.deepEqual(serializePosterPostprocess(fresh), fresh);
});

test('brand logo mask clips canvas cleanly, keeps PSD mask non-destructive, and stays consistent off-brand', () => {
  const logoAsset = {assetId: `${'b'.repeat(64)}.png`, fileName: 'logo.png'};
  const logoImage = createSolidMockImage(344, 240, [30, 110, 210, 255]);
  const project = {mode: 'red', items: []};

  const clipped = createDefaultPostprocess();
  clipped.logo.asset = logoAsset;
  const canvas = createMockCanvas(1200, 1800);
  renderPostprocessPreview(canvas, project, clipped, {logoImage}, {createCanvas: createMockCanvas});
  assert.deepEqual(canvas.pixelAt(100, 100), [30, 110, 210, 255]);
  assert.notDeepEqual(canvas.pixelAt(100, 155), [30, 110, 210, 255]);

  const offBrand = {...clipped, logo: {...clipped.logo, x: 500, y: 1650, clipToBrand: true}};
  const layers = activePostprocessLayers(project, offBrand, {logoImage});
  const {bytes} = buildLayeredPsd(project, offBrand, {logoImage}, {createCanvas: createMockCanvas});
  const parsed = readPsd(bytes, {useImageData: true});
  assert.deepEqual(parsed.children.map((layer) => layer.name), layers);
  const logoLayer = parsed.children.find((layer) => layer.name === PSD_LAYER_NAMES.logo);
  assert.deepEqual(
    [logoLayer.mask.left, logoLayer.mask.top, logoLayer.mask.right, logoLayer.mask.bottom],
    [0, 0, 344, 146],
  );
});

test('decoration drop shadow composites semi-transparent artwork only once and matches PSD alpha', () => {
  const decAsset = {assetId: `${'d'.repeat(64)}.png`, fileName: 'translucent.png'};
  const decImage = createSolidMockImage(80, 80, [40, 160, 220, 128]);
  const project = {mode: 'midseason-change', items: []};

  const withoutShadow = createDefaultPostprocess();
  withoutShadow.decoration = {...withoutShadow.decoration, asset: decAsset, x: 40, y: 1680, shadow: false};
  const withShadow = createDefaultPostprocess();
  withShadow.decoration = {...withShadow.decoration, asset: decAsset, x: 40, y: 1680, shadow: true};

  const canvasOff = createMockCanvas(1200, 1800);
  const canvasOn = createMockCanvas(1200, 1800);
  renderPostprocessPreview(canvasOff, project, withoutShadow, {decorationImage: decImage}, {createCanvas: createMockCanvas});
  renderPostprocessPreview(canvasOn, project, withShadow, {decorationImage: decImage}, {createCanvas: createMockCanvas});

  // Semi-transparent pixel alpha must remain 128 (never inflated to 224 by triple drawImage).
  assert.equal(canvasOff.pixelAt(80, 1720)[3], 128);
  assert.equal(canvasOn.pixelAt(80, 1720)[3], 128);

  const {bytes} = buildLayeredPsd(project, withShadow, {decorationImage: decImage}, {createCanvas: createMockCanvas});
  const parsed = readPsd(bytes, {useImageData: true});
  const decLayer = parsed.children.find((layer) => layer.name === PSD_LAYER_NAMES.decoration);
  assert.equal(decLayer.imageData.data[(40 * 80 + 40) * 4 + 3], 128);
  assert.equal(decLayer.effects?.dropShadow?.[0]?.enabled, true);
  assert.equal(decLayer.effects?.dropShadow?.[0]?.distance?.value, 0);
  assert.equal(decLayer.effects?.dropShadow?.[0]?.choke?.value, 2);
  assert.equal(decLayer.effects?.dropShadow?.[0]?.size?.value, 3);
});

test('collision detection skips opacity=0 layers and uses dynamic subtitle layout from renderer', () => {
  const rightHeaderZone = SAFE_ZONE_RECTS.find((z) => z.id === 'right-header');
  const row1Zone = SAFE_ZONE_RECTS.find((z) => z.id === 'row1-stats');
  assert.deepEqual({x: rightHeaderZone.x, width: rightHeaderZone.width}, {x: 989, width: 187});
  assert.deepEqual({y: row1Zone.y, height: row1Zone.height}, {y: 170, height: 134});

  const decAsset = {assetId: `${'e'.repeat(64)}.png`, fileName: 'accent.png'};
  const decImage = createSolidMockImage(60, 20, [255, 0, 0, 255]);
  const measureCtx = createMockCanvas(1200, 1800).getContext('2d');

  // Opacity 0 over right header must not report a collision.
  const hiddenCfg = createDefaultPostprocess();
  hiddenCfg.decorationTopRight = {...hiddenCfg.decorationTopRight, asset: decAsset, x: 1000, y: 146, opacity: 0};
  const hiddenBoxes = computeActiveDecorationBoxes(hiddenCfg, {decorationTopRightImage: decImage});
  assert.deepEqual(hiddenBoxes, []);
  assert.deepEqual(detectRankingCollisions({mode: 'favorite', items: []}, hiddenBoxes, measureCtx), []);

  // Custom small title/subtitle (10px/10px, gap 0) places subtitle near y=73..82; decoration at y=70..85 must collide.
  const smallTitleProject = {
    mode: 'red',
    title: 'Small',
    subtitle: 'COMPACT SUBTITLE',
    style: {fontSizes: {headerTitle: 10, headerSubtitle: 10}, headerLineGap: 0},
    items: [],
  };
  const compactCfg = createDefaultPostprocess();
  compactCfg.decorationTopRight = {...compactCfg.decorationTopRight, asset: decAsset, x: 370, y: 70, opacity: 1};
  const compactBoxes = computeActiveDecorationBoxes(compactCfg, {decorationTopRightImage: createSolidMockImage(60, 15, [255, 0, 0, 255])});
  assert.deepEqual(detectRankingCollisions(smallTitleProject, compactBoxes, measureCtx), ['副标题']);
});

test('layered PSD round-trip preserves footnote tracking, alignment, font, and outside stroke', () => {
  const sampleProject = {mode: 'red', thresholds: {scoreBgmDown: 0, scoreBgmUp: 0.7}, items: []};
  const {bytes} = buildLayeredPsd(sampleProject, createDefaultPostprocess(), {}, {createCanvas: createMockCanvas});
  const parsed = readPsd(bytes, {skipLayerImageData: true, skipCompositeImageData: true});
  const textLayer = parsed.children.find((layer) => layer.name === '右下描述文案');
  assert.ok(textLayer?.text);
  assert.equal(textLayer.text.style.font.name, 'NotoSansSC-Bold');
  assert.equal(textLayer.text.style.fontSize, 30);
  assert.equal(textLayer.text.style.leading, 36);
  assert.equal(textLayer.text.style.tracking, 100);
  assert.equal(textLayer.text.paragraphStyle.justification, 'left');
  assert.equal(textLayer.effects?.stroke?.[0]?.position, 'outside');
  assert.equal(textLayer.effects?.stroke?.[0]?.size?.value, 4);
  assert.deepEqual(textLayer.effects?.stroke?.[0]?.color, {r: 168, g: 118, b: 86});

  const legacy = normalizePosterPostprocess({
    footnoteStyle: {color: '#1f1c1c', fontSize: 18, lineHeight: 26, rightX: 1176, bottomY: 1772, psFontName: 'MicrosoftYaHei'},
  });
  const legacyPsd = readPsd(
    buildLayeredPsd(sampleProject, legacy, {}, {createCanvas: createMockCanvas}).bytes,
    {skipLayerImageData: true, skipCompositeImageData: true},
  );
  const legacyText = legacyPsd.children.find((layer) => layer.name === '右下描述文案');
  assert.equal(legacyText.text.style.font.name, 'MicrosoftYaHei');
  assert.equal(legacyText.text.style.tracking, 0);
  assert.equal(legacyText.text.paragraphStyle.justification, 'right');
  assert.equal(legacyText.effects?.stroke, undefined);
});

test('shared packaging stays shared while per-ranking footnotes remain independent across mode switches', () => {
  let state = normalizePosterPostprocess({
    headerBackgroundColor: '#223355',
    background: {asset: {assetId: `${'a'.repeat(64)}.png`, fileName: 'bg.png'}},
    logo: {asset: {assetId: `${'b'.repeat(64)}.png`, fileName: 'club-logo.png'}, x: 36, y: 1664, width: 200},
  });

  const redProject = {mode: 'red', thresholds: {scoreBgmDown: 0.2, scoreBgmUp: 0.85}};
  const favoriteProject = {mode: 'favorite'};

  assert.match(resolveFootnoteText(state, redProject), /0\.85/);
  assert.match(resolveFootnoteText(state, favoriteProject), /5~1/);

  state = setModeFootnoteText(state, 'red', '新现视研完结红榜自定义脚注');
  assert.equal(resolveFootnoteText(state, redProject), '新现视研完结红榜自定义脚注');
  assert.match(resolveFootnoteText(state, favoriteProject), /5~1/);
  assert.equal(state.headerBackgroundColor, '#223355');
  assert.equal(state.logo.asset.fileName, 'club-logo.png');

  state = setModeFootnoteText(state, 'midseason-change', '中期不少于 4 人，完结不少于 8 人。');
  assert.equal(resolveFootnoteText(state, {mode: 'midseason-change'}), '中期不少于 4 人，完结不少于 8 人。');
  assert.equal(resolveFootnoteText(state, redProject), '新现视研完结红榜自定义脚注');
  assert.match(resolveFootnoteText(state, favoriteProject), /5~1/);
  assert.match(resolveFootnoteText(state, {mode: 'bgm-deviation'}), /均分差排序/);

  state = resetModeFootnoteToPreset(state, 'red');
  assert.match(resolveFootnoteText(state, {mode: 'red', thresholds: {scoreBgmDown: 0.5, scoreBgmUp: 1.2}}), /1\.2/);
  assert.equal(resolveFootnoteText(state, {mode: 'midseason-change'}), '中期不少于 4 人，完结不少于 8 人。');
});

test('postprocess persistence tracks revisions across consecutive saves', async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'PUT') {
      const body = JSON.parse(options.body);
      calls.push([url, body]);
      return Response.json({stored: true, revision: `rev-${calls.length}`});
    }
    return Response.json({postprocess: null, revision: null});
  };

  assert.equal(await loadPosterPostprocess(fetchImpl), null);
  const first = normalizePosterPostprocess({headerBackgroundColor: '#123456'});
  await savePosterPostprocess(first, fetchImpl);
  await savePosterPostprocess({...first, headerBackgroundColor: '#654321'}, fetchImpl);

  assert.equal(calls.length, 2);
  assert.equal(calls[0][1].revision, null);
  assert.equal(calls[1][1].revision, 'rev-1');
});

function hexContrastWithWhite(hex) {
  const rgb = [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)].map((v) => Number.parseInt(v, 16) / 255);
  const lin = rgb.map((s) => (s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return 1.05 / (lum + 0.05);
}

function hexDistance(a, b) {
  const pa = [a.slice(1, 3), a.slice(3, 5), a.slice(5, 7)].map((v) => Number.parseInt(v, 16));
  const pb = [b.slice(1, 3), b.slice(3, 5), b.slice(5, 7)].map((v) => Number.parseInt(v, 16));
  return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
}

test('header color suggestions avoid muddy yellow-brown and brand pink while working on misty low-saturation scenes', () => {
  // Multi-color trap image containing muddy ochre (#B86F3A, #B87A3C), brand pink (#FF6671), and clean steel blue.
  const trapCanvas = createMockCanvas(240, 360);
  const tctx = trapCanvas.getContext('2d');
  tctx.fillStyle = '#b86f3a';
  tctx.fillRect(0, 0, 80, 360);
  tctx.fillStyle = '#ff6671';
  tctx.fillRect(80, 0, 80, 360);
  tctx.fillStyle = '#3b6c94';
  tctx.fillRect(160, 0, 80, 360);
  const trapColors = extractHeaderColorSuggestions(tctx.getImageData(0, 0, 240, 360));
  assert.ok(trapColors.length >= 4 && trapColors.length <= 6, JSON.stringify(trapColors));
  for (const hex of trapColors) {
    assert.ok(hexContrastWithWhite(hex) >= 4.0, `${hex} failed contrast`);
    assert.ok(hexDistance(hex, '#b86f3a') > 48, `${hex} too close to #b86f3a`);
    assert.ok(hexDistance(hex, '#b87a3c') > 48, `${hex} too close to #b87a3c`);
    assert.ok(hexDistance(hex, '#ff6671') > 78, `${hex} clashes with #ff6671`);
  }

  // Low-saturation misty blue landscape still yields 4-6 distinct high-contrast swatches + footer stroke suggestion.
  const mistCanvas = createMockCanvas(240, 360);
  const mctx = mistCanvas.getContext('2d');
  mctx.fillStyle = '#c8d4de';
  mctx.fillRect(0, 0, 240, 360);
  const mistData = mctx.getImageData(0, 0, 240, 360);
  const mistColors = extractHeaderColorSuggestions(mistData);
  assert.ok(mistColors.length >= 4 && mistColors.length <= 6, JSON.stringify(mistColors));
  assert.equal(new Set(mistColors).size, mistColors.length);
  for (const hex of mistColors) {
    assert.ok(hexContrastWithWhite(hex) >= 4.0, `${hex} failed contrast`);
  }
  assert.match(suggestFootnoteStrokeColor(mistData), /^#[0-9a-f]{6}$/);

  // Expanded background translation [-20000, 20000] and zoom [0.1, 8] are preserved.
  const wide = normalizePosterPostprocess({background: {x: -15000, y: 12000, scale: 7.5}});
  assert.deepEqual({x: wide.background.x, y: wide.background.y, scale: wide.background.scale}, {x: -15000, y: 12000, scale: 7.5});
});

test('buildZip packs UTF-8 named entries with valid store headers and CRC-32', () => {
  const payload = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const archive = buildZip([{name: '01-红榜-成品.png', data: payload}]);
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(6, true), 0x0800);
  assert.equal(view.getUint32(14, true), crc32(payload));
  assert.equal(view.getUint32(18, true), payload.length);
  assert.equal(view.getUint32(archive.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(archive.length - 12, true), 1);
});

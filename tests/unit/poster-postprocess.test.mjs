import test from 'node:test';
import assert from 'node:assert/strict';
import {initializeCanvas, readPsd} from '../../web/src/vendor/ag-psd/ag-psd.mjs';
import {
  normalizePosterPostprocess,
  presetFootnoteForProject,
  resetModeFootnoteToPreset,
  resolveFootnoteText,
  setModeFootnoteText,
} from '../../web/src/poster/postprocess-model.js';
import {
  PSD_LAYER_NAMES,
  activePostprocessLayers,
  buildLayeredPsd,
} from '../../web/src/poster/psd-export.js';
import {loadPosterPostprocess, savePosterPostprocess} from '../../web/src/poster/persistence.js';

initializeCanvas(
  () => {
    throw new Error('readPsd with useImageData should not invoke DOM canvas');
  },
  (width, height) => ({
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  }),
);

function createMockImage(width, height, pixelFn) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixelFn(x, y);
      const idx = (y * width + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = a;
    }
  }
  return {width, height, naturalWidth: width, naturalHeight: height, _rgba: rgba};
}

function createSoftwareCanvas(initialWidth, initialHeight) {
  let w = initialWidth;
  let h = initialHeight;
  let data = new Uint8ClampedArray(w * h * 4);

  function parseHex(style) {
    const str = String(style ?? '').trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(str)) {
      return [
        Number.parseInt(str.slice(1, 3), 16),
        Number.parseInt(str.slice(3, 5), 16),
        Number.parseInt(str.slice(5, 7), 16),
        255,
      ];
    }
    return null;
  }

  function blendPixel(px, py, sr, sg, sb, sa) {
    if (px < 0 || py < 0 || px >= w || py >= h || sa <= 0) return;
    const idx = (py * w + px) * 4;
    const srcA = sa / 255;
    const dstA = data[idx + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0) return;
    data[idx] = Math.round((sr * srcA + data[idx] * dstA * (1 - srcA)) / outA);
    data[idx + 1] = Math.round((sg * srcA + data[idx + 1] * dstA * (1 - srcA)) / outA);
    data[idx + 2] = Math.round((sb * srcA + data[idx + 2] * dstA * (1 - srcA)) / outA);
    data[idx + 3] = Math.round(outA * 255);
  }

  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    globalAlpha: 1,
    filter: 'none',
    font: '18px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineWidth: 1,
    save() {},
    restore() {
      this.globalAlpha = 1;
      this.filter = 'none';
    },
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    createLinearGradient() {
      return {addColorStop() {}};
    },
    measureText(text) {
      let units = 0;
      for (const ch of String(text ?? '')) units += ch.charCodeAt(0) > 0xff ? 1 : 0.56;
      return {
        width: Math.ceil(units * 18),
        actualBoundingBoxAscent: 15,
        actualBoundingBoxDescent: 4,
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
      const parsed = parseHex(this.fillStyle);
      if (!parsed) return;
      const [r, g, b, a] = parsed;
      const alpha = Math.round(a * this.globalAlpha);
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(w, Math.floor(x + rw));
      const y1 = Math.min(h, Math.floor(y + rh));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          blendPixel(px, py, r, g, b, alpha);
        }
      }
    },
    fillText(text, x, y) {
      const str = String(text ?? '');
      if (!str) return;
      const parsed = parseHex(this.fillStyle) || [31, 28, 28, 255];
      const textWidth = Math.min(w, Math.max(4, str.length * 10));
      const startX = this.textAlign === 'right' ? Math.round(x - textWidth) : Math.round(x);
      const startY = Math.round(y - 12);
      for (let py = startY; py < startY + 12; py += 1) {
        for (let px = startX; px < startX + textWidth; px += 1) {
          blendPixel(px, py, parsed[0], parsed[1], parsed[2], Math.round(parsed[3] * this.globalAlpha));
        }
      }
    },
    strokeText() {},
    drawImage(source, ...coords) {
      const srcW = source.width;
      const srcH = source.height;
      const srcData = source._rgba || source.getContext?.('2d')?.getImageData(0, 0, srcW, srcH)?.data;
      if (!srcData) return;
      let sx = 0;
      let sy = 0;
      let sw = srcW;
      let sh = srcH;
      let dx = 0;
      let dy = 0;
      let dw = srcW;
      let dh = srcH;
      if (coords.length === 2) {
        [dx, dy] = coords;
      } else if (coords.length === 4) {
        [dx, dy, dw, dh] = coords;
      } else if (coords.length === 8) {
        [sx, sy, sw, sh, dx, dy, dw, dh] = coords;
      }
      for (let py = 0; py < Math.round(dh); py += 1) {
        const srcY = Math.min(srcH - 1, Math.max(0, Math.floor(sy + (py / Math.max(1, dh)) * sh)));
        for (let px = 0; px < Math.round(dw); px += 1) {
          const srcX = Math.min(srcW - 1, Math.max(0, Math.floor(sx + (px / Math.max(1, dw)) * sw)));
          const sIdx = (srcY * srcW + srcX) * 4;
          const alpha = Math.round(srcData[sIdx + 3] * this.globalAlpha);
          blendPixel(Math.round(dx) + px, Math.round(dy) + py, srcData[sIdx], srcData[sIdx + 1], srcData[sIdx + 2], alpha);
        }
      }
    },
    getImageData(sx, sy, sw, sh) {
      const out = new Uint8ClampedArray(sw * sh * 4);
      for (let py = 0; py < sh; py += 1) {
        for (let px = 0; px < sw; px += 1) {
          const sIdx = ((sy + py) * w + (sx + px)) * 4;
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
    set width(next) { w = next; data = new Uint8ClampedArray(w * h * 4); },
    get height() { return h; },
    set height(next) { h = next; data = new Uint8ClampedArray(w * h * 4); },
    getContext(kind) { return kind === '2d' ? ctx : null; },
  };
}

test('footnote presets reflect each ranking rule and dynamically substitute current thresholds', () => {
  const redDefault = presetFootnoteForProject({
    mode: 'red',
    thresholds: {scoreBgmDown: 0, scoreBgmUp: 0.7},
  });
  assert.match(redDefault, /仅计入有显著评分数的作品/);
  assert.match(redDefault, /0\.7/);
  assert.match(redDefault, /上箭头/);
  assert.match(redDefault, /横箭头/);
  assert.match(redDefault, /下箭头/);

  const redUpdated = presetFootnoteForProject({
    mode: 'red',
    thresholds: {scoreBgmDown: 0.35, scoreBgmUp: 0.95},
  });
  assert.match(redUpdated, /0\.95/);
  assert.match(redUpdated, /0\.35/);
  assert.doesNotMatch(redUpdated, /0\.7/);

  const blackNegative = presetFootnoteForProject({
    mode: 'black',
    thresholds: {scoreBgmDown: -1.1, scoreBgmUp: -0.45},
  });
  assert.match(blackNegative, /仅计入有显著评分数的作品/);
  assert.match(blackNegative, /社内评分比 Bangumi 低超过 1\.1 分/);
  assert.match(blackNegative, /比 Bangumi 低 0\.45 至 1\.1 分/);
  assert.doesNotMatch(blackNegative, /高出/);

  const blackUnified = presetFootnoteForProject({
    mode: 'black',
    thresholds: {scoreBgmDown: 0, scoreBgmUp: 0.7},
  });
  assert.match(blackUnified, /社内评分比 Bangumi 低/);
  assert.match(blackUnified, /0\.7/);
  assert.doesNotMatch(blackUnified, /高出/);

  const controversy = presetFootnoteForProject({mode: 'controversy'});
  assert.match(controversy, /显著评分数/);
  assert.match(controversy, /标准差/);

  const favorite = presetFootnoteForProject({mode: 'favorite'});
  assert.match(favorite, /5、4、3、2、1/);

  assert.equal(presetFootnoteForProject({mode: 'midseason-change'}), '');
  assert.equal(presetFootnoteForProject({mode: 'bgm-deviation'}), '');
});

test('shared packaging stays shared while per-ranking footnotes remain independent across mode switches', () => {
  let state = normalizePosterPostprocess({
    headerBackgroundColor: '#223355',
    background: {asset: {assetId: `${'a'.repeat(64)}.png`, fileName: 'bg.png'}},
    logo: {asset: {assetId: `${'b'.repeat(64)}.png`, fileName: 'club-logo.png'}, x: 36, y: 1664, width: 200},
  });

  const redProject = {mode: 'red', thresholds: {scoreBgmDown: 0.2, scoreBgmUp: 0.85}};
  const favoriteProject = {mode: 'favorite'};

  // Both modes start on preset.
  assert.match(resolveFootnoteText(state, redProject), /0\.85/);
  assert.match(resolveFootnoteText(state, favoriteProject), /5、4、3、2、1/);

  // Manually customize Red footnote; Favorite keeps its preset; shared packaging stays untouched.
  state = setModeFootnoteText(state, 'red', '新现视研完结红榜自定义脚注');
  assert.equal(resolveFootnoteText(state, redProject), '新现视研完结红榜自定义脚注');
  assert.match(resolveFootnoteText(state, favoriteProject), /5、4、3、2、1/);
  assert.equal(state.headerBackgroundColor, '#223355');
  assert.equal(state.logo.asset.fileName, 'club-logo.png');

  // Customize midseason-change (which defaults to empty), switch back to Red and Favorite, verify independence.
  state = setModeFootnoteText(state, 'midseason-change', '中期不少于 4 人，完结不少于 8 人。');
  assert.equal(resolveFootnoteText(state, {mode: 'midseason-change'}), '中期不少于 4 人，完结不少于 8 人。');
  assert.equal(resolveFootnoteText(state, redProject), '新现视研完结红榜自定义脚注');
  assert.match(resolveFootnoteText(state, favoriteProject), /5、4、3、2、1/);
  assert.equal(resolveFootnoteText(state, {mode: 'bgm-deviation'}), '');

  // Resetting Red returns it to dynamic threshold preset without affecting midseason-change.
  state = resetModeFootnoteToPreset(state, 'red');
  assert.match(resolveFootnoteText(state, {mode: 'red', thresholds: {scoreBgmDown: 0.5, scoreBgmUp: 1.2}}), /1\.2/);
  assert.equal(resolveFootnoteText(state, {mode: 'midseason-change'}), '中期不少于 4 人，完结不少于 8 人。');
});

test('buildLayeredPsd writes a valid 1200x1800 RGBA PSD with independent layers, transparent edges, optional decoration, and editable TySh footnote', () => {
  const bgImage = createMockImage(600, 900, () => [235, 246, 255, 255]);
  // Transparent edges (x < 10 is alpha 0) and semi-transparent body on Logo & Decoration.
  const logoImage = createMockImage(200, 100, (x) => (x < 10 ? [0, 0, 0, 0] : [20, 80, 180, 200]));
  const decorationImage = createMockImage(120, 120, (x, y) => (x < 20 || y < 20 ? [0, 0, 0, 0] : [255, 210, 80, 180]));

  const redProject = {
    mode: 'red',
    title: '7月新番完结评分 TOP 10',
    subtitle: 'SEASON FINALE TOP 10 ANIME',
    thresholds: {scoreBgmDown: 0.25, scoreBgmUp: 0.9},
    items: [{id: '1', title: '测试动画', score: 8.6, voters: 18, bgmScore: 7.5}],
  };

  const withDecoration = normalizePosterPostprocess({
    headerBackgroundColor: '#264653',
    background: {asset: {assetId: `${'1'.repeat(64)}.png`, fileName: 'ramune-bg.png'}, fit: 'cover'},
    logo: {asset: {assetId: `${'2'.repeat(64)}.png`, fileName: 'genshiken-logo.png'}, x: 32, y: 1668, width: 200, opacity: 0.9},
    decoration: {asset: {assetId: `${'3'.repeat(64)}.png`, fileName: 'bottle-cap.png'}, enabled: true, x: 1020, y: 16, scale: 1},
    footnoteStyle: {color: '#1f1c1c', fontSize: 18, lineHeight: 26, rightX: 1176, bottomY: 1772, psFontName: 'MicrosoftYaHei'},
  });

  const media = {
    rankingImages: new Map(),
    trendIcons: {},
    backgroundImage: bgImage,
    logoImage,
    decorationImage,
  };

  assert.deepEqual(activePostprocessLayers(redProject, withDecoration, media), [
    PSD_LAYER_NAMES.background,
    PSD_LAYER_NAMES.ranking,
    PSD_LAYER_NAMES.logo,
    PSD_LAYER_NAMES.decoration,
    PSD_LAYER_NAMES.footnote,
  ]);

  const {bytes} = buildLayeredPsd(redProject, withDecoration, media, {createCanvas: createSoftwareCanvas});
  assert.equal(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]), '8BPS');

  const parsed = readPsd(bytes, {useImageData: true});
  assert.equal(parsed.width, 1200);
  assert.equal(parsed.height, 1800);
  assert.equal(parsed.imageResources?.resolutionInfo?.horizontalResolution, 72);
  assert.deepEqual(parsed.children.map((layer) => layer.name), [
    '背景',
    '榜单',
    'Logo',
    '前景装饰',
    '右下描述文案',
  ]);

  // Whole ranking layer is 1200x1800 with headerBackgroundColor (#264653 = rgb(38, 70, 83)) at (400, 20) and transparent footer.
  const rankingLayer = parsed.children[1];
  assert.deepEqual([rankingLayer.left, rankingLayer.top, rankingLayer.right, rankingLayer.bottom], [0, 0, 1200, 1800]);
  const titleBarIdx = (20 * 1200 + 400) * 4;
  assert.deepEqual(
    [
      rankingLayer.imageData.data[titleBarIdx],
      rankingLayer.imageData.data[titleBarIdx + 1],
      rankingLayer.imageData.data[titleBarIdx + 2],
      rankingLayer.imageData.data[titleBarIdx + 3],
    ],
    [38, 70, 83, 255],
  );
  const footerTransparentIdx = (1720 * 1200 + 600) * 4;
  assert.equal(rankingLayer.imageData.data[footerTransparentIdx + 3], 0);

  // Logo layer preserves exact positioned bounds [32, 1668, 232, 1768] and transparent left edge.
  const logoLayer = parsed.children[2];
  assert.deepEqual([logoLayer.left, logoLayer.top, logoLayer.right, logoLayer.bottom], [32, 1668, 232, 1768]);
  assert.equal(logoLayer.imageData.data[3], 0); // (0, 0) transparent edge
  assert.equal(logoLayer.imageData.data[(50 * 200 + 50) * 4 + 3], 200); // semi-transparent interior

  // Decoration layer preserves transparent top-left corner and positioned bounds [1020, 16, 1140, 136].
  const decLayer = parsed.children[3];
  assert.deepEqual([decLayer.left, decLayer.top, decLayer.right, decLayer.bottom], [1020, 16, 1140, 136]);
  assert.equal(decLayer.imageData.data[3], 0);
  assert.equal(decLayer.imageData.data[(60 * 120 + 60) * 4 + 3], 180);

  // Footnote layer carries editable Photoshop TySh text with dynamic thresholds (0.9 / 0.25) and right alignment.
  const textLayer = parsed.children[4];
  assert.ok(textLayer.text, 'Expected TySh text metadata on footnote layer');
  assert.match(textLayer.text.text, /0\.9/);
  assert.match(textLayer.text.text, /0\.25/);
  assert.equal(textLayer.text.paragraphStyle?.justification, 'right');
  assert.equal(textLayer.text.transform?.[4], 1176);
  assert.equal(textLayer.text.style?.fontSize, 18);
  assert.equal(textLayer.text.style?.leading, 26);

  // Disabling foreground decoration omits that layer cleanly; removing background preserves 4-channel global transparency.
  const withoutDecorationOrBg = normalizePosterPostprocess({
    ...withDecoration,
    background: {asset: null},
    decoration: {...withDecoration.decoration, enabled: false},
  });
  const stripped = readPsd(
    buildLayeredPsd(
      {mode: 'midseason-change', items: []},
      withoutDecorationOrBg,
      {...media, backgroundImage: null},
      {createCanvas: createSoftwareCanvas},
    ).bytes,
    {useImageData: true},
  );
  assert.equal(stripped.channels, 4);
  assert.deepEqual(stripped.children.map((layer) => layer.name), ['榜单', 'Logo']);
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

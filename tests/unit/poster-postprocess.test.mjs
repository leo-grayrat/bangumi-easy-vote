import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FOOTNOTE_STYLE,
  POSTPROCESS_DEFAULTS,
  extractHeaderColorSuggestions,
  normalizePosterPostprocess,
  presetFootnoteForProject,
  resetModeFootnoteToPreset,
  resolveFootnoteText,
  setModeFootnoteText,
  suggestFootnoteStrokeColor,
} from '../../web/src/poster/postprocess-model.js';
import {
  PSD_LAYER_NAMES,
  SAFE_ZONE_RECTS,
  activePostprocessLayers,
  computeClippedLogoBounds,
  layoutFootnoteText,
} from '../../web/src/poster/psd-export.js';
import {buildZipArchive, crc32} from '../../web/src/poster/zip-builder.js';
import {loadPosterPostprocess, savePosterPostprocess} from '../../web/src/poster/persistence.js';

test('footnote presets use concise two-line copy and substitute real thresholds including bgm-deviation and favorite', () => {
  const redDefault = presetFootnoteForProject({
    mode: 'red',
    thresholds: {scoreBgmDown: 0, scoreBgmUp: 0.7},
  });
  assert.equal(redDefault.split('\n').length, 2);
  assert.match(redDefault, /仅计入有显著评分数的作品/);
  assert.match(redDefault, /高出≥0\.7分↑/);
  assert.match(redDefault, /高0~0\.7分→/);
  assert.match(redDefault, /低于BGM↓/);

  const redUpdated = presetFootnoteForProject({
    mode: 'red',
    thresholds: {scoreBgmDown: 0.5, scoreBgmUp: 0.8},
  });
  assert.match(redUpdated, /高出≥0\.8分↑，高0\.5~0\.8分→，不足0\.5分或偏低↓/);

  const blackSymmetric = presetFootnoteForProject({
    mode: 'black',
    thresholds: {scoreBgmDown: -0.5, scoreBgmUp: 0.5},
  });
  assert.match(blackSymmetric, /高出≥0\.5分↑，-0\.5~\+0\.5分→，低>0\.5分↓/);

  const blackNegative = presetFootnoteForProject({
    mode: 'black',
    thresholds: {scoreBgmDown: -1.1, scoreBgmUp: -0.45},
  });
  assert.match(blackNegative, /低≤0\.45分或高↑，低0\.45~1\.1分→，低>1\.1分↓/);

  const bgmDev = presetFootnoteForProject({
    mode: 'bgm-deviation',
    thresholds: {scoreBgmDown: -0.5, scoreBgmUp: 0.5},
  });
  assert.equal(bgmDev.split('\n').length, 2);
  assert.match(bgmDev, /按社内与Bangumi均分差排序/);
  assert.match(bgmDev, /高出≥0\.5分↑，-0\.5~\+0\.5分→，低>0\.5分↓/);

  const favorite = presetFootnoteForProject({
    mode: 'favorite',
    thresholds: {favoriteDown: -2, favoriteUp: 4},
  });
  assert.equal(favorite.split('\n').length, 2);
  assert.match(favorite, /5~1分累计/);
  assert.match(favorite, /名次高出≥4位↑，-2~\+3位→，低>2位↓/);

  const controversy = presetFootnoteForProject({mode: 'controversy'});
  assert.equal(controversy.split('\n').length, 2);
  assert.match(controversy, /标准差（SD）越大表示作品评价分歧越明显/);

  assert.equal(presetFootnoteForProject({mode: 'midseason-change'}), '');
});

test('postprocess defaults match PSD footnote, top-left brand logo clipping, dual decorations, and safe zones', () => {
  const defaults = normalizePosterPostprocess();
  assert.equal(defaults.footnoteStyle.color, '#ffffff');
  assert.equal(defaults.footnoteStyle.fontSize, 30);
  assert.equal(defaults.footnoteStyle.lineHeight, 36);
  assert.equal(defaults.footnoteStyle.tracking, 100);
  assert.equal(defaults.footnoteStyle.strokeEnabled, true);
  assert.equal(defaults.footnoteStyle.strokeWidth, 4);
  assert.equal(defaults.footnoteStyle.align, 'left-block');
  assert.equal(defaults.footnoteStyle.psFontName, 'NotoSansSC-Bold');

  assert.equal(defaults.logo.x, 0);
  assert.equal(defaults.logo.y, 0);
  assert.equal(defaults.logo.width, 344);
  assert.equal(defaults.logo.clipToBrand, true);

  assert.equal(defaults.decoration.x, POSTPROCESS_DEFAULTS.decoration.x);
  assert.equal(defaults.decoration.y, POSTPROCESS_DEFAULTS.decoration.y);
  assert.equal(defaults.decoration.shadow, true);
  assert.equal(defaults.decorationTopRight.x, POSTPROCESS_DEFAULTS.decorationTopRight.x);
  assert.equal(defaults.decorationTopRight.y, POSTPROCESS_DEFAULTS.decorationTopRight.y);
  assert.equal(defaults.decorationTopRight.shadow, true);

  const rightHeaderZone = SAFE_ZONE_RECTS.find((z) => z.id === 'right-header');
  assert.deepEqual(
    {x: rightHeaderZone.x, y: rightHeaderZone.y, width: rightHeaderZone.width, height: rightHeaderZone.height},
    {x: 989, y: 146, width: 187, height: 22},
  );
  const row1Zone = SAFE_ZONE_RECTS.find((z) => z.id === 'row1-stats');
  assert.equal(row1Zone.y, 170);
  assert.equal(row1Zone.height, 134);

  const clipped = computeClippedLogoBounds({left: -10, top: -5, right: 400, bottom: 200});
  assert.deepEqual(clipped, {left: 0, top: 0, right: 344, bottom: 146, width: 344, height: 146});

  const layout = layoutFootnoteText(null, '仅计入有显著评分数的作品\n第二行测试', DEFAULT_FOOTNOTE_STYLE);
  assert.equal(layout.tracking, 100);
  assert.equal(layout.align, 'left-block');
  assert.equal(layout.strokeEnabled, true);
  assert.ok(layout.blockLeftX < layout.rightX);
  assert.ok(layout.bounds.left <= layout.blockLeftX - 4);
});

test('activePostprocessLayers tracks both bottom-left and top-right decoration layers independently', () => {
  const dummyImg = {width: 100, height: 100};
  const state = normalizePosterPostprocess({
    decoration: {asset: {assetId: `${'a'.repeat(64)}.png`, fileName: 'bl.png'}, enabled: true},
    decorationTopRight: {asset: {assetId: `${'b'.repeat(64)}.png`, fileName: 'tr.png'}, enabled: true},
  });
  const layers = activePostprocessLayers(
    {mode: 'red'},
    state,
    {decorationImage: dummyImg, decorationTopRightImage: dummyImg},
  );
  assert.deepEqual(layers, [
    PSD_LAYER_NAMES.ranking,
    PSD_LAYER_NAMES.decoration,
    PSD_LAYER_NAMES.decorationTopRight,
    PSD_LAYER_NAMES.footnote,
  ]);
});

test('extractHeaderColorSuggestions produces 4-6 distinct clean swatches and soft footer stroke', () => {
  const width = 40;
  const height = 60;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      if (y < 24) {
        data[idx] = 88;
        data[idx + 1] = 115;
        data[idx + 2] = 148;
      } else if (y < 44) {
        data[idx] = 216;
        data[idx + 1] = 116;
        data[idx + 2] = 92;
      } else {
        data[idx] = 192;
        data[idx + 1] = 142;
        data[idx + 2] = 74;
      }
      data[idx + 3] = 255;
    }
  }
  const suggestions = extractHeaderColorSuggestions({width, height, data}, {maxColors: 5});
  assert.ok(suggestions.length >= 4 && suggestions.length <= 6);
  assert.equal(new Set(suggestions).size, suggestions.length);
  for (const hex of suggestions) {
    assert.match(hex, /^#[0-9a-f]{6}$/);
  }
  const stroke = suggestFootnoteStrokeColor({width, height, data});
  assert.match(stroke, /^#[0-9a-f]{6}$/);
});

test('buildZipArchive produces valid store-mode ZIP with UTF-8 filenames and CRC-32', () => {
  const payloadA = new TextEncoder().encode('hello-ranking');
  const payloadB = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);
  const zip = buildZipArchive([
    {name: '01-红榜-成品.png', data: payloadA},
    {name: '02-喜爱榜-成品.png', data: payloadB},
  ]);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint32(14, true), crc32(payloadA));
  assert.equal(view.getUint32(zip.length - 22, true), 0x06054b50);
  assert.equal(view.getUint16(zip.length - 12, true), 2);
});

test('shared packaging stays shared while per-ranking footnotes remain independent across mode switches', () => {
  let state = normalizePosterPostprocess({
    headerBackgroundColor: '#4e6b8a',
    background: {asset: {assetId: `${'a'.repeat(64)}.png`, fileName: 'bg.png'}},
    logo: {asset: {assetId: `${'b'.repeat(64)}.png`, fileName: 'club-logo.png'}, x: 0, y: 0, width: 344},
  });

  const redProject = {mode: 'red', thresholds: {scoreBgmDown: 0.2, scoreBgmUp: 0.85}};
  const favoriteProject = {mode: 'favorite', thresholds: {favoriteDown: -2, favoriteUp: 4}};

  assert.match(resolveFootnoteText(state, redProject), /0\.85/);
  assert.match(resolveFootnoteText(state, favoriteProject), /5~1/);
  assert.match(resolveFootnoteText(state, {mode: 'bgm-deviation', thresholds: {scoreBgmDown: -0.5, scoreBgmUp: 0.5}}), /均分差排序/);

  state = setModeFootnoteText(state, 'red', '新现视研完结红榜自定义脚注');
  assert.equal(resolveFootnoteText(state, redProject), '新现视研完结红榜自定义脚注');
  assert.match(resolveFootnoteText(state, favoriteProject), /5~1/);
  assert.equal(state.headerBackgroundColor, '#4e6b8a');
  assert.equal(state.logo.asset.fileName, 'club-logo.png');

  state = setModeFootnoteText(state, 'midseason-change', '中期不少于 4 人，完结不少于 8 人。');
  assert.equal(resolveFootnoteText(state, {mode: 'midseason-change'}), '中期不少于 4 人，完结不少于 8 人。');
  assert.equal(resolveFootnoteText(state, redProject), '新现视研完结红榜自定义脚注');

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

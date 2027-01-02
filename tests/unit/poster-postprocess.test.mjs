import test from 'node:test';
import assert from 'node:assert/strict';
import {readPsd} from '../../web/src/vendor/ag-psd/ag-psd.mjs';
import {favoriteTrendState} from '../../web/src/poster/model.js';
import {
  DEFAULT_FOOTNOTE_STYLE,
  createDefaultPostprocess,
  normalizePosterPostprocess,
  presetFootnoteForProject,
  resetModeFootnoteToPreset,
  resolveFootnoteText,
  serializePosterPostprocess,
  setModeFootnoteText,
} from '../../web/src/poster/postprocess-model.js';
import {buildLayeredPsd, layoutFootnoteText} from '../../web/src/poster/psd-export.js';
import {loadPosterPostprocess, savePosterPostprocess} from '../../web/src/poster/persistence.js';

function createMockCanvas(width = 1200, height = 1800) {
  let w = width;
  let h = height;
  let data = new Uint8ClampedArray(w * h * 4);
  const ctx = {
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
      for (const ch of String(text ?? '')) {
        units += ch.charCodeAt(0) > 0xff ? 1 : 0.56;
      }
      const match = String(this.font).match(/(\d+(?:\.\d+)?)px/);
      const size = match ? Number(match[1]) : 30;
      return {
        width: units * size,
        actualBoundingBoxAscent: size * 0.8,
        actualBoundingBoxDescent: size * 0.2,
      };
    },
    clearRect() {
      data.fill(0);
    },
    fillRect() {},
    fillText() {},
    strokeText() {},
    drawImage() {},
    getImageData() {
      return {width: w, height: h, data: new Uint8ClampedArray(data)};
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
  assert.equal(normalizePosterPostprocess().logo.y, 24);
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
  assert.equal(migrated.footnoteStyle.color, '#1f1c1c');
  assert.equal(migrated.footnoteStyle.fontSize, 18);
  assert.equal(migrated.footnoteStyle.lineHeight, 26);
  assert.equal(migrated.footnoteStyle.strokeEnabled, false);
  assert.equal(migrated.footnoteStyle.tracking, 0);
  assert.equal(migrated.footnoteStyle.align, 'right');
  assert.equal(migrated.footnoteStyle.psFontName, 'MicrosoftYaHei');

  // Round-trip serialization remains idempotent for both legacy and new configs.
  assert.deepEqual(serializePosterPostprocess(migrated).footnoteStyle, migrated.footnoteStyle);
  assert.deepEqual(serializePosterPostprocess(fresh).footnoteStyle, fresh.footnoteStyle);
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

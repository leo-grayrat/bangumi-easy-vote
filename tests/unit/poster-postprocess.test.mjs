import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePosterPostprocess,
  presetFootnoteForProject,
  resetModeFootnoteToPreset,
  resolveFootnoteText,
  setModeFootnoteText,
} from '../../web/src/poster/postprocess-model.js';
import {loadPosterPostprocess, savePosterPostprocess} from '../../web/src/poster/persistence.js';

test('footnote presets reflect each ranking rule and dynamically substitute current thresholds', () => {
  const redDefault = presetFootnoteForProject({
    mode: 'red',
    thresholds: {scoreBgmDown: 0, scoreBgmUp: 0.7},
  });
  assert.match(redDefault, /仅计入有显著评分数的作品/);
  assert.match(redDefault, /0\.7/);
  assert.match(redDefault, /↑/);
  assert.match(redDefault, /→/);
  assert.match(redDefault, /↓/);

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
  assert.match(blackNegative, /低出不超过 0\.45 分或高出记为↑/);
  assert.match(blackNegative, /低出超过 0\.45 分且不超过 1\.1 分记为→/);
  assert.match(blackNegative, /低出超过 1\.1 分记为↓/);

  const blackUnified = presetFootnoteForProject({
    mode: 'black',
    thresholds: {scoreBgmDown: 0, scoreBgmUp: 0.7},
  });
  assert.match(blackUnified, /低于记为↓/);
  assert.match(blackUnified, /0\.7/);

  const controversy = presetFootnoteForProject({mode: 'controversy'});
  assert.match(controversy, /显著评分数/);
  assert.equal(controversy, '仅计入有显著评分数的作品。展示的是社内评分和 Bangumi 平台评分各自的标准差');

  const favorite = presetFootnoteForProject({mode: 'favorite'});
  assert.equal(favorite, '为前五喜欢动画投票的计算结果，以排名第一~第五分别赋分 5~1 分计分');
  assert.equal(normalizePosterPostprocess().logo.y,24);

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
  assert.match(resolveFootnoteText(state, favoriteProject), /5~1/);

  // Manually customize Red footnote; Favorite keeps its preset; shared packaging stays untouched.
  state = setModeFootnoteText(state, 'red', '新现视研完结红榜自定义脚注');
  assert.equal(resolveFootnoteText(state, redProject), '新现视研完结红榜自定义脚注');
  assert.match(resolveFootnoteText(state, favoriteProject), /5~1/);
  assert.equal(state.headerBackgroundColor, '#223355');
  assert.equal(state.logo.asset.fileName, 'club-logo.png');

  // Customize midseason-change (which defaults to empty), switch back to Red and Favorite, verify independence.
  state = setModeFootnoteText(state, 'midseason-change', '中期不少于 4 人，完结不少于 8 人。');
  assert.equal(resolveFootnoteText(state, {mode: 'midseason-change'}), '中期不少于 4 人，完结不少于 8 人。');
  assert.equal(resolveFootnoteText(state, redProject), '新现视研完结红榜自定义脚注');
  assert.match(resolveFootnoteText(state, favoriteProject), /5~1/);
  assert.equal(resolveFootnoteText(state, {mode: 'bgm-deviation'}), '');

  // Resetting Red returns it to dynamic threshold preset without affecting midseason-change.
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

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {normalizePosterProject, posterDisplayRows} from '../../web/src/poster/model.js';

async function source(path) {
  return readFile(new URL(`../../${path}`, import.meta.url), 'utf8');
}

test('all six built-in samples normalize to exactly ten display rows with the new threshold structure', async () => {
  const samples = [
    ['web/samples/sample.json', 'red'],
    ['web/samples/sample-black.json', 'black'],
    ['web/samples/sample-favorite.json', 'favorite'],
    ['web/samples/sample-controversy.json', 'controversy'],
    ['web/samples/sample-midseason-change.json', 'midseason-change'],
    ['web/samples/sample-bgm-deviation.json', 'bgm-deviation'],
  ];
  const thresholdKeys = [
    'controversyDown',
    'controversyUp',
    'favoriteDown',
    'favoriteUp',
    'midseasonDown',
    'midseasonUp',
    'scoreBgmDown',
    'scoreBgmUp',
  ];
  for (const [path, expectedMode] of samples) {
    const raw = JSON.parse(await source(path));
    const project = normalizePosterProject(raw);
    assert.equal(project.mode, expectedMode, path);
    assert.equal(posterDisplayRows(project.items, project.mode).length, 10, path);
    assert.deepEqual(Object.keys(project.thresholds).sort(), thresholdKeys, path);
  }
});

test('midseason sample keeps the survey-period voter count, not the finale voter count', async () => {
  const raw = JSON.parse(await source('web/samples/sample-midseason-change.json'));
  const project = normalizePosterProject(raw);
  const byTitle = new Map(project.items.map((item) => [item.title, item]));
  assert.equal(byTitle.get('BanG Dream! YUME∞MITA').midseasonVoters, 8);
  assert.equal(byTitle.get('再见 拉拉').midseasonVoters, 10);
  assert.equal(byTitle.get('死神 千年血战篇 Part.4 祸进谭').midseasonVoters, 4);
});

test('current favorite sample is the agreed finale Top10', async () => {
  const sample = JSON.parse(await source('web/samples/sample-favorite.json'));
  const project = normalizePosterProject(sample);
  const rows = posterDisplayRows(project.items, project.mode);
  assert.equal(rows.length, 10);
  assert.deepEqual(rows.map((row) => row.item.title), [
    '无职转生 第3期',
    '尼古喵喵',
    'Re:从零开始的异世界生活 第4期 Part.2 夺还篇',
    '穹庐下的魔女',
    '与你相恋到生命尽头',
    '躲在超市后门抽烟的两人',
    '再见 拉拉',
    '碧蓝之海 第3期',
    '感谢对战 大小姐才不玩格斗游戏',
    '相反的你和我 第2期',
  ]);
  assert.deepEqual(
    rows.slice(0, 5).map((row) => [row.item.favoritePoints, row.item.top5Count, row.item.scoreRank]),
    [[82, 20, 5], [64, 19, 4], [55, 19, 13], [51, 14, 1], [43, 12, 3]],
  );
});

test('built-in controversy sample yields five controversial and five consistent rows', async () => {
  const raw = JSON.parse(await source('web/samples/sample-controversy.json'));
  const project = normalizePosterProject(raw);
  const rows = posterDisplayRows(project.items, project.mode);
  assert.equal(project.mode, 'controversy');
  assert.equal(rows.length, 10);
  assert.deepEqual(rows.slice(0, 5).map((row) => row.displayRank), [1,2,3,4,5]);
  assert.deepEqual(rows.slice(5).map((row) => row.displayRank), [1,2,3,4,5]);
  assert.ok(rows.slice(0, 5).every((row) => row.section === 'controversial'));
  assert.ok(rows.slice(5).every((row) => row.section === 'consistent'));
});

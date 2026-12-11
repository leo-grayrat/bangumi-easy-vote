import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POSTER_DEFAULTS,
  controversyTrendState,
  midseasonTrendState,
  createPosterProject,
  normalizePosterProject,
  normalizePosterVisual,
  posterDisplayRows,
  posterVisualMatchesItem,
  sortPosterItems,
  trendState,
  serializePosterProject,
  cropTransform,
} from '../web/src/poster-model.js';

test('red and black sorting break score ties by more voters', () => {
  const items = [
    { title: 'A', score: 8, voters: 4 },
    { title: 'B', score: 8, voters: 6 },
    { title: 'C', score: 7, voters: 9 },
  ];
  assert.deepEqual(sortPosterItems(items, 'red').map(x => x.title), ['B', 'A', 'C']);
  assert.deepEqual(sortPosterItems(items, 'black').map(x => x.title), ['C', 'B', 'A']);
});

test('red and black modes share the project score-vs-Bangumi thresholds', () => {
  for (const mode of ['red', 'black']) {
    assert.equal(trendState(7.69, 7.0, mode), 'flat');
    assert.equal(trendState(7.70, 7.0, mode), 'up');
    assert.equal(trendState(6.99, 7.0, mode), 'down');
  }
});

test('controversy mode selects highest five and lowest five standard deviations with separate ranks', () => {
  const items = Array.from({length: 12}, (_, index) => ({
    id: `item-${index}`,
    title: `Item ${index}`,
    stdDev: index + 0.1,
    voters: index % 3 + 4,
  }));
  const rows = posterDisplayRows(items, 'controversy');
  assert.equal(rows.length, 10);
  assert.deepEqual(rows.slice(0, 5).map((row) => row.item.stdDev), [11.1, 10.1, 9.1, 8.1, 7.1]);
  assert.deepEqual(rows.slice(5).map((row) => row.item.stdDev), [0.1, 1.1, 2.1, 3.1, 4.1]);
  assert.deepEqual(rows.map((row) => row.displayRank), [1,2,3,4,5,1,2,3,4,5]);
  assert.deepEqual(rows.map((row) => row.section), [
    'controversial','controversial','controversial','controversial','controversial',
    'consistent','consistent','consistent','consistent','consistent',
  ]);
});

test('controversy mode uses one VS Bangumi threshold pair for both sections', () => {
  for (const section of ['controversial', 'consistent']) {
    assert.equal(controversyTrendState(1.6, 1.0, section), 'up');
    assert.equal(controversyTrendState(1.1, 1.0, section), 'flat');
    assert.equal(controversyTrendState(0.4, 1.0, section), 'down');
  }
});

test('project normalization supplies stable crop, style, provider and cached image defaults', () => {
  const project = normalizePosterProject({items:[{
    title:'A',
    score:8,
    voters:3,
    bgm_score:7.2,
    providerIds:{tmdb:123},
    visual_id:'visual-123',
    imageAsset:{
      assetId:'cached.png',
      scope:'project-demo',
      fileName:'原图.png',
      source:'tmdb',
      contentType:'image/png',
      relativePath:'.local/poster-assets/project-demo/cached.png',
    },
  }]});
  assert.equal(project.mode, 'red');
  assert.deepEqual(project.items[0].crop, {zoom:1, offsetX:0, offsetY:0});
  assert.deepEqual(project.items[0].providerIds, {tmdb:123});
  assert.equal(project.items[0].visualId, 'visual-123');
  assert.equal(project.items[0].imageAsset.assetId, 'cached.png');
  assert.equal(project.items[0].imageName, '原图.png');
  assert.equal(project.style.headerLineGap, POSTER_DEFAULTS.style.headerLineGap);
  assert.equal(project.style.deltaMinusYOffset, POSTER_DEFAULTS.style.deltaMinusYOffset);
});

test('poster visuals normalize image, crop, readable label and anime identity', () => {
  const visual = normalizePosterVisual({
    visual_id:'visual-1',
    anime_title:'再见   拉拉',
    provider_ids:{tmdb:456},
    label:'第 5 集剧照',
    asset:{assetId:'cached.jpg',scope:'project-demo',fileName:'tmdb-s1e5.jpg',source:'tmdb'},
    crop:{zoom:1.5,offsetX:-0.2,offsetY:0.3},
    brightness:0.9,
  });
  assert.equal(visual.visualId, 'visual-1');
  assert.equal(visual.animeTitle, '再见   拉拉');
  assert.deepEqual(visual.providerIds, {tmdb:456});
  assert.equal(visual.label, '第 5 集剧照');
  assert.equal(visual.asset.assetId, 'cached.jpg');
  assert.deepEqual(visual.crop, {zoom:1.5,offsetX:-0.2,offsetY:0.3});
  assert.equal(visual.brightness, 0.9);
});

test('visual matching prefers shared TMDB identity and otherwise falls back to normalized title', () => {
  assert.equal(posterVisualMatchesItem(
    {animeTitle:'Different title', providerIds:{tmdb:123}},
    {title:'本地标题', providerIds:{tmdb:123}},
  ), true);
  assert.equal(posterVisualMatchesItem(
    {animeTitle:'再见   拉拉', providerIds:{}},
    {title:' 再见 拉拉 ', providerIds:{}},
  ), true);
  assert.equal(posterVisualMatchesItem(
    {animeTitle:'作品 A', providerIds:{tmdb:1}},
    {title:'作品 B', providerIds:{tmdb:2}},
  ), false);
});

test('controversy normalization keeps SD fields and more than ten candidates for extreme selection', () => {
  const project = normalizePosterProject({
    mode: 'controversy',
    items: Array.from({length: 24}, (_, index) => ({
      title: `Item ${index}`,
      score: 7,
      voters: 4,
      stdDev: index / 10,
      bgmStdDev: 1.2,
    })),
  });
  assert.equal(project.mode, 'controversy');
  assert.equal(project.items.length, 24);
  assert.equal(project.items[5].stdDev, 0.5);
  assert.equal(project.items[5].bgmStdDev, 1.2);
});

test('poster latin presets use Century Gothic instead of Arial', () => {
  const families = POSTER_DEFAULTS.style.fontFamilies;
  for (const role of ['headerSubtitle', 'rank', 'label', 'metric', 'trendDelta']) {
    assert.match(families[role], /Century Gothic/);
    assert.doesNotMatch(families[role], /Arial/);
  }
});

test('poster serialization strips binary/session urls but keeps provider ids and persistent image references', () => {
  const project = createPosterProject({
    style: {
      fontFamilies: {anime: 'LocalAnime'},
      fontSources: {
        anime: {filename: 'anime-local.ttf', family: 'LocalAnime', url: 'blob:font'},
        metric: 'blob:legacy-font',
      },
    },
    items:[{
      title:'A', score:8, voters:3, bgmScore:7.2,
      visualId:'visual-7',
      imageName:'a.jpg', imageUrl:'blob:image', providerIds:{tmdb:456},
      imageAsset:{assetId:'cached.jpg', scope:'project-demo', fileName:'a.jpg', source:'local', contentType:'image/jpeg', relativePath:'.local/poster-assets/project-demo/cached.jpg'},
    }],
  });
  const parsed = JSON.parse(serializePosterProject(project));
  assert.equal(parsed.items[0].imageUrl, undefined);
  assert.equal(parsed.items[0].imageName, 'a.jpg');
  assert.equal(parsed.items[0].visualId, 'visual-7');
  assert.deepEqual(parsed.items[0].providerIds, {tmdb:456});
  assert.equal(parsed.items[0].imageAsset.assetId, 'cached.jpg');
  assert.equal(parsed.items[0].imageAsset.relativePath, '.local/poster-assets/project-demo/cached.jpg');
  assert.deepEqual(parsed.style.fontSources, {anime: {filename: 'anime-local.ttf'}});
  assert.equal(parsed.style.fontFamilies.anime, 'LocalAnime');
  assert.doesNotMatch(JSON.stringify(parsed), /blob:/);
});

test('cropTransform returns centered cover at zoom 1', () => {
  const crop = cropTransform(1000, 1000, 699, 136, {zoom:1, offsetX:0, offsetY:0});
  assert.ok(Math.abs(crop.sw - 1000) < 1e-9);
  assert.ok(Math.abs(crop.sh - (1000 * 136 / 699)) < 1e-9);
  assert.ok(Math.abs(crop.sx) < 1e-9);
  assert.ok(crop.sy > 0);
});

test('cropTransform clamps zoom and offsets inside source image', () => {
  const crop = cropTransform(1600, 900, 699, 136, {zoom:2, offsetX:999, offsetY:-999});
  assert.ok(crop.sw < 1600);
  assert.ok(crop.sh < 900);
  assert.ok(crop.sx >= 0 && crop.sx + crop.sw <= 1600 + 1e-9);
  assert.ok(crop.sy >= 0 && crop.sy + crop.sh <= 900 + 1e-9);
  const clampedZoom = cropTransform(1600, 900, 699, 136, {zoom:0.1, offsetX:0, offsetY:0});
  const base = cropTransform(1600, 900, 699, 136, {zoom:1, offsetX:0, offsetY:0});
  assert.deepEqual(clampedZoom, base);
});


test('decimal trend thresholds preserve exact boundaries without rounding input', () => {
  const thresholds = {scoreBgmDown:0.4,scoreBgmUp:0.7};
  for (const mode of ['red','black','bgm-deviation']) {
    assert.equal(trendState(8.2,7.8,mode,thresholds),'flat');
    assert.equal(trendState(8.199999,7.8,mode,thresholds),'down');
    assert.equal(trendState(8.5,7.8,mode,thresholds),'up');
  }
  const sd = {controversyDown:-0.4,controversyUp:0.4};
  assert.equal(controversyTrendState(1.2,0.8,sd),'up');
  assert.equal(controversyTrendState(0.8,1.2,sd),'down');
  assert.equal(controversyTrendState(1.199999,0.8,sd),'flat');
  assert.equal(midseasonTrendState(8.2,7.8,{midseasonDown:-0.4,midseasonUp:0.4}),'flat');
  assert.equal(midseasonTrendState(8.200001,7.8,{midseasonDown:-0.4,midseasonUp:0.4}),'up');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POSTER_DEFAULTS,
  controversyTrendState,
  favoriteTrendState,
  midseasonTrendState,
  normalizePosterProject,
  normalizePosterWorkspace,
  materializePosterProject,
  serializePosterWorkspace,
  normalizePosterVisual,
  posterDisplayRows,
  posterVisualMatchesItem,
  sortPosterItems,
  trendState,
  serializePosterProject,
  cropTransform,
} from '../../web/src/poster/model.js';

function itemsFromDeltas(field, values) {
  return values.map((value, index) => {
    const item = {id: `item-${index}`, title: `Item ${index}`, score: 7, voters: 10};
    if (field === 'midseason') item.midseasonScore = 7 - value;
    if (field === 'bgm') item.bgmScore = 7 - value;
    return item;
  });
}

test('red and black sorting break score ties by more voters', () => {
  const items = [
    { title: 'A', score: 8, voters: 4 },
    { title: 'B', score: 8, voters: 6 },
    { title: 'C', score: 7, voters: 9 },
  ];
  assert.deepEqual(sortPosterItems(items, 'red').map(x => x.title), ['B', 'A', 'C']);
  assert.deepEqual(sortPosterItems(items, 'black').map(x => x.title), ['C', 'B', 'A']);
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
      
      fileName:'原图.png',
      source:'tmdb',
      contentType:'image/png',
      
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
    asset:{assetId:'cached.jpg',fileName:'tmdb-s1e5.jpg',source:'tmdb'},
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
  const project = normalizePosterProject({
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
      imageAsset:{assetId:'cached.jpg',  fileName:'a.jpg', source:'local', contentType:'image/jpeg'},
    }],
  });
  const parsed = JSON.parse(serializePosterProject(project));
  assert.equal(parsed.items[0].imageUrl, undefined);
  assert.equal(parsed.items[0].imageName, 'a.jpg');
  assert.equal(parsed.items[0].visualId, 'visual-7');
  assert.deepEqual(parsed.items[0].providerIds, {tmdb:456});
  assert.equal(parsed.items[0].imageAsset.assetId, 'cached.jpg');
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

test('all six poster modes normalize without falling back to red', () => {
  for (const mode of ['red', 'black', 'favorite', 'controversy', 'midseason-change', 'bgm-deviation']) {
    const project = normalizePosterProject({mode, items: []});
    assert.equal(project.mode, mode);
  }
});

test('new projects expose editable threshold defaults', () => {
  assert.deepEqual(POSTER_DEFAULTS.thresholds, {
    scoreBgmDown: 0,
    scoreBgmUp: 0.7,
    controversyDown: -0.5,
    controversyUp: 0.5,
    favoriteDown: 0,
    favoriteUp: 5,
    midseasonDown: 0,
    midseasonUp: 0,
  });
  const project = normalizePosterProject({mode: 'red'});
  assert.deepEqual(project.thresholds, POSTER_DEFAULTS.thresholds);
});

test('legacy red and black thresholds migrate by the project mode while new fields win', () => {
  const red = normalizePosterProject({
    mode: 'red',
    thresholds: {redDown: 0.4, redUp: 1.0, blackDown: -1, blackUp: -0.4},
  });
  assert.equal(red.thresholds.scoreBgmDown, 0.4);
  assert.equal(red.thresholds.scoreBgmUp, 1.0);

  const black = normalizePosterProject({
    mode: 'black',
    thresholds: {redDown: 0.4, redUp: 1.0, blackDown: -1, blackUp: -0.4},
  });
  assert.equal(black.thresholds.scoreBgmDown, -1);
  assert.equal(black.thresholds.scoreBgmUp, -0.4);

  const current = normalizePosterProject({
    mode: 'black',
    thresholds: {scoreBgmDown: 0.1, scoreBgmUp: 0.8, blackDown: -1, blackUp: -0.4},
  });
  assert.equal(current.thresholds.scoreBgmDown, 0.1);
  assert.equal(current.thresholds.scoreBgmUp, 0.8);
});

test('legacy controversy split thresholds are intentionally replaced by new unified defaults', () => {
  const project = normalizePosterProject({
    mode: 'controversy',
    thresholds: {
      controversyHighDown: 0.2,
      controversyHighUp: 0.7,
      controversyLowDown: -0.7,
      controversyLowUp: -0.3,
    },
  });
  assert.equal(project.thresholds.controversyDown, -0.5);
  assert.equal(project.thresholds.controversyUp, 0.5);
});

test('serialization keeps only the new threshold structure', () => {
  const project = normalizePosterProject({
    mode: 'red',
    thresholds: {redDown: 0.4, redUp: 1.0},
  });
  const serialized = JSON.parse(serializePosterProject(project));
  assert.deepEqual(Object.keys(serialized.thresholds).sort(), [
    'controversyDown',
    'controversyUp',
    'favoriteDown',
    'favoriteUp',
    'midseasonDown',
    'midseasonUp',
    'scoreBgmDown',
    'scoreBgmUp',
  ]);
  assert.equal(serialized.thresholds.redDown, undefined);
  assert.equal(serialized.thresholds.redUp, undefined);
});

test('midseason fields normalize from camelCase and snake_case', () => {
  const project = normalizePosterProject({
    mode: 'midseason-change',
    items: [
      {title: 'A', score: 8, midseasonScore: 6.5, midseasonVoters: 7},
      {title: 'B', score: 7, midseason_score: 7.5, midseason_voters: 4},
    ],
  });
  assert.equal(project.items[0].midseasonScore, 6.5);
  assert.equal(project.items[0].midseasonVoters, 7);
  assert.equal(project.items[1].midseasonScore, 7.5);
  assert.equal(project.items[1].midseasonVoters, 4);
});

test('score-vs-Bangumi arrows share one adjustable threshold pair in red black and deviation modes', () => {
  for (const mode of ['red', 'black', 'bgm-deviation']) {
    assert.equal(trendState(7.69, 7, mode), 'flat');
    assert.equal(trendState(7.70, 7, mode), 'up');
    assert.equal(trendState(6.99, 7, mode), 'down');
    assert.equal(trendState(7.20, 7, mode, {scoreBgmDown: 0.1, scoreBgmUp: 0.3}), 'flat');
  }
});

test('controversy arrows use one adjustable delta-SD threshold pair', () => {
  assert.equal(controversyTrendState(1.50, 1.00), 'up');
  assert.equal(controversyTrendState(1.60, 1.00), 'up');
  assert.equal(controversyTrendState(0.40, 1.00), 'down');
  assert.equal(controversyTrendState(0.50, 1.00), 'down');
  assert.equal(controversyTrendState(1.10, 1.00), 'flat');

  assert.equal(
    controversyTrendState(1.25, 1.00, {controversyDown: -0.2, controversyUp: 0.2}),
    'up',
  );
});

test('midseason arrows use adjustable positive negative boundaries with zero flat by default', () => {
  assert.equal(midseasonTrendState(7.01, 7.00), 'up');
  assert.equal(midseasonTrendState(6.99, 7.00), 'down');
  assert.equal(midseasonTrendState(7.00, 7.00), 'flat');
  const thresholds = {midseasonDown: -0.3, midseasonUp: 0.3};
  assert.equal(midseasonTrendState(7.2, 7, thresholds), 'flat');
  assert.equal(midseasonTrendState(7.4, 7, thresholds), 'up');
  assert.equal(midseasonTrendState(6.6, 7, thresholds), 'down');
});

test('midseason-change selects five most improved and five most declined without overlap', () => {
  const items = itemsFromDeltas('midseason', [-2, -1.5, -1, -0.5, -0.2, 0.1, 0.4, 0.8, 1.2, 1.6, 2.0, 2.5]);
  const rows = posterDisplayRows(items, 'midseason-change');
  assert.deepEqual(rows.slice(0, 5).map((row) => row.section), Array(5).fill('improved'));
  assert.deepEqual(rows.slice(5).map((row) => row.section), Array(5).fill('declined'));
  assert.deepEqual(rows.map((row) => row.displayRank), [1,2,3,4,5,1,2,3,4,5]);
  assert.deepEqual(rows.slice(0, 5).map((row) => row.item.id), ['item-11','item-10','item-9','item-8','item-7']);
  assert.deepEqual(rows.slice(5).map((row) => row.item.id), ['item-0','item-1','item-2','item-3','item-4']);
  assert.equal(new Set(rows.map((row) => row.item.id)).size, 10);
});

test('bgm-deviation selects five most above and five most below Bangumi without overlap', () => {
  const items = itemsFromDeltas('bgm', [-1.2, -0.9, -0.4, -0.2, -0.1, 0.1, 0.3, 0.5, 0.8, 1.0, 1.4, 1.8]);
  const rows = posterDisplayRows(items, 'bgm-deviation');
  assert.deepEqual(rows.slice(0, 5).map((row) => row.section), Array(5).fill('above'));
  assert.deepEqual(rows.slice(5).map((row) => row.section), Array(5).fill('below'));
  assert.deepEqual(rows.slice(0, 5).map((row) => row.item.id), ['item-11','item-10','item-9','item-8','item-7']);
  assert.deepEqual(rows.slice(5).map((row) => row.item.id), ['item-0','item-1','item-2','item-3','item-4']);
  assert.equal(new Set(rows.map((row) => row.item.id)).size, 10);
});

test('new mode defaults use the agreed headers', () => {
  const mid = normalizePosterProject({mode: 'midseason-change'});
  assert.equal(mid.comparisonLabel, 'VS MID-SEASON');
  assert.match(mid.subtitle, /MOST IMPROVED \/ MOST DECLINED/);
  const bgm = normalizePosterProject({mode: 'bgm-deviation'});
  assert.equal(bgm.comparisonLabel, 'VS BANGUMI');
  assert.match(bgm.subtitle, /MOST ABOVE BANGUMI \/ MOST BELOW BANGUMI/);
});

test('favorite mode sorts by points and breaks ties by more Top5 appearances', () => {
  const items = [
    {title: 'A', favoritePoints: 10, top5Count: 2},
    {title: 'B', favoritePoints: 10, top5Count: 3},
    {title: 'C', favoritePoints: 12, top5Count: 2},
  ];
  assert.deepEqual(sortPosterItems(items, 'favorite').map((item) => item.title), ['C', 'B', 'A']);
  assert.deepEqual(posterDisplayRows(items, 'favorite').map((row) => row.displayRank), [1, 2, 3]);
});

test('favorite normalization keeps favorite points, Top5 count and score rank', () => {
  const project = normalizePosterProject({
    mode: 'favorite',
    items: [{title: 'A', favorite_points: 28, top5_count: 7, score_rank: 15}],
  });
  assert.equal(project.mode, 'favorite');
  assert.equal(project.comparisonLabel, 'VS SCORE RANK');
  assert.equal(project.items[0].favoritePoints, 28);
  assert.equal(project.items[0].top5Count, 7);
  assert.equal(project.items[0].scoreRank, 15);
});

test('favorite arrows reserve up for large rises, flat for ordinary rises and down for any fall', () => {
  assert.equal(favoriteTrendState(1, 15), 'up');
  assert.equal(favoriteTrendState(5, 8), 'flat');
  assert.equal(favoriteTrendState(3, 2), 'down');
  assert.equal(favoriteTrendState(6, 6), 'flat');
});

test('finale poster modes use finale copy when a project omits title metadata', () => {
  const red = normalizePosterProject({mode: 'red'});
  assert.equal(red.title, '7月新番完结评分 TOP 10');
  assert.equal(red.subtitle, 'SEASON FINALE TOP 10 ANIME');

  const black = normalizePosterProject({mode: 'black'});
  assert.equal(black.title, '7月新番完结黑榜 BOTTOM 10');
  assert.equal(black.subtitle, 'SEASON FINALE BOTTOM 10 ANIME');

  const controversy = normalizePosterProject({mode: 'controversy'});
  assert.equal(controversy.title, '7月新番完结争议度');

  const favorite = normalizePosterProject({mode: 'favorite'});
  assert.equal(favorite.title, '7月新番完结喜爱度 TOP 10');
});

test('workspace stores only a visual reference and materializes current shared parameters',()=>{
  const raw={mode:'red',items:[{id:'r',title:'A',visualId:'v',crop:{zoom:4},brightness:0.3}]};
  const workspace=normalizePosterWorkspace(raw);
  const visual=normalizePosterVisual({visualId:'v',animeTitle:'A',asset:{assetId:'image.png'},crop:{zoom:2},brightness:0.7});
  for(const field of ['crop','imageAsset','imageName','imageUrl','brightness']) assert.equal(field in workspace.items[0],false);
  assert.equal(materializePosterProject(workspace,[visual]).items[0].crop.zoom,2);
  visual.crop.zoom=3;
  assert.equal(materializePosterProject(workspace,[visual]).items[0].crop.zoom,3);
  assert.equal(serializePosterWorkspace(workspace).items[0].visualId,'v');
  assert.equal('crop' in serializePosterWorkspace(workspace).items[0],false);
});

test('workspace assigns distinct IDs to imported duplicate entries',()=>{
  const workspace=normalizePosterWorkspace({items:[{id:'same',title:'A'},{id:'same',title:'B'}]});
  assert.equal(new Set(workspace.items.map(item=>item.id)).size,2);
  assert.deepEqual(serializePosterWorkspace(workspace).items.map(item=>item.id),workspace.items.map(item=>item.id));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../../../web/src/poster-model.js';
import {build,compare,joinData} from '../scripts/rankings.mjs';

const modern = model.POSTER_MODES?.includes('midseason-change') ?? false;
const works = Array.from({length:12},(_,i)=>({
  id:'w'+i,title:'Work '+i,score:4+i*.4,voters:i<2?7:10,
  stdDev:.2+i*.15,bgmScore:6,bgmStdDev:1,
  favoritePoints:20-i,top5Count:4,midseasonScore:6,midseasonVoters:4,
}));
const data = {works};
const entry = thresholds => ({title:'Fixture',subtitle:'Fixture',thresholds});
const score = modern ? {scoreBgmDown:0,scoreBgmUp:.7} : {redDown:0,redUp:.7};
const black = modern ? score : {blackDown:-1,blackUp:-.4};
const controversy = modern ? {controversyDown:-.5,controversyUp:.5}
  : {controversyHighDown:.2,controversyHighUp:.7,controversyLowDown:-.7,controversyLowUp:-.3};
const config = {minVoters:7,historicalMinVoters:4,modes:{
  red:entry(score), black:entry(black), controversy:entry(controversy),
  favorite:entry({favoriteDown:0,favoriteUp:5}),
  ...(modern?{'midseason-change':entry({midseasonDown:0,midseasonUp:0}),
    'bgm-deviation':entry(score)}:{})
}};

test('same editor model for all available modes; scores ranked before slicing',()=>{
  const result=build(data,config);
  assert.equal(result.fullScoreRanking.length,12);
  assert.equal(result.fullFavoriteRanking.length,12);
  assert.equal(result.fullFavoriteRanking[0].delta,11);
  assert.equal(result.fullScoreRanking[0].id,'w11');
  assert.equal(result.modes.favorite.rows[0].item.scoreRank,12);
  assert.equal(result.modes.favorite.rows[0].delta,11);
  for (const mode of Object.keys(config.modes)) {
    assert.deepEqual(result.modes[mode].issues,[],mode);
    assert.equal(result.projects[mode].items.length,10);
    assert.equal(new Set(result.projects[mode].items.map(w=>w.id)).size,10);
    const project=model.normalizePosterProject(result.projects[mode]);
    assert.deepEqual(model.posterDisplayRows(project.items,mode).map(row=>row.item.id),
      result.modes[mode].rows.map(row=>row.item.id));
  }
});

test('candidate and actual row changes, not just counts',()=>{
  const trials=compare(data,[config,{...config,minVoters:8}]);
  assert.deepEqual(trials[1].changesFromFirst.exited,['w1','w0']);
  assert.equal(trials[1].eligibleIds.length,10);
  assert.deepEqual(trials[1].changesFromFirst.modes.black.exited,['w0','w1']);
  assert.equal(trials[1].modes.favorite.rows[0].trend,null);
  assert.equal(trials[1].fullFavoriteRanking[0].scoreRank,null);
  assert.equal(trials[1].projects.favorite,undefined);
});

test('threshold candidates actually change the editor trend',()=>{
  const t2=modern?{scoreBgmDown:0,scoreBgmUp:2.5}:{redDown:0,redUp:2.5};
  const a={...config,modes:{red:entry(score)}};
  const b={...config,modes:{red:entry(t2)}};
  const trials=compare(data,[a,b]);
  assert.ok(trials[1].changesFromFirst.modes.red.changed.length>0);
});

test('missing comparison and malformed thresholds are not hidden',()=>{
  const invalid={works:works.map(w=>w.id==='w11'?{...w,bgmScore:null}:w)};
  const result=build(invalid,{...config,modes:{red:entry(score)}});
  assert.equal(result.modes.red.rows[0].trend,null);
  assert.equal(result.projects.red,undefined);
  assert.throws(()=>build(data,{...config,modes:{red:entry({})}}),/bounds/);
  assert.throws(()=>build({works:[works[0],works[0]]},config),/duplicate/);
});

test('join uses explicit work IDs and refuses unreviewed snapshot reports',()=>{
  const current={works:[{id:'a',title:'A',score:8,voters:10}]};
  const history={works:[{id:'a',score:7,voters:4},{id:'old',score:5,voters:4}]};
  const bgm={works:[{id:'a',bgmScore:6.9,bgmStdDev:1}]};
  const result=joinData(current,history,bgm);
  assert.equal(result.works[0].midseasonScore,7);
  assert.equal(result.works[0].bgmScore,6.9);
  assert.deepEqual(result.matches.historicalOnly,['old']);
  assert.throws(()=>joinData(current,history,{...bgm,freshnessVerified:false}),/Review Bangumi/);
});

test('six-mode sign checks do not mislabel a positive tail as below', {skip:!modern},()=>{
  const allAbove={works:works.map(w=>({...w,bgmScore:1}))};
  const r=build(allAbove,{...config,modes:{'bgm-deviation':entry(score)}});
  assert.ok(r.modes['bgm-deviation'].issues.some(s=>s.includes('section sign')));
  assert.equal(r.projects['bgm-deviation'],undefined);
});

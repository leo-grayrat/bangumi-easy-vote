// Rank and preview with the SAME model used by the checked-out EasyVote editor.
import * as model from '../../../web/src/poster-model.js';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const modes = model.POSTER_MODES ?? ['red', 'black', 'controversy', 'favorite'];
const modern = modes.includes('midseason-change');
const dual = new Set(['controversy', 'midseason-change', 'bgm-deviation']);
const numeric = n => typeof n === 'number' && Number.isFinite(n);
const integer = n => Number.isInteger(n) && n >= 0;
const read = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n', 'utf8');

function index(rows) {
  const map = new Map();
  for (const row of rows) {
    if (typeof row.id !== 'string' || !row.id.trim() || map.has(row.id)) {
      throw new Error('Missing or duplicate work id: ' + row.id);
    }
    map.set(row.id, row);
  }
  return map;
}

// Both external tables must already use explicitly matched canonical work IDs.
export function joinData(current, historical = {works: []}, bgm = {works: []}) {
  if (bgm.freshnessVerified === false || bgm.works.some(w => ['review','error'].includes(w.status))) {
    throw new Error('Review Bangumi snapshots and create an accepted comparison table before joining');
  }
  const previous = index(historical.works);
  const external = index(bgm.works);
  const currentIds = index(current.works);
  return {
    works: current.works.map(row => {
      const h = previous.get(row.id), b = external.get(row.id);
      return {...row, midseasonScore: h?.score ?? null, midseasonVoters: h?.voters ?? null,
        bgmScore: b?.bgmScore ?? null, bgmStdDev: b?.bgmStdDev ?? null};
    }),
    matches: {
      missingHistorical: [...currentIds.keys()].filter(id => !previous.has(id)),
      historicalOnly: [...previous.keys()].filter(id => !currentIds.has(id)),
      missingBangumi: [...currentIds.keys()].filter(id => !external.has(id)),
      bangumiOnly: [...external.keys()].filter(id => !currentIds.has(id)),
    },
  };
}

function validateWorks(works) {
  index(works);
  for (const w of works) {
    if (typeof w.title !== 'string' || !w.title.trim() || !integer(w.voters)) {
      throw new Error('Invalid title or voters: ' + w.id);
    }
    for (const key of ['score', 'bgmScore', 'midseasonScore']) {
      if (w[key] != null && (!numeric(w[key]) || w[key] < 1 || w[key] > 10)) {
        throw new Error('Invalid ' + key + ': ' + w.id);
      }
    }
    for (const key of ['stdDev', 'bgmStdDev']) {
      if (w[key] != null && (!numeric(w[key]) || w[key] < 0)) {
        throw new Error('Invalid ' + key + ': ' + w.id);
      }
    }
    if ((w.voters > 0 && !numeric(w.score)) || (w.voters === 0 && w.score != null)) {
      throw new Error('Inconsistent score/voters: ' + w.id);
    }
    for (const key of ['favoritePoints', 'top5Count', 'midseasonVoters']) {
      if (w[key] != null && !integer(w[key])) throw new Error('Invalid ' + key + ': ' + w.id);
    }
  }
}

function validateThresholds(mode, t) {
  if (!t || typeof t !== 'object') throw new Error('Explicit thresholds required for ' + mode);
  const pairs = mode === 'favorite' ? [['favoriteDown', 'favoriteUp']]
    : mode === 'midseason-change' ? [['midseasonDown', 'midseasonUp']]
    : mode === 'controversy' ? modern ? [['controversyDown', 'controversyUp']]
      : [['controversyHighDown','controversyHighUp'], ['controversyLowDown','controversyLowUp']]
    : modern ? [['scoreBgmDown','scoreBgmUp']]
      : [[mode + 'Down', mode + 'Up']];
  for (const [l,u] of pairs) {
    if (!numeric(t[l]) || !numeric(t[u]) || t[l] > t[u] ||
        (mode === 'controversy' && t[l] === t[u])) {
      throw new Error('Invalid/missing explicit bounds: ' + l + ', ' + u);
    }
  }
}

function decorate(row, mode, thresholds) {
  const w = row.item, rank = row.displayRank;
  let delta = null, trend = null;
  if (mode === 'favorite') {
    if (numeric(w.scoreRank)) {
      delta = w.scoreRank - rank;
      trend = model.favoriteTrendState(rank, w.scoreRank, thresholds);
    }
  } else if (mode === 'controversy') {
    if (numeric(w.bgmStdDev)) {
      delta = w.stdDev - w.bgmStdDev;
      trend = model.controversyTrendState(w.stdDev, w.bgmStdDev, row.section, thresholds);
    }
  } else if (mode === 'midseason-change') {
    delta = w.score - w.midseasonScore;
    trend = model.midseasonTrendState(w.score, w.midseasonScore, thresholds);
  } else if (numeric(w.bgmScore)) {
    delta = w.score - w.bgmScore;
    trend = model.trendState(w.score, w.bgmScore, mode, thresholds);
  }
  return {...row, delta, trend};
}

function posterItem(w) {
  const keys = ['id','title','titleLines','score','voters','bgmScore','stdDev','bgmStdDev',
    'favoritePoints','top5Count','scoreRank','midseasonScore','midseasonVoters'];
  return Object.fromEntries(keys.filter(k => w[k] !== undefined).map(k => [k,w[k]]));
}

export function build(data, config) {
  validateWorks(data.works);
  if (!integer(config.minVoters) || config.minVoters < 1) throw new Error('minVoters must be a positive integer');
  const configured = Object.keys(config.modes ?? {});
  if (!configured.length || configured.some(m => !modes.includes(m))) {
    throw new Error('Select supported modes explicitly; current model supports: ' + modes.join(', '));
  }
  if (configured.includes('midseason-change') &&
      (!integer(config.historicalMinVoters) || config.historicalMinVoters < 1)) {
    throw new Error('historicalMinVoters must be explicit and positive');
  }
  const eligible = data.works.filter(w => w.voters >= config.minVoters && numeric(w.score));
  const full = model.sortPosterItems(eligible, 'red');
  const scoreRanks = new Map(full.map((w,i) => [w.id,i+1]));
  const scoreGroups = new Map();
  for (const w of full) {
    const key = JSON.stringify([w.score,w.voters]);
    const ids = scoreGroups.get(key) ?? []; ids.push(w.id); scoreGroups.set(key,ids);
  }
  const scored = data.works.map(w => ({...w, scoreRank: scoreRanks.get(w.id) ?? null}));
  const base = scored.filter(w => scoreRanks.has(w.id));
  const favoriteFull = model.sortPosterItems(scored.filter(w => w.favoritePoints > 0 && w.top5Count > 0), 'favorite');
  const fullFavoriteRanking = favoriteFull.map((w,i)=>({id:w.id,title:w.title,rank:i+1,
    favoritePoints:w.favoritePoints,top5Count:w.top5Count,scoreRank:w.scoreRank,
    delta:w.scoreRank === null ? null : w.scoreRank-(i+1)}));
  const report = {minVoters:config.minVoters, historicalMinVoters:config.historicalMinVoters ?? null,
    eligibleIds: full.map(w=>w.id), fullFavoriteRanking, scoreTies:[...scoreGroups.values()].filter(ids=>ids.length>1), fullScoreRanking: full.map((w,i)=>({id:w.id,title:w.title,score:w.score,voters:w.voters,rank:i+1})),
    modes:{}, projects:{}};
  for (const mode of configured) {
    const c = config.modes[mode], t = c.thresholds;
    if (typeof c.title !== 'string' || !c.title.trim() || typeof c.subtitle !== 'string') {
      throw new Error('Explicit title and subtitle required: ' + mode);
    }
    validateThresholds(mode,t);
    let candidates = base;
    if (mode === 'favorite') candidates = favoriteFull;
    if (mode === 'controversy') candidates = base.filter(w => numeric(w.stdDev));
    if (mode === 'midseason-change') candidates = base.filter(w => numeric(w.midseasonScore) &&
      w.midseasonVoters >= config.historicalMinVoters);
    if (mode === 'bgm-deviation') candidates = base.filter(w => numeric(w.bgmScore));
    const rows = model.posterDisplayRows(candidates, mode).map(row => decorate(row, mode,t));
    const issues = [];
    if (rows.length !== 10) issues.push('fewer than 10 display rows; review layout');
    if (rows.some(r => r.delta === null)) issues.push('missing comparison among displayed works');
    if (mode === 'midseason-change' || mode === 'bgm-deviation') {
      if (rows.some(r => ['improved','above'].includes(r.section) ? r.delta <= 0 : r.delta >= 0)) {
        issues.push('section sign does not match improved/declined or above/below; review candidates');
      }
    }
    if (mode === 'controversy' && base.some(w => !numeric(w.stdDev))) issues.push('missing eligible work SD');
    const pairs = new Map();
    for (const w of candidates) {
      const keys = mode === 'favorite' ? [w.favoritePoints,w.top5Count]
        : mode === 'controversy' ? [w.stdDev,w.voters]
        : mode === 'midseason-change' ? [w.score-w.midseasonScore,w.midseasonVoters,w.voters]
        : mode === 'bgm-deviation' ? [w.score-w.bgmScore,w.voters]
        : [w.score,w.voters];
      const k = JSON.stringify(keys);
      const a = pairs.get(k) ?? []; a.push(w.id); pairs.set(k,a);
    }
    report.modes[mode] = {candidateCount:candidates.length, candidateIds:candidates.map(w=>w.id),
      excludedIds:(mode==='favorite'?scored:base).filter(w=>!candidates.some(c=>c.id===w.id)).map(w=>w.id),
      rows, issues, ties:[...pairs.values()].filter(ids=>ids.length>1)};
    // Keep a diagnostic preview even when the editor would present invalid data.
    if (issues.length) continue;
    const project = {mode,title:c.title,subtitle:c.subtitle,thresholds:t,items:rows.map(r=>posterItem(r.item))};
    if (c.comparisonLabel !== undefined) project.comparisonLabel = c.comparisonLabel;
    const normalized = model.normalizePosterProject(project);
    const roundtrip = model.posterDisplayRows(normalized.items, mode).map(row=>decorate(row,mode,normalized.thresholds));
    if (JSON.stringify(rows.map(r=>[r.item.id,r.section,r.displayRank,r.delta,r.trend])) !==
        JSON.stringify(roundtrip.map(r=>[r.item.id,r.section,r.displayRank,r.delta,r.trend]))) {
      report.modes[mode].issues.push('normalized editor project differs from preview');
      continue;
    }
    report.projects[mode] = project;
  }
  return report;
}

export function compare(data, configs) {
  if (!Array.isArray(configs) || !configs.length) throw new Error('provide nonempty configs array');
  const trials = configs.map(c=>build(data,c));
  const baseline = trials[0];
  return trials.map((trial,i)=>({...trial, label:configs[i].label ?? String(i+1),
    changesFromFirst:{
      entered:trial.eligibleIds.filter(id=>!baseline.eligibleIds.includes(id)),
      exited:baseline.eligibleIds.filter(id=>!trial.eligibleIds.includes(id)),
      modes:Object.fromEntries(Object.entries(trial.modes).map(([mode,value])=>{
        const old = baseline.modes[mode]?.rows ?? [];
        const oldById = new Map(old.map(r=>[r.item.id,r]));
        const newIds = new Set(value.rows.map(r=>r.item.id));
        return [mode,{entered:value.rows.filter(r=>!oldById.has(r.item.id)).map(r=>r.item.id),
          exited:old.filter(r=>!newIds.has(r.item.id)).map(r=>r.item.id),
          changed:value.rows.filter(r=>oldById.has(r.item.id)).flatMap(r=>{
            const prev=oldById.get(r.item.id);
            return r.trend!==prev.trend || r.displayRank!==prev.displayRank || r.section!==prev.section
              ? [{id:r.item.id,before:{rank:prev.displayRank,section:prev.section,trend:prev.trend},
                  after:{rank:r.displayRank,section:r.section,trend:r.trend}}] : [];
          })}];
      }))
    }}));
}

function main(args) {
  const [command,...rest] = args;
  if (command === 'join' && rest.length === 4) {
    const [current,historical,bgm,out] = rest;
    write(out,joinData(read(current),historical==='-'?undefined:read(historical),bgm==='-'?undefined:read(bgm)));
  } else if (command === 'build' && rest.length === 3) {
    const [input,config,dir] = rest;
    const result = build(read(input),read(config));
    // A new output directory avoids confusing an old successful export with a failed trial.
    mkdirSync(dir);
    write(join(dir,'report.json'),result);
    for (const [mode,project] of Object.entries(result.projects)) write(join(dir,mode+'.json'),project);
  } else if (command === 'compare' && rest.length === 3) {
    const [input,configs,out] = rest;
    write(out,compare(read(input),read(configs)));
  } else if (command === 'sweep' && rest.length >= 4) {
    const [input,config,out,...thresholds] = rest;
    const base = read(config);
    write(out,compare(read(input),thresholds.map(n=>({...base,minVoters:Number(n),label:'n≥'+n}))));
  } else {
    throw new Error('Usage:\n  rankings.mjs join current.json history.json|- bgm.json|- joined.json\n  rankings.mjs build joined.json config.json new-output-dir\n  rankings.mjs compare joined.json configs.json comparison.json\n  rankings.mjs sweep joined.json config.json comparison.json 4 5 6');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

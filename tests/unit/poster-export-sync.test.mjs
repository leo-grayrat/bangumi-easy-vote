import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POSTER_MODES,
  materializePosterProject,
  normalizePosterProject,
  normalizePosterVisual,
  normalizePosterWorkspace,
  serializePosterProject,
  serializePosterWorkspace,
} from '../../web/src/poster/model.js';
import {
  createPosterWorkspaceStore,
  loadPosterWorkspace,
  posterWorkspaceRevision,
  savePosterWorkspace,
} from '../../web/src/poster/persistence.js';

test('normalizePosterProject preserves lastExported snapshot independently from live edits', () => {
  const raw = {
    mode: 'controversy',
    title: '10月新番中期争议度（草稿）',
    subtitle: 'DRAFT CONTROVERSY SUBTITLE',
    thresholds: {
      controversyDown: -0.5,
      controversyUp: 0.5,
    },
    lastExported: {
      title: '10月新番中期争议度',
      subtitle: 'MIDSEASON CONTROVERSY',
      thresholds: {
        controversyDown: -0.35,
        controversyUp: 0.8,
      },
      exportedAt: '2026-10-15T12:34:56.000Z',
    },
    items: [
      {id: 'a', title: '冰之城墙 第2期', score: 7.4, voters: 20, stdDev: 2.1, bgmStdDev: 1.44},
    ],
  };

  const normalized = normalizePosterProject(raw);

  assert.ok(normalized.lastExported && typeof normalized.lastExported === 'object');
  assert.equal(normalized.lastExported.title, '10月新番中期争议度');
  assert.equal(normalized.lastExported.subtitle, 'MIDSEASON CONTROVERSY');
  assert.equal(normalized.lastExported.thresholds?.controversyDown, -0.35);
  assert.equal(normalized.lastExported.thresholds?.controversyUp, 0.8);
  assert.equal(normalized.lastExported.exportedAt, '2026-10-15T12:34:56.000Z');

  // Live project fields remain distinct from lastExported snapshot.
  assert.equal(normalized.title, '10月新番中期争议度（草稿）');
  assert.equal(normalized.thresholds.controversyUp, 0.5);

  // Mutating input or live thresholds must not mutate lastExported snapshot.
  raw.lastExported.thresholds.controversyUp = 9.9;
  normalized.thresholds.controversyUp = 1.25;
  assert.equal(normalized.lastExported.thresholds.controversyUp, 0.8);
});

test('lastExported round-trips through workspace, materialization and serialization across all modes', () => {
  const visual = normalizePosterVisual({
    visualId: 'vis-shared',
    animeTitle: '测试动画',
    asset: {assetId: 'a'.repeat(64) + '.png', fileName: 'cover.png', source: 'local', contentType: 'image/png'},
    crop: {zoom: 1.4, offsetX: 0.1, offsetY: -0.2},
    brightness: 0.85,
  });

  const modeThresholdChecks = {
    red: ['scoreBgmDown', 'scoreBgmUp', 0.1, 0.85],
    black: ['scoreBgmDown', 'scoreBgmUp', -0.25, 0.6],
    controversy: ['controversyDown', 'controversyUp', -0.35, 0.8],
    favorite: ['favoriteDown', 'favoriteUp', -1, 7],
    'midseason-change': ['midseasonDown', 'midseasonUp', -0.2, 0.3],
    'bgm-deviation': ['scoreBgmDown', 'scoreBgmUp', -0.15, 0.9],
  };

  for (const mode of POSTER_MODES) {
    const [downKey, upKey, downVal, upVal] = modeThresholdChecks[mode];
    const exportedAt = '2026-10-20T08:00:00.000Z';
    const raw = {
      mode,
      title: `最终标题-${mode}`,
      subtitle: `FINAL-${mode.toUpperCase()}`,
      thresholds: {[downKey]: downVal, [upKey]: upVal},
      lastExported: {
        title: `上次导出-${mode}`,
        subtitle: `EXPORTED-${mode.toUpperCase()}`,
        thresholds: {[downKey]: downVal, [upKey]: upVal},
        exportedAt,
      },
      items: [
        {
          id: `item-${mode}`,
          title: '测试动画',
          score: 8.2,
          voters: 18,
          bgmScore: 7.5,
          visualId: 'vis-shared',
          crop: {zoom: 3},
          imageUrl: 'blob:should-be-stripped',
        },
      ],
    };

    const workspace = normalizePosterWorkspace(raw);
    assert.equal('crop' in workspace.items[0], false, `${mode}: workspace strips visual fields`);
    assert.equal(workspace.lastExported?.title, `上次导出-${mode}`);
    assert.equal(workspace.lastExported?.subtitle, `EXPORTED-${mode.toUpperCase()}`);
    assert.equal(workspace.lastExported?.thresholds?.[downKey], downVal);
    assert.equal(workspace.lastExported?.thresholds?.[upKey], upVal);
    assert.equal(workspace.lastExported?.exportedAt, exportedAt);

    const workspacePayload = serializePosterWorkspace(workspace);
    assert.equal(workspacePayload.lastExported?.title, `上次导出-${mode}`);
    assert.equal(workspacePayload.lastExported?.thresholds?.[upKey], upVal);
    assert.equal(workspacePayload.lastExported?.exportedAt, exportedAt);

    const materialized = materializePosterProject(workspace, [visual]);
    assert.equal(materialized.items[0].crop.zoom, 1.4);
    assert.equal(materialized.lastExported?.title, `上次导出-${mode}`);
    assert.equal(materialized.lastExported?.thresholds?.[upKey], upVal);

    const serialized = JSON.parse(serializePosterProject(materialized));
    assert.equal(serialized.lastExported?.title, `上次导出-${mode}`);
    assert.equal(serialized.lastExported?.subtitle, `EXPORTED-${mode.toUpperCase()}`);
    assert.equal(serialized.lastExported?.thresholds?.[downKey], downVal);
    assert.equal(serialized.lastExported?.thresholds?.[upKey], upVal);
    assert.equal(serialized.lastExported?.exportedAt, exportedAt);
    assert.doesNotMatch(JSON.stringify(serialized), /blob:/);
  }
});

test('legacy archives without lastExported stay backward-compatible and upgrade cleanly', () => {
  const legacy = {
    version: 1,
    mode: 'red',
    title: '7月新番完结评分 TOP 10',
    subtitle: 'SEASON FINALE TOP 10 ANIME',
    comparisonLabel: 'VS BANGUMI',
    thresholds: {
      scoreBgmDown: 0,
      scoreBgmUp: 0.7,
      controversyDown: -0.5,
      controversyUp: 0.5,
      favoriteDown: 0,
      favoriteUp: 5,
      midseasonDown: 0,
      midseasonUp: 0,
    },
    style: {
      headerLineGap: 20,
      deltaMinusYOffset: 3,
      fontSizes: {headerTitle: 58},
    },
    items: [
      {
        id: 'legacy-1',
        title: '穹庐下的魔女',
        titleLines: ['穹庐下的', '魔女'],
        score: 8.55,
        voters: 20,
        bgmScore: 7.96,
        providerIds: {tmdb: 999},
        visualId: 'legacy-vis',
      },
    ],
  };

  // 1. Legacy input without lastExported must load cleanly without fabricating a snapshot.
  const project = normalizePosterProject(legacy);
  const workspace = normalizePosterWorkspace(legacy);
  const serializedProject = JSON.parse(serializePosterProject(project));
  const serializedWorkspace = serializePosterWorkspace(workspace);

  for (const candidate of [project, workspace, serializedProject, serializedWorkspace]) {
    assert.equal(candidate.mode, 'red');
    assert.equal(candidate.title, '7月新番完结评分 TOP 10');
    assert.equal(candidate.subtitle, 'SEASON FINALE TOP 10 ANIME');
    assert.equal(candidate.thresholds.scoreBgmUp, 0.7);
    assert.equal(candidate.style.headerLineGap, 20);
    assert.equal(candidate.style.fontSizes.headerTitle, 58);
    assert.equal(candidate.items[0].id, 'legacy-1');
    assert.deepEqual(candidate.items[0].titleLines, ['穹庐下的', '魔女']);
    assert.deepEqual(candidate.items[0].providerIds, {tmdb: 999});
    assert.equal(candidate.lastExported == null, true);
  }

  // 2. Malformed non-object lastExported values must not throw or leak invalid primitives.
  for (const malformed of [null, undefined, 'bad-snapshot', 42, []]) {
    const safe = normalizePosterProject({...legacy, lastExported: malformed});
    assert.equal(safe.lastExported == null, true);
  }

  // 3. Upgrading a legacy archive with lastExported keeps all legacy fields intact.
  const upgraded = serializePosterWorkspace(normalizePosterWorkspace({
    ...legacy,
    lastExported: {
      title: legacy.title,
      subtitle: legacy.subtitle,
      thresholds: legacy.thresholds,
      exportedAt: '2026-10-21T09:30:00.000Z',
    },
  }));
  assert.equal(upgraded.style.headerLineGap, 20);
  assert.equal(upgraded.items[0].visualId, 'legacy-vis');
  assert.equal(upgraded.lastExported?.title, legacy.title);
  assert.equal(upgraded.lastExported?.thresholds?.scoreBgmUp, 0.7);
  assert.equal(upgraded.lastExported?.exportedAt, '2026-10-21T09:30:00.000Z');
});

test('workspace persistence transmits lastExported on save and isolates rejected writes', async () => {
  const puts = [];
  let failNext = false;
  let storedProject = null;
  let rev = 0;

  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'PUT') {
      const body = JSON.parse(options.body);
      puts.push({url, body});
      if (failNext) {
        failNext = false;
        return Response.json({error: 'injected disk write error'}, {status: 400});
      }
      storedProject = body.project;
      rev += 1;
      return Response.json({stored: true, revision: `rev-${rev}`});
    }
    return Response.json({project: storedProject, revision: rev ? `rev-${rev}` : null});
  };

  assert.equal(await loadPosterWorkspace('controversy', fetchImpl), null);

  const exportedWorkspace = serializePosterWorkspace(normalizePosterWorkspace({
    mode: 'controversy',
    title: '10月新番争议度',
    subtitle: 'OCTOBER CONTROVERSY',
    thresholds: {controversyDown: -0.35, controversyUp: 0.8},
    lastExported: {
      title: '10月新番争议度',
      subtitle: 'OCTOBER CONTROVERSY',
      thresholds: {controversyDown: -0.35, controversyUp: 0.8},
      exportedAt: '2026-10-22T10:00:00.000Z',
    },
    items: [{id: 'c1', title: '作品 A', score: 7.5, voters: 15, stdDev: 2.3, bgmStdDev: 1.5}],
  }));

  await savePosterWorkspace('controversy', exportedWorkspace, fetchImpl);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].body.project.lastExported?.title, '10月新番争议度');
  assert.equal(puts[0].body.project.lastExported?.thresholds?.controversyUp, 0.8);
  assert.equal(puts[0].body.project.lastExported?.exportedAt, '2026-10-22T10:00:00.000Z');

  // A rejected export save (HTTP 400) must not leak into subsequent saves.
  failNext = true;
  const failedExportAttempt = serializePosterWorkspace(normalizePosterWorkspace({
    ...exportedWorkspace,
    title: '失败导出尝试',
    lastExported: {
      title: '失败导出尝试',
      subtitle: 'FAILED',
      thresholds: {controversyDown: -0.1, controversyUp: 1.2},
      exportedAt: '2026-10-22T11:00:00.000Z',
    },
  }));
  await assert.rejects(
    savePosterWorkspace('controversy', failedExportAttempt, fetchImpl),
    /injected disk write error/,
  );

  // Subsequent normal edit save retains the previously committed lastExported snapshot.
  const recoverySave = serializePosterWorkspace(normalizePosterWorkspace({
    ...exportedWorkspace,
    title: '恢复后的编辑标题',
  }));
  await savePosterWorkspace('controversy', recoverySave, fetchImpl);

  const reloaded = await loadPosterWorkspace('controversy', fetchImpl);
  assert.equal(reloaded.title, '恢复后的编辑标题');
  assert.equal(reloaded.lastExported?.title, '10月新番争议度');
  assert.equal(reloaded.lastExported?.exportedAt, '2026-10-22T10:00:00.000Z');
});

test('createPosterWorkspaceStore keeps archive revisions isolated from shared workspaceRevisions', async () => {
  let diskProject = {mode: 'red', title: '初始标题', items: []};
  let diskRev = 'rev-1';
  const putRevisions = [];

  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'PUT') {
      const body = JSON.parse(options.body);
      putRevisions.push({title: body.project.title, revision: body.revision});
      if (body.revision !== diskRev) {
        return Response.json({error: 'revision conflict'}, {status: 409});
      }
      diskProject = body.project;
      diskRev = `rev-${putRevisions.length + 1}`;
      return Response.json({stored: true, revision: diskRev});
    }
    return Response.json({project: diskProject, revision: diskRev});
  };

  // Shared editor loads rev-1.
  await loadPosterWorkspace('red', fetchImpl);
  assert.equal(posterWorkspaceRevision('red'), 'rev-1');

  // Another tab updates disk to rev-2.
  diskProject = {mode: 'red', title: '另一标签页新标题', items: []};
  diskRev = 'rev-2';

  // Archive store loads and saves rev-2 -> rev-3 using its own revision map.
  const archiveStore = createPosterWorkspaceStore(fetchImpl);
  const loaded = await archiveStore.load('red');
  assert.equal(loaded.title, '另一标签页新标题');
  assert.equal(archiveStore.revision('red'), 'rev-2');
  assert.equal(posterWorkspaceRevision('red'), 'rev-1', 'archive load must not mutate shared workspaceRevisions');

  await archiveStore.save('red', {...loaded, lastExported: {title: loaded.title, exportedAt: '2026-10-22T12:00:00.000Z'}});
  assert.equal(posterWorkspaceRevision('red'), 'rev-1', 'archive save must not mutate shared workspaceRevisions');

  // Stale shared editor trying to save still sends rev-1 and gets rejected with 409.
  await assert.rejects(
    savePosterWorkspace('red', {mode: 'red', title: '旧标签页覆盖尝试', items: []}, fetchImpl),
    /revision conflict/,
  );
  assert.equal(diskProject.title, '另一标签页新标题');
});

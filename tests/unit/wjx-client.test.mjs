import assert from 'node:assert/strict';
import test from 'node:test';

import {
  WjxDraftError,
  checkWjxDraftSupport,
  createWjxDraft,
  buildWjxDraftPlan,
  readWjxCredential,
  saveWjxCredential,
} from '../../web/src/questionnaire/wjx-client.js';

test('WJX credential storage is local-only and can be saved and cleared', () => {
  const data = new Map();
  const storage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };

  assert.equal(saveWjxCredential('  wjx_secret_key  ', storage),true);
  assert.equal(saveWjxCredential('key',{setItem(){throw Error('blocked');}}),false);
  assert.equal(readWjxCredential(storage), 'wjx_secret_key');

  saveWjxCredential('   ', storage);
  assert.equal(readWjxCredential(storage), '');
});

test('draft plan uses the existing question expansion and selected image', () => {
  const plan = buildWjxDraftPlan({title:'测试', entries:[{id:'a',title:'甲',selectedAssetId:'card.png',visualAssetId:'visual.png',infoCardAssetId:'card.png'}],
    questionTemplate:{expansion:'perAnime',type:'single',prompt:'{index}. {title}',options:['1','未观看'],scale:{}}});
  assert.equal(plan.questions[0].prompt,'1. 甲');
  assert.equal(plan.questions[0].assetId,'card.png');
  assert.deepEqual(plan.questions[0].options,['1','未观看']);
});

test('checkWjxDraftSupport gates v1 to WJX per-anime single and scale templates', () => {
  const baseEntries = [
    { id: '1', title: '作品 A', visualAssetId: 'a.png', selectedAssetId: 'a.png' },
    { id: '2', title: '作品 B', visualAssetId: '', infoCardAssetId: '', selectedAssetId: '' },
  ];

  const tencent = checkWjxDraftSupport({
    platform: 'tencent',
    questionTemplate: { expansion: 'perAnime', type: 'scale' },
    entries: baseEntries,
  });
  assert.equal(tencent.visible, false);
  assert.equal(tencent.supported, false);

  const aggregate = checkWjxDraftSupport({
    platform: 'wjx',
    questionTemplate: { expansion: 'allAsOptions', type: 'single' },
    entries: baseEntries,
  });
  assert.equal(aggregate.visible, true);
  assert.equal(aggregate.supported, false);
  assert.match(aggregate.reason, /每部动画一道题/);

  const multiple = checkWjxDraftSupport({
    platform: 'wjx',
    questionTemplate: { expansion: 'perAnime', type: 'multiple' },
    entries: baseEntries,
  });
  assert.equal(multiple.visible, true);
  assert.equal(multiple.supported, false);
  assert.match(multiple.reason, /单选题与量表题/);

  const scale = checkWjxDraftSupport({
    platform: 'wjx',
    questionTemplate: { expansion: 'perAnime', type: 'scale' },
    entries: baseEntries,
  });
  assert.equal(scale.visible, true);
  assert.equal(scale.supported, true);
  assert.equal(scale.totalEntries, 2);
  assert.equal(scale.withImageCount, 1);
  assert.equal(scale.missingImageCount, 1);
});

test('createWjxDraft streams events and returns verified draft metadata', async () => {
  const calls = [];
  const encoder = new TextEncoder();
  const fetchImpl = async (url, init) => {
    calls.push([url, JSON.parse(init.body)]);
    const stream = new ReadableStream({
      start(controller) {
        const lines = [
          { type: 'preflight', totalQuestions: 2, imageCount: 2, uniqueImageCount: 2 },
          { type: 'upload-start', index: 1, total: 2, ordinal: 1, entryId: 'e1', animeTitle: '作品 A' },
          { type: 'upload-ok', index: 1, total: 2, ordinal: 1, entryId: 'e1', animeTitle: '作品 A' },
          { type: 'creating', totalQuestions: 2 },
          { type: 'verifying', vid: 90001, editUrl: 'https://www.wjx.cn/newwjx/design/editquestionnaire.aspx?activity=90001' },
          {
            type: 'complete',
            result: {
              vid: 90001,
              title: '动画投票',
              status: 0,
              questionCount: 2,
              imageCount: 2,
              uniqueImageCount: 2,
              editUrl: 'https://www.wjx.cn/newwjx/design/editquestionnaire.aspx?activity=90001',
              fillUrl: null,
            },
          },
        ];
        controller.enqueue(encoder.encode(lines.map((line) => JSON.stringify(line)).join('\n') + '\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
  };

  const seen = [];
  const result = await createWjxDraft({
    projectId: 'season-202610',
    revision: 'rev-123',
    credential: '  key-abc  ',
    onEvent: (event) => seen.push(event.type),
    fetchImpl,
  });

  assert.deepEqual(calls, [
    ['/api/wjx/draft-stream', { projectId: 'season-202610', revision: 'rev-123', credential: 'key-abc' }],
  ]);
  assert.deepEqual(seen, ['preflight', 'upload-start', 'upload-ok', 'creating', 'verifying', 'complete']);
  assert.equal(result.vid, 90001);
  assert.equal(result.fillUrl, null);
});

test('createWjxDraft surfaces structured WjxDraftError with entry attribution and editUrl', async () => {
  const encoder = new TextEncoder();
  const fetchImpl = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              JSON.stringify({
                type: 'error',
                stage: 'image-upload',
                entryId: 'entry-2',
                ordinal: 2,
                animeTitle: '测试新番',
                message: '第 2 题《测试新番》配图上传被拒绝：图片格式错误（未创建草稿）。',
              }) + '\n',
            ),
          );
          controller.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'application/x-ndjson' } },
    );

  await assert.rejects(
    createWjxDraft({ projectId: 'demo', revision: 'rev-1', fetchImpl }),
    (error) => {
      assert.ok(error instanceof WjxDraftError);
      assert.equal(error.stage, 'image-upload');
      assert.equal(error.entryId, 'entry-2');
      assert.equal(error.ordinal, 2);
      assert.equal(error.animeTitle, '测试新番');
      return true;
    },
  );
});

test('truncated draft stream retains the known edit link', async () => {
  const event = {type:'verifying',vid:123,editUrl:'https://www.wjx.cn/newwjx/design/editquestionnaire.aspx?activity=123'};
  await assert.rejects(createWjxDraft({projectId:'demo',revision:'r',fetchImpl:async()=>new Response(JSON.stringify(event)+'\n{')}),
    error=>error.vid===123 && error.editUrl===event.editUrl);
});

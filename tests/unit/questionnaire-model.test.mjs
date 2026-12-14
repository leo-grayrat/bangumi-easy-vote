import assert from 'node:assert/strict';
import test from 'node:test';
import * as model from '../../web/src/questionnaire/model.js';

import {
  assignImageAsset,
  createEntry,
  createQuestionTemplate,
  ensureDefaultImageSelection,
  normalizeProjectRecord,
  titlesFromText,
  validateProject,
} from '../../web/src/questionnaire/model.js';

test('titlesFromText keeps non-empty trimmed lines in source order', () => {
  assert.deepEqual(
    titlesFromText('世界舞动\r\n\r\n  相反的你和我  \n\t\n胆大党 第2期'),
    ['世界舞动', '相反的你和我', '胆大党 第2期'],
  );
});

test('createEntry returns the stable entry shape without temporary blob URLs', () => {
  const entry = createEntry({
    title: '世界舞动',
  });

  assert.equal(typeof entry.id, 'string');
  assert.ok(entry.id.length > 0);
  assert.deepEqual(
    {
      title: entry.title,
      order: entry.order,
      sourceUrl: entry.sourceUrl,
      visualAssetId: entry.visualAssetId,
      infoCardAssetId: entry.infoCardAssetId,
      selectedAssetId: entry.selectedAssetId,
    },
    {
      title: '世界舞动',
      order: 0,
      sourceUrl: '',
      visualAssetId: '',
      infoCardAssetId: '',
      selectedAssetId: '',
    },
  );
});

test('assignImageAsset keeps both image slots and changes the selected image only when requested', () => {
  const entry = createEntry({ title: '世界舞动' });

  assignImageAsset(entry, 'visual', 'visual-1');
  assert.equal(entry.visualAssetId, 'visual-1');
  assert.equal(entry.selectedAssetId, 'visual-1');

  assignImageAsset(entry, 'infoCard', 'card-1');
  assert.equal(entry.infoCardAssetId, 'card-1');
  assert.equal(entry.selectedAssetId, 'visual-1');

  assignImageAsset(entry, 'infoCard', 'card-1', { select: true });
  assert.equal(entry.selectedAssetId, 'card-1');
});

test('uses a stored info card as the default without replacing a manual selection', () => {
  const unselected = createEntry({ title: '世界舞动', visualAssetId: 'visual-1', infoCardAssetId: 'card-1' });
  assert.equal(ensureDefaultImageSelection(unselected), true);
  assert.equal(unselected.selectedAssetId, 'card-1');

  const manualVisual = createEntry({
    title: '相反的你和我',
    visualAssetId: 'visual-2',
    infoCardAssetId: 'card-2',
    selectedAssetId: 'visual-2',
  });
  assert.equal(ensureDefaultImageSelection(manualVisual), false);
  assert.equal(manualVisual.selectedAssetId, 'visual-2');

  const staleSelection = createEntry({
    title: '旧项目',
    visualAssetId: 'visual-3',
    infoCardAssetId: 'card-3',
    selectedAssetId: 'deleted-asset',
  });
  assert.equal(ensureDefaultImageSelection(staleSelection), true);
  assert.equal(staleSelection.selectedAssetId, 'card-3');
});

test('a successful YUC match replaces a short project title with the canonical title', () => {
  assert.equal(typeof model.applyMatchedTitle, 'function');
  const entry = createEntry({ title: 'Clevatess' });

  model.applyMatchedTitle(entry, '  Clevatess 第2期 魔兽之王与虚假的勇者传承  ');

  assert.equal(entry.title, 'Clevatess 第2期 魔兽之王与虚假的勇者传承');
});

test('normalizeProjectRecord migrates a legacy vote project to a version 2 question template', () => {
  const legacyJson = JSON.stringify({
    id: 'project-summer-2026',
    version: 1,
    title: '七月新番投票',
    description: '请选择最期待的作品',
    platform: 'wjx',
    template: 'vote',
    entries: [
      { id: 'first', title: '世界舞动', visualAssetId: 'asset-world' },
      { id: 'second', title: '相反的你和我', infoCardAssetId: 'asset-opposite' },
    ],
  });

  const project = normalizeProjectRecord(JSON.parse(legacyJson));

  assert.equal(project.id, 'project-summer-2026');
  assert.equal(project.version, 2);
  assert.equal(project.template, undefined);
  assert.deepEqual(project.questionTemplate, {
    expansion: 'allAsOptions',
    prompt: '本季你最期待哪一部动画？',
    type: 'single',
    options: ['推荐', '不推荐'],
    scale: { min: 1, max: 5, minLabel: '完全不感兴趣', maxLabel: '非常期待' },
  });
  assert.deepEqual(
    project.entries.map(({ id, title, order, visualAssetId, infoCardAssetId }) => ({
      id,
      title,
      order,
      visualAssetId,
      infoCardAssetId,
    })),
    [
      { id: 'first', title: '世界舞动', order: 0, visualAssetId: 'asset-world', infoCardAssetId: '' },
      { id: 'second', title: '相反的你和我', order: 1, visualAssetId: '', infoCardAssetId: 'asset-opposite' },
    ],
  );
  assert.deepEqual(
    project.entries.map((entry) => entry.selectedAssetId),
    ['asset-world', 'asset-opposite'],
  );
});

test('validateProject reports blank and duplicate titles', () => {
  const project = {
    title: '七月新番投票',
    description: '',
    platform: 'wjx',
    questionTemplate: createQuestionTemplate(),
    entries: [
      { id: 'one', title: '世界舞动' },
      { id: 'two', title: '  ' },
      { id: 'three', title: '世界舞动' },
    ],
  };

  const result = validateProject(project);

  assert.ok(result.errors.some((issue) => issue.code === 'blank-title'));
  assert.ok(result.warnings.some((issue) => issue.code === 'duplicate-title'));
});

test('validateProject blocks a project without entries', () => {
  const result = validateProject({
    title: '七月新番投票',
    description: '',
    platform: 'wjx',
    questionTemplate: createQuestionTemplate(),
    entries: [],
  });

  assert.equal(result.errors[0].code, 'no-entries');
});

test('validateProject reports unsupported question settings and placeholder misuse', () => {
  const validProject = {
    title: '七月新番投票',
    description: '',
    platform: 'wjx',
    entries: [{ id: 'one', title: '世界舞动' }],
  };
  const projectWithUnknownType = {
    ...validProject,
    questionTemplate: createQuestionTemplate({ type: 'ranking' }),
  };
  const singleChoiceWithOneOption = {
    ...validProject,
    questionTemplate: createQuestionTemplate({ type: 'single', options: ['推荐'] }),
  };
  const scaleWithMinAboveMax = {
    ...validProject,
    questionTemplate: createQuestionTemplate({ type: 'scale', scale: { min: 5, max: 1 } }),
  };
  const perAnimePromptWithoutTitle = {
    ...validProject,
    questionTemplate: createQuestionTemplate({ expansion: 'perAnime', prompt: '请评分' }),
  };
  const projectWithUnknownPlaceholder = {
    ...validProject,
    questionTemplate: createQuestionTemplate({ prompt: '《{name}》好看吗？' }),
  };
  const allAsOptionsWithTitlePlaceholder = {
    ...validProject,
    questionTemplate: createQuestionTemplate({
      expansion: 'allAsOptions',
      type: 'single',
      prompt: '《{title}》好看吗？',
    }),
  };

  assert.equal(validateProject(projectWithUnknownType).errors[0].code, 'unsupported-question-type');
  assert.ok(validateProject(singleChoiceWithOneOption).errors.some((x) => x.code === 'too-few-options'));
  assert.ok(validateProject(scaleWithMinAboveMax).errors.some((x) => x.code === 'invalid-scale-range'));
  assert.ok(validateProject(perAnimePromptWithoutTitle).warnings.some((x) => x.code === 'prompt-without-title'));
  assert.ok(validateProject(projectWithUnknownPlaceholder).errors.some((x) => x.code === 'unknown-placeholder'));
  assert.ok(validateProject(allAsOptionsWithTitlePlaceholder).errors.some((x) => x.code === 'placeholder-not-available'));
});

test('validateProject rejects empty and unmatched placeholder braces', () => {
  const project = {
    title: '七月新番投票',
    description: '',
    platform: 'wjx',
    entries: [{ id: 'one', title: '世界舞动' }],
  };

  for (const prompt of ['《{}》好看吗？', '《{title》好看吗？', '《title}》好看吗？']) {
    const result = validateProject({
      ...project,
      questionTemplate: createQuestionTemplate({ prompt }),
    });

    assert.ok(result.errors.some((issue) => issue.code === 'invalid-placeholder-syntax'));
  }
});

test('normalizeProjectRecord strips temporary image fields while preserving stored image references', () => {
  const project = normalizeProjectRecord({
    title: '七月新番投票',
    description: '请选择你最期待的作品',
    platform: 'tencent',
    template: 'score',
    entries: [
      {
        id: 'one',
        title: '世界舞动',
        visualAssetId: 'asset-world',
        imageName: '世界舞动.jpg',
        imageUrl: 'blob:local-preview',
      },
    ],
  });

  assert.equal(project.entries[0].imageUrl, undefined);
  assert.equal(project.entries[0].imageName, undefined);
  assert.equal(project.entries[0].visualAssetId, 'asset-world');
  assert.equal(project.questionTemplate.type, 'scale');
  assert.equal(project.template, undefined);
  assert.equal(project.version, 2);
});

test('aggregate choice validates actual cleaned anime titles instead of hidden template options', () => {
  const project = {
    title: '投票', platform: 'wjx',
    questionTemplate: createQuestionTemplate({ expansion: 'allAsOptions', prompt: '选一部', type: 'single', options: [] }),
    entries: [{title: 'A'}, {title: 'B'}],
  };
  assert.equal(validateProject(project).errors.length, 0);
  project.questionTemplate.options = ['是', '否'];
  project.entries = [{title: 'A'}, {title: '\u200B'}];
  assert.ok(validateProject(project).errors.some(x => x.code === 'too-few-options'));
  project.questionTemplate = createQuestionTemplate({type: 'single', options: ['A', '\u200B']});
  assert.ok(validateProject(project).errors.some(x => x.code === 'too-few-options'));
});

test('questionnaire rejects fractional scale boundaries and invisible empty prompts', () => {
  const project = {
    title: '投票', platform: 'wjx', entries: [{title: 'A'}],
    questionTemplate: createQuestionTemplate({prompt: '\u200B\t', scale: {min: 1, max: 2.5}}),
  };
  const codes = validateProject(project).errors.map(x => x.code);
  assert.ok(codes.includes('invalid-scale-range'));
  assert.ok(codes.includes('blank-prompt'));
  project.questionTemplate = createQuestionTemplate({prompt: '评分', scale: {min: 1.5, max: 5}});
  assert.ok(validateProject(project).errors.some(x => x.code === 'invalid-scale-range'));
});

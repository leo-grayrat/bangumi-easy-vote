import { readNdjsonEvents } from '../ndjson-stream.js';
import { cleanInline } from './model.js';
import { expandQuestions } from './generators.js';

export const WJX_CREDENTIAL_KEY = 'bangumi-easy-vote:wjx-credential';
const SUPPORTED_DRAFT_TYPES = new Set(['single', 'scale']);

function storageOrNull(storage) {
  return storage ?? globalThis.localStorage ?? null;
}

export function readWjxCredential(storage) {
  try {
    return storageOrNull(storage)?.getItem(WJX_CREDENTIAL_KEY)?.trim() || '';
  } catch {
    return '';
  }
}

export function saveWjxCredential(value, storage) {
  try {
    const target = storageOrNull(storage);
    if (!target) return false;
    const normalized = String(value ?? '').trim();
    if (normalized) target.setItem(WJX_CREDENTIAL_KEY, normalized);
    else target.removeItem(WJX_CREDENTIAL_KEY);
    return true;
  } catch {
    return false;
  }
}

export function buildWjxDraftPlan(project) {
  const entries = new Map(project.entries.map(entry => [entry.id, entry]));
  return {
    title: cleanInline(project.title, '动画投票'),
    description: cleanInline(project.description),
    questions: expandQuestions(project).map(q => ({
      ordinal: q.ordinal,
      entryId: q.animeEntryId,
      animeTitle: cleanInline(entries.get(q.animeEntryId)?.title),
      prompt: q.prompt,
      type: q.type,
      options: q.options,
      scale: q.scale,
      assetId: q.selectedAssetId,
    })),
  };
}

export function checkWjxDraftSupport(project) {
  const entries = Array.isArray(project?.entries) ? project.entries : [];
  const validEntries = entries.filter((entry) => Boolean(cleanInline(entry?.title)));
  const withImageCount = validEntries.filter((entry) => Boolean(entry.selectedAssetId)).length;
  const totalEntries = validEntries.length;
  const missingImageCount = Math.max(0, totalEntries - withImageCount);

  if (project?.platform !== 'wjx') {
    return {
      visible: false,
      supported: false,
      reason: '',
      totalEntries,
      withImageCount,
      missingImageCount,
    };
  }

  const template = project?.questionTemplate;
  if (template?.expansion !== 'perAnime') {
    return {
      visible: true,
      supported: false,
      reason: '带图草稿首版仅支持“每部动画一道题”；聚合题请使用上方文本导入。',
      totalEntries,
      withImageCount,
      missingImageCount,
    };
  }

  if (!SUPPORTED_DRAFT_TYPES.has(template?.type)) {
    return {
      visible: true,
      supported: false,
      reason: '带图草稿首版仅支持单选题与量表题；当前题型请使用上方文本导入。',
      totalEntries,
      withImageCount,
      missingImageCount,
    };
  }

  return {
    visible: true,
    supported: true,
    reason: '',
    totalEntries,
    withImageCount,
    missingImageCount,
  };
}

export class WjxDraftError extends Error {
  constructor(event = {}) {
    super(String(event.message || '问卷星草稿生成失败。'));
    this.name = 'WjxDraftError';
    this.stage = String(event.stage || 'unexpected');
    this.entryId = String(event.entryId || '');
    this.ordinal = Number.isInteger(event.ordinal) ? event.ordinal : null;
    this.animeTitle = String(event.animeTitle || '');
    this.vid = Number.isInteger(event.vid) ? event.vid : null;
    this.editUrl = String(event.editUrl || '');
  }
}

export async function createWjxDraft({
  projectId,
  revision,
  plan,
  credential = '',
  onEvent = () => {},
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  const id = String(projectId ?? '').trim();
  if (!id) throw new Error('缺少本地项目标识。');
  if (typeof revision !== 'string' || !revision) {
    throw new Error('项目尚未完成本地保存，请稍后重试。');
  }

  const response = await fetchImpl('/api/wjx/draft-stream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      projectId: id,
      revision,
      plan,
      credential: String(credential ?? '').trim(),
    }),
    ...(signal ? { signal } : {}),
  });

  let completedResult = null;
  let created = {};
  try {
    await readNdjsonEvents(response, async (event) => {
      if (event?.type === 'verifying') created = {vid: event.vid, editUrl: event.editUrl};
      await onEvent(event);
      if (event?.type === 'error') throw new WjxDraftError(event);
      if (event?.type === 'complete') completedResult = event.result ?? null;
    });
    if (!completedResult) throw new Error('问卷星草稿流意外结束，请先检查问卷星后台是否已生成草稿。');
    return completedResult;
  } catch (error) {
    if (created.vid && created.editUrl) {
      error.vid ||= created.vid;
      error.editUrl ||= created.editUrl;
    }
    throw error;
  }
}

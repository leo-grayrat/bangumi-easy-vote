import { readNdjsonEvents } from '../ndjson-stream.js';
import { cleanInline } from './model.js';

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
  const target = storageOrNull(storage);
  if (!target) return;
  const normalized = String(value ?? '').trim();
  try {
    if (normalized) target.setItem(WJX_CREDENTIAL_KEY, normalized);
    else target.removeItem(WJX_CREDENTIAL_KEY);
  } catch {
    // Credential remains usable for the current session even when localStorage is blocked.
  }
}

export function entrySelectedAssetId(entry) {
  const infoCard = String(entry?.infoCardAssetId ?? '').trim();
  const visual = String(entry?.visualAssetId ?? '').trim();
  const selected = String(entry?.selectedAssetId ?? '').trim();
  if (selected && (selected === infoCard || selected === visual || (!infoCard && !visual))) {
    return selected;
  }
  return infoCard || visual;
}

export function checkWjxDraftSupport(project) {
  const entries = Array.isArray(project?.entries) ? project.entries : [];
  const validEntries = entries.filter((entry) => Boolean(cleanInline(entry?.title)));
  const withImageCount = validEntries.filter((entry) => Boolean(entrySelectedAssetId(entry))).length;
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
      credential: String(credential ?? '').trim(),
    }),
    ...(signal ? { signal } : {}),
  });

  let completedResult = null;
  await readNdjsonEvents(response, async (event) => {
    await onEvent(event);
    if (event?.type === 'error') {
      throw new WjxDraftError(event);
    }
    if (event?.type === 'complete') {
      completedResult = event.result ?? null;
    }
  });

  if (!completedResult) {
    throw new Error('问卷星草稿流意外结束，请先检查问卷星后台是否已生成草稿。');
  }
  return completedResult;
}

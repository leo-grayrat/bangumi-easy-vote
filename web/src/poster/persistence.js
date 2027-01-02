import {createRevisionedSaver} from '../save-queue.js';

async function responseJson(response) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    // Keep a status-only message for malformed responses.
  }
  if (!response.ok) {
    throw new Error(body?.error || `本地海报服务请求失败（HTTP ${response.status}）。`);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('本地海报服务响应格式无效。');
  return body;
}

const workspaceRevisions = new Map();
const visualRevisions = new Map();
const save = createRevisionedSaver();

function saveJson(url, key, value, revisions, fetchImpl, saver = save) {
  return saver(url, key, value, value.mode ?? value.visualId, revisions, fetchImpl);
}

async function fetchPosterWorkspaceRecord(mode, fetchImpl = globalThis.fetch) {
  const body = await responseJson(await fetchImpl('/api/poster/state?mode=' + encodeURIComponent(mode), {cache: 'no-store'}));
  if (body.project !== null && (!body.project || body.project.mode !== mode || !Array.isArray(body.project.items))) {
    throw new Error('海报存档响应格式无效。');
  }
  if (body.project === null ? body.revision !== null : typeof body.revision !== 'string') {
    throw new Error('海报存档版本格式无效。');
  }
  return body;
}

export function createPosterWorkspaceStore(fetchImpl = globalThis.fetch) {
  const revisions = new Map();
  const storeSave = createRevisionedSaver();
  return {
    async load(mode, overrideFetch = fetchImpl) {
      const body = await fetchPosterWorkspaceRecord(mode, overrideFetch);
      revisions.set(mode, body.revision);
      return body.project;
    },
    save(mode, project, overrideFetch = fetchImpl) {
      return saveJson('/api/poster/state?mode=' + encodeURIComponent(mode), 'project', project, revisions, overrideFetch, storeSave);
    },
    revision(mode) {
      return revisions.get(mode);
    },
  };
}

export function posterWorkspaceRevision(mode) {
  return workspaceRevisions.get(mode);
}

export function syncPosterWorkspaceRevision(mode, revision) {
  workspaceRevisions.set(mode, revision);
}

export function posterAssetUrl(asset) {
  const assetId = String(asset?.assetId ?? '').trim();
  return assetId ? `/api/poster/assets/${encodeURIComponent(assetId)}` : '';
}

export async function cachePosterImage(file, source = 'local', fetchImpl = globalThis.fetch) {
  if (!(file instanceof Blob)) throw new TypeError('file must be a Blob or File');
  const params = new URLSearchParams({filename:String(file.name ?? 'poster-image'),source});
  const body = await responseJson(await fetchImpl('/api/poster/assets?'+params,{
    method:'POST',headers:{'content-type':file.type || 'application/octet-stream'},body:file,
  }));
  return body.asset;
}

export async function loadPosterWorkspace(mode,fetchImpl=globalThis.fetch) {
  const body = await fetchPosterWorkspaceRecord(mode, fetchImpl);
  workspaceRevisions.set(mode,body.revision);
  return body.project;
}

export function savePosterWorkspace(mode,project,fetchImpl=globalThis.fetch) {
  return saveJson('/api/poster/state?mode='+encodeURIComponent(mode),'project',project,workspaceRevisions,fetchImpl);
}

export async function loadPosterVisuals(fetchImpl=globalThis.fetch) {
  const body = await responseJson(await fetchImpl('/api/poster/visuals',{cache:'no-store'}));
  if (!Array.isArray(body.visuals) || !body.revisions ||
      body.visuals.some(v=>typeof body.revisions[v.visualId] !== 'string')) {
    throw new Error('视觉方案库格式无效。');
  }
  visualRevisions.clear();
  for (const visual of body.visuals) visualRevisions.set(visual.visualId,body.revisions[visual.visualId]);
  return body.visuals;
}

export function savePosterVisual(visual,fetchImpl=globalThis.fetch) {
  return saveJson('/api/poster/visuals/'+encodeURIComponent(visual.visualId),'visual',visual,visualRevisions,fetchImpl);
}

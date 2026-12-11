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

let pending = Promise.resolve();
let savesInFlight = 0;
export function hasPosterSaves() { return savesInFlight > 0; }

function saveJson(url,body,fetchImpl) {
  const payload = JSON.stringify(body);
  savesInFlight += 1;
  const save = pending.catch(()=>{}).then(async()=>responseJson(await fetchImpl(url,{
    method:'PUT',headers:{'content-type':'application/json'},body:payload,
  })));
  pending = save;
  return save.finally(()=>{savesInFlight -= 1;});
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
  const body = await responseJson(await fetchImpl('/api/poster/state?mode='+encodeURIComponent(mode),{cache:'no-store'}));
  if (body.project !== null && (!body.project || body.project.mode !== mode || !Array.isArray(body.project.items))) {
    throw new Error('海报存档响应格式无效。');
  }
  return body.project;
}

export function savePosterWorkspace(mode,project,fetchImpl=globalThis.fetch) {
  return saveJson('/api/poster/state?mode='+encodeURIComponent(mode),{project},fetchImpl);
}

export async function loadPosterVisuals(fetchImpl=globalThis.fetch) {
  const body = await responseJson(await fetchImpl('/api/poster/visuals',{cache:'no-store'}));
  if (!Array.isArray(body.visuals)) throw new Error('视觉方案库格式无效。');
  return body.visuals;
}

export function savePosterVisuals(visuals,fetchImpl=globalThis.fetch) {
  return saveJson('/api/poster/visuals',{visuals},fetchImpl);
}

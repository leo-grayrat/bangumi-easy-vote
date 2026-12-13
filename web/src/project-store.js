import {normalizeProjectRecord} from './questionnaire/model.js';

async function json(response) {
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `问卷服务请求失败（HTTP ${response.status}）`);
  return body;
}

const projectUrl = id => `/api/questionnaire/projects/${encodeURIComponent(id)}`;
export const questionnaireAssetUrl = (projectId, assetId) =>
  `${projectUrl(projectId)}/assets/${encodeURIComponent(assetId)}`;

export class ProjectStore {
  #pending = Promise.resolve();
  #revisions = new Map();
  constructor(fetchImpl = globalThis.fetch) { this.fetch = (...args) => fetchImpl(...args); }

  async loadProject(id) {
    const {project,revision} = await json(await this.fetch(projectUrl(id), {cache:'no-store'}));
    this.#revisions.set(id,revision);
    return project === null ? null : normalizeProjectRecord(project);
  }

  saveProject(project) {
    const snapshot = normalizeProjectRecord(project);
    const id = project.id;
    const save = this.#pending.catch(()=>{}).then(async()=>{
      const body = JSON.stringify({project:snapshot,revision:this.#revisions.get(id) ?? null});
      const result = await json(await this.fetch(projectUrl(id),{
        method:'PUT',headers:{'content-type':'application/json'},body,
      }));
      this.#revisions.set(id,result.revision);
    });
    this.#pending = save;
    return save;
  }

  async saveAsset(projectId, file) {
    const {asset} = await json(await this.fetch(`${projectUrl(projectId)}/assets`,{
      method:'POST',headers:{'content-type':file.type},body:file,
    }));
    return asset;
  }
}

export const projectStore = new ProjectStore();

import {normalizeProjectRecord} from './questionnaire/model.js';
import {createRevisionedSaver} from './save-queue.js';

async function json(response) {
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `问卷服务请求失败（HTTP ${response.status}）`);
  return body;
}

const projectUrl = id => `/api/questionnaire/projects/${encodeURIComponent(id)}`;
export const questionnaireAssetUrl = (projectId, assetId) =>
  `${projectUrl(projectId)}/assets/${encodeURIComponent(assetId)}`;

export class ProjectStore {
  #save = createRevisionedSaver();
  #revisions = new Map();
  constructor(fetchImpl = globalThis.fetch) { this.fetch = (...args) => fetchImpl(...args); }

  projectRevision(id) {
    return this.#revisions.get(id) ?? null;
  }

  async loadProject(id) {
    const {project,revision} = await json(await this.fetch(projectUrl(id), {cache:'no-store'}));
    this.#revisions.set(id,revision);
    return project === null ? null : normalizeProjectRecord(project);
  }

  saveProject(project) {
    const snapshot = normalizeProjectRecord(project);
    const id = project.id;
    return this.#save(projectUrl(id),'project',snapshot,id,this.#revisions,this.fetch);
  }

  async saveAsset(projectId, file) {
    const {asset} = await json(await this.fetch(`${projectUrl(projectId)}/assets`,{
      method:'POST',headers:{'content-type':file.type},body:file,
    }));
    return asset;
  }
}

export const projectStore = new ProjectStore();

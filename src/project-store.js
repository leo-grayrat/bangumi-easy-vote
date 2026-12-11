import { openDB } from './vendor/idb/index.js';
import { normalizeProjectRecord } from './model.js';

const DATABASE_NAME = 'bangumi-easy-vote';
const DATABASE_VERSION = 1;
const PROJECTS_STORE = 'projects';
const ASSETS_STORE = 'assets';
const ASSET_KINDS = new Set(['visual', 'infoCard']);

let fallbackAssetId = 0;

function requireNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${fieldName} must be a non-empty string.`);
  }

  return value;
}

function createAssetId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  fallbackAssetId += 1;
  return `asset-${Date.now().toString(36)}-${fallbackAssetId.toString(36)}`;
}

function normalizeAssetDraft(asset) {
  if (!asset || typeof asset !== 'object') {
    throw new TypeError('asset must be an object.');
  }

  if (typeof globalThis.Blob !== 'function') {
    throw new Error('Blob is unavailable in this browser.');
  }
  if (!(asset.blob instanceof globalThis.Blob)) {
    throw new TypeError('asset.blob must be a Blob.');
  }
  if (!ASSET_KINDS.has(asset.kind)) {
    throw new TypeError('asset.kind must be either "visual" or "infoCard".');
  }

  return {
    id: asset.id === undefined ? createAssetId() : requireNonEmptyString(asset.id, 'asset.id'),
    animeEntryId: requireNonEmptyString(asset.animeEntryId, 'asset.animeEntryId'),
    kind: asset.kind,
    filename: requireNonEmptyString(asset.filename, 'asset.filename'),
    mimeType: requireNonEmptyString(asset.mimeType, 'asset.mimeType'),
    createdAt:
      asset.createdAt === undefined
        ? new Date().toISOString()
        : requireNonEmptyString(asset.createdAt, 'asset.createdAt'),
    blob: asset.blob,
  };
}

export class ProjectStore {
  #db;

  constructor(db) {
    this.#db = db;
  }

  async saveProject(project) {
    if (!project || typeof project !== 'object') {
      throw new TypeError('project must be an object.');
    }

    const record = normalizeProjectRecord(project);
    requireNonEmptyString(record.id, 'project.id');
    await this.#db.put(PROJECTS_STORE, record);
  }

  async loadProject(id) {
    const projectId = requireNonEmptyString(id, 'project id');
    const record = await this.#db.get(PROJECTS_STORE, projectId);

    return record === undefined ? null : normalizeProjectRecord(record);
  }

  async listProjects() {
    const records = await this.#db.getAll(PROJECTS_STORE);

    return records.map((record) => normalizeProjectRecord(record));
  }

  async saveAsset(asset) {
    const record = normalizeAssetDraft(asset);
    await this.#db.put(ASSETS_STORE, record);
    return record.id;
  }

  async loadAsset(id) {
    const assetId = requireNonEmptyString(id, 'asset id');
    const record = await this.#db.get(ASSETS_STORE, assetId);

    return record === undefined ? null : record;
  }

  async deleteAsset(id) {
    const assetId = requireNonEmptyString(id, 'asset id');
    await this.#db.delete(ASSETS_STORE, assetId);
  }
}

export async function openProjectStore() {
  if (!globalThis.indexedDB) {
    throw new Error('IndexedDB is unavailable in this browser.');
  }
  const db = await openDB(DATABASE_NAME, DATABASE_VERSION, {
    upgrade(db) {
      db.createObjectStore(PROJECTS_STORE, { keyPath: 'id' });
      db.createObjectStore(ASSETS_STORE, { keyPath: 'id' });
    },
    blocking() {
      db.close();
    },
  });
  return new ProjectStore(db);
}

function normalizeChannelMessage(type, projectId) {
  const descriptor = typeof type === 'string' ? { type } : type;
  if (!descriptor || typeof descriptor !== 'object') {
    throw new TypeError('channel message type must be a string or message descriptor.');
  }

  if (descriptor.type === 'project-saved') {
    return { type: 'project-saved', projectId };
  }
  if (descriptor.type === 'asset-saved') {
    return {
      type: 'asset-saved',
      projectId,
      assetId: requireNonEmptyString(descriptor.assetId, 'assetId'),
    };
  }

  throw new TypeError('channel message type must be "project-saved" or "asset-saved".');
}

function isProjectMessage(message, projectId) {
  if (!message || typeof message !== 'object' || message.projectId !== projectId) {
    return false;
  }

  if (message.type === 'project-saved') {
    return Object.keys(message).length === 2;
  }

  return (
    message.type === 'asset-saved' &&
    typeof message.assetId === 'string' &&
    message.assetId.trim() !== '' &&
    Object.keys(message).length === 3
  );
}

export function createProjectChannel(projectId) {
  const normalizedProjectId = requireNonEmptyString(projectId, 'projectId');
  if (typeof globalThis.BroadcastChannel !== 'function') {
    throw new Error('BroadcastChannel is unavailable in this browser.');
  }

  const channel = new globalThis.BroadcastChannel(`bangumi-easy-vote:${normalizedProjectId}`);
  const listeners = new Set();
  let closed = false;

  channel.addEventListener('message', (event) => {
    if (!isProjectMessage(event.data, normalizedProjectId)) {
      return;
    }

    for (const listener of listeners) {
      listener(event.data);
    }
  });

  return {
    post(type) {
      if (closed) {
        throw new Error('The project channel is closed.');
      }
      channel.postMessage(normalizeChannelMessage(type, normalizedProjectId));
    },
    close() {
      if (!closed) {
        closed = true;
        listeners.clear();
        channel.close();
      }
    },
    subscribe(listener) {
      if (closed) {
        throw new Error('The project channel is closed.');
      }
      if (typeof listener !== 'function') {
        throw new TypeError('listener must be a function.');
      }

      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

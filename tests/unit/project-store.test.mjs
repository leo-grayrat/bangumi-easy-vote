import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openProjectStore } from '../../web/src/project-store.js';

test('idb opens an existing version-1 database and preserves projects and image blobs', async () => {
  const db = await new Promise((resolve,reject) => {
    const req = indexedDB.open('bangumi-easy-vote',1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('projects',{keyPath:'id'});
      req.result.createObjectStore('assets',{keyPath:'id'});
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const project = {id:'legacy-project',title:'旧问卷',entries:[]};
  const asset = {id:'old-asset',animeEntryId:'entry',kind:'visual',filename:'old.png',mimeType:'image/png',createdAt:'2026-01-01T00:00:00Z',blob:new Blob(['image'],{type:'image/png'})};
  const tx = db.transaction(['projects','assets'],'readwrite');
  tx.objectStore('projects').put(project);
  tx.objectStore('assets').put(asset);
  await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});
  db.close();

  const store = await openProjectStore();
  assert.equal((await store.loadProject('legacy-project')).id,'legacy-project');
  assert.equal(await (await store.loadAsset('old-asset')).blob.text(),'image');
  const id = await store.saveAsset({...asset,id:'new-asset'});
  assert.equal(id,'new-asset');
  assert.equal(await (await store.loadAsset(id)).blob.text(),'image');
  await store.deleteAsset(id);
  assert.equal(await store.loadAsset(id),null);
  await store.saveProject({...project,id:'new-project'});
  assert.equal((await store.loadProject('new-project')).id,'new-project');
  assert.equal((await store.loadProject('legacy-project')).title,'旧问卷');
  assert.equal(await store.loadProject('missing'),null);
});

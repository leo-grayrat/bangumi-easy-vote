import test from 'node:test';
import assert from 'node:assert/strict';
import {ProjectStore,questionnaireAssetUrl} from '../../web/src/project-store.js';

test('questionnaire client stores JSON and sends image bytes only on upload',async()=>{
  const calls=[];
  const fetchImpl=async(url,options)=>{
    calls.push({url,...options});
    if(options.method==='PUT') return Response.json({saved:true,revision:'r2'});
    if(options.method==='POST') return Response.json({asset:{id:'abc.png'}});
    return Response.json({project:{id:'survey',title:'问卷',entries:[]},revision:'r1'});
  };
  const store=new ProjectStore(fetchImpl);
  assert.equal((await store.loadProject('survey')).title,'问卷');
  const file=new Blob(['image'],{type:'image/png'});
  assert.equal((await store.saveAsset('survey',file)).id,'abc.png');
  assert.equal(calls[1].body,file);
  await store.saveProject({id:'survey',title:'new',entries:[]});
  assert.equal(JSON.parse(calls[2].body).project.title,'new');
  assert.equal(JSON.parse(calls[2].body).revision,'r1');
  assert.equal(questionnaireAssetUrl('survey','abc.png'),'/api/questionnaire/projects/survey/assets/abc.png');
});

test('questionnaire save requests are sequential and failures remain visible',async()=>{
  const titles=[];
  let release,started;
  const gate=new Promise(resolve=>{release=resolve;});
  const firstStarted=new Promise(resolve=>{started=resolve;});
  const store=new ProjectStore(async(url,options)=>{
    const title=JSON.parse(options.body).project.title;
    titles.push(title);
    if(title==='fail'){started();await gate;}
    return title==='fail'?Response.json({error:'disk error'},{status:500}):Response.json({saved:true});
  });
  const failed=store.saveProject({id:'survey',title:'fail'});
  const saved=store.saveProject({id:'survey',title:'next'});
  const rejected=assert.rejects(failed,/disk error/);
  await firstStarted;
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(titles,['fail']);
  release();
  await rejected;
  await saved;
  assert.deepEqual(titles,['fail','next']);
});

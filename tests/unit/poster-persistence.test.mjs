import test from 'node:test';
import assert from 'node:assert/strict';
import {cachePosterImage,loadPosterVisuals,loadPosterWorkspace,posterAssetUrl,savePosterVisuals,savePosterWorkspace} from '../../web/src/poster/persistence.js';

test('poster image upload retains the original binary without questionnaire scope',async()=>{
  const file=new File(['image'],'foo.png',{type:'image/png'});
  const asset=await cachePosterImage(file,'local',async(url,options)=>{
    assert.equal(url,'/api/poster/assets?filename=foo.png&source=local');
    assert.equal(options.body,file);
    return Response.json({asset:{assetId:'id.png',fileName:'foo.png'}});
  });
  assert.equal(posterAssetUrl(asset),'/api/poster/assets/id.png');
});

test('independent ranking state and shared visuals use ordinary queued saves',async()=>{
  const calls=[];
  const fetchImpl=async(url,options={})=>{
    calls.push([url,options]);
    if(options.method==='PUT') return Response.json({stored:true});
    return Response.json(url.includes('/visuals')?{visuals:[]}:{project:{mode:'red',items:[]}});
  };
  const visuals=[{visualId:'v'}];
  await Promise.all([savePosterVisuals(visuals,fetchImpl),savePosterWorkspace('red',{mode:'red',items:[]},fetchImpl)]);
  assert.deepEqual(calls.map(([u])=>u),['/api/poster/visuals','/api/poster/state?mode=red']);
  assert.equal(calls[0][1].keepalive,undefined);
  assert.equal(calls[1][1].keepalive,undefined);
  assert.deepEqual(JSON.parse(calls[0][1].body),{visuals});
  assert.deepEqual(await loadPosterWorkspace('red',fetchImpl),{mode:'red',items:[]});
  assert.deepEqual(await loadPosterVisuals(fetchImpl),[]);
});

test('malformed visual responses are not treated as an empty library',async()=>{
  await assert.rejects(loadPosterVisuals(async()=>Response.json({visuals:null})),/格式无效/);
});

test('missing or malformed state responses never become a new sample',async()=>{
  assert.equal(await loadPosterWorkspace('red',async()=>Response.json({project:null})),null);
  for(const response of [Response.json({}),Response.json({project:{mode:'black',items:[]}}),new Response('not JSON')]){
    await assert.rejects(loadPosterWorkspace('red',async()=>response),/格式无效/);
  }
});

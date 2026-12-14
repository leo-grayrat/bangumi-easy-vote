import test from 'node:test';
import assert from 'node:assert/strict';
import {cachePosterImage,loadPosterVisuals,loadPosterWorkspace,posterAssetUrl,savePosterVisual,savePosterWorkspace} from '../../web/src/poster/persistence.js';

test('poster image upload retains the original binary without questionnaire scope',async()=>{
  const file=new File(['image'],'foo.png',{type:'image/png'});
  const asset=await cachePosterImage(file,'local',async(url,options)=>{
    assert.equal(url,'/api/poster/assets?filename=foo.png&source=local');
    assert.equal(options.body,file);
    return Response.json({asset:{assetId:'id.png',fileName:'foo.png'}});
  });
  assert.equal(posterAssetUrl(asset),'/api/poster/assets/id.png');
});

test('visual saves send only the changed plan and subsequent ranking saves wait for completion',async()=>{
  const calls=[];
  let release,started;
  const gate=new Promise(resolve=>{release=resolve;});
  const firstStarted=new Promise(resolve=>{started=resolve;});
  const fetchImpl=async(url,options={})=>{
    if(options.method==='PUT'){
      calls.push([url,options]);
      if(calls.length===1){started();await gate;}
      return Response.json({stored:true,revision:'saved-'+calls.length});
    }
    return Response.json(url.includes('/visuals')?{visuals:[{visualId:'v'}],revisions:{v:'previous-v'}}:{project:{mode:'red',items:[]},revision:'previous-red'});
  };
  await loadPosterVisuals(fetchImpl);
  await loadPosterWorkspace('red',fetchImpl);
  const visual={visualId:'v',crop:{zoom:2}};
  const first=savePosterVisual(visual,fetchImpl);
  const second=savePosterWorkspace('red',{mode:'red',items:[]},fetchImpl);
  await firstStarted;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,1);
  release();
  await Promise.all([first,second]);
  assert.deepEqual(calls.map(([u])=>u),['/api/poster/visuals/v','/api/poster/state?mode=red']);
  assert.equal(calls[0][1].keepalive,undefined);
  assert.deepEqual(JSON.parse(calls[0][1].body),{visual,revision:'previous-v'});
  assert.equal(JSON.parse(calls[1][1].body).revision,'previous-red');
  await savePosterVisual({...visual,crop:{zoom:3}},fetchImpl);
  assert.equal(JSON.parse(calls[2][1].body).revision,'saved-1');
});

test('malformed visual responses are not treated as an empty library',async()=>{
  for(const body of [{visuals:null},{visuals:[{visualId:'v'}],revisions:{}}]){
    await assert.rejects(loadPosterVisuals(async()=>Response.json(body)),/格式无效/);
  }
});

test('missing or malformed state responses never become a new sample',async()=>{
  assert.equal(await loadPosterWorkspace('red',async()=>Response.json({project:null,revision:null})),null);
  for(const response of [Response.json({}),Response.json({project:{mode:'black',items:[]}}),new Response('not JSON'),Response.json({project:null})]){
    await assert.rejects(loadPosterWorkspace('red',async()=>response),/格式无效/);
  }
});

test('poster replays a lost response before a newer snapshot, not unrelated saves',async()=>{
  const calls=[];
  const fetchImpl=async(url,options)=>{
    if(options.method!=='PUT') return Response.json({project:{mode:'black',items:[]},revision:'r0'});
    const body=JSON.parse(options.body);
    calls.push({url,body});
    if(calls.length===1) throw new TypeError('response lost');
    return Response.json({revision:body.project?.title==='A'?'r1':'r2'});
  };
  await loadPosterWorkspace('black',fetchImpl);
  await assert.rejects(savePosterWorkspace('black',{mode:'black',title:'A',items:[]},fetchImpl),/response lost/);
  await savePosterVisual({visualId:'independent-visual'},fetchImpl);
  await savePosterWorkspace('black',{mode:'black',title:'B',items:[]},fetchImpl);
  assert.deepEqual(calls.filter(c=>c.body.project).map(c=>[c.body.project.title,c.body.revision]),
    [['A','r0'],['A','r0'],['B','r1']]);
});

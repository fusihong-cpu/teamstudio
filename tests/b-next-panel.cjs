'use strict';
// Optional bridge for the controller's isolated C2 round trip. Input is
// an exported synthetic team + the captured arguments, never an endpoint.
const p=require('node:path'),assert=require('node:assert/strict'),fs=require('node:fs');
const X=require('./b-next-base.cjs');
function validate(saved,wire){
 const envelope=wire?.method==='tools/call'?wire.params:wire;
 const wrapped=envelope&&Object.hasOwn(envelope,'name');
 if(wrapped)assert.equal(envelope.name,'run_relay_teams','only offline run_relay_teams captures are allowed');
 const args=wrapped?envelope.arguments??envelope.args:envelope;
 assert(args&&X.equal(Object.keys(args).sort(),['request','revision','routes','task','teams']),'expected captured relay arguments');
 assert(Array.isArray(args.teams)&&args.teams.length===1&&typeof args.teams[0]==='string','one saved team required');
 assert(Number.isSafeInteger(saved?.revision)&&saved.revision>=1&&saved.revision<=1000&&args.revision===saved.revision,'revision mismatch or out of fixture range');
 assert(typeof args.request==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(args.request),'invalid request ID');
 assert(typeof args.task==='string'&&args.task.trim()===args.task&&args.task.length>0&&args.task.length<=8000,'expected a captured task');
 const candidates=Object.hasOwn(saved,'team')?[saved.team]:saved.data?.teams??saved.teams;
 assert(Array.isArray(candidates),'pass {revision,team} or {revision,data:{teams:[...]}}');
 const selected=candidates.filter(t=>t?.id===args.teams[0]||t?.name===args.teams[0]);
 assert(selected.length===1&&selected[0]?.id===args.teams[0],'saved team ID is missing or ambiguous');
 const team=selected[0];
 assert(Array.isArray(team.stages)&&team.stages.length===4&&team.stages.every(s=>Array.isArray(s.roles)&&s.roles.length===1),
   'one seat per stage required');
 const roles=team.stages.map(s=>s.roles[0]),[,web,muse,gate]=roles;
 assert(X.equal(roles.map(r=>r.node),['codebuddy','gemini_web2','muse_web1','doubao']),'wrong node or account');
 assert(web.model==='gemini-ego'&&web.dispatchNode==='codebuddy'&&muse.model==='muse-drive'&&
   roles.slice(0,-1).every(r=>!r.gate)&&gate.gate===true,'wrong dispatch, transport or gate');
 const model=web.dispatchModel||'';
 assert(typeof model==='string'&&(!model||/^[a-z0-9][a-z0-9_.:-]{0,115}$/i.test(model)),'invalid model');
 assert(X.equal(args.routes,['gemini_web2/codebuddy/'+model,'muse_web1/muse-drive']),'captured routes mismatch');
 assert(muse.artifactSpec?.required===true,'no required artifact');
 return {team,args};
}
function capture(opts){
 if(!opts.team&&!opts.request)return null;
 const file=name=>{
   assert(name&&!/^(?:[\\/]{2}|[a-z]+:\/\/)/i.test(name)&&p.extname(name).toLowerCase()==='.json',
     'use --team and --request with regular local JSON fixtures');
   const bytes=X.plain(p.resolve(name),1024*1024);
   return {value:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),hash:X.sha(bytes)};
 };
 const source=file(opts.team),request=file(opts.request);
 const {team,args}=validate(source.value,request.value);
 const proof={revision:args.revision,routes:args.routes,teamHash:X.hash(team),argsHash:X.hash(args)};
 return {team,args,proof,savedFileSha256:source.hash,requestFileSha256:request.hash};
}
async function probes(){
 const opts=X.flags(process.argv.slice(2),['record']);
 const input=X.inputs(),f=X.fixture({}),root=X.allocate(),rows=[];
 let external=0;
 const deny=()=>{external++;throw Error('offline only')};
 let saved,wire;
 try{
   X.isolate(root,deny);
   require(X.server('runners')).runNode=deny;
   const api=X.client(),t=X.team(f.spec);
   t.id='round_trip_fixture';
   t.stages[1].roles[0].dispatchModel='fixture-v1';
   t.stages[2].roles[0].name='离线保存后重开';
   const args=await api.save(t,3);
   args.task='按已保存团队的时间表规格完成两镜头创作，交付一份成果。';
   args.routes[0]+='fixture-v1';
   const loaded=api.ok(await api.call('load_studio',{}));
   saved={revision:loaded.revision,team:loaded.data.teams[0]};
   wire={name:'run_relay_teams',arguments:args};
   const match=(a,b)=>X.equal(validate(a,b),{team:t,args});
   rows.push({name:'saved team + captured arguments',pass:match(saved,wire)});
   rows.push({name:'load_studio + raw',pass:match(loaded,args)});
   rows.push({name:'tools/call',pass:match(loaded,{method:'tools/call',params:wire})});
   for(const [name,change] of [
     ['stale revision',(_t,a)=>a.revision--],
     ['wrong routes',(_t,a)=>a.routes[0]='gemini_web1/codebuddy/fixture-v1'],
     ['wrong team',(_t,a)=>a.teams[0]='other'],
     ['wrong dispatch',t=>t.stages[1].roles[0].dispatchNode='doubao'],
     ['wrong account',t=>t.stages[1].roles[0].node='gemini_web3'],
     ['different node',t=>t.stages[1].roles[0].node='antigravity'],
     ['extra seat',t=>t.stages[2].roles.push(t.stages[2].roles[0])],
     ['no artifact',t=>delete t.stages[2].roles[0].artifactSpec],
     ['no independent gate',t=>delete t.stages[3].roles[0].gate],
     ['different endpoint',(_t,_a,w)=>w.name='run_teams'],
   ]){
     const s=structuredClone(saved),w=structuredClone(wire);
     change(s.team,w.arguments,w);
     let refused=false;
     try{validate(s,w)}catch(e){assert.equal(e.code,'ERR_ASSERTION');refused=true}
     rows.push({name,pass:refused});
   }
   assert(!fs.existsSync(p.join(root,'TeamStudioLocal','jobs')));
   assert.deepEqual(X.inputs(),input);
 }finally{X.cleanup(root)}
 const failures=rows.filter(x=>!x.pass).map(x=>x.name);
 assert.equal(external,0);
 if(opts.record){
   X.report(opts.record+'-team',saved);X.report(opts.record+'-request',wire);
 }
 const report={scope:'B synthetic save/load, no UI or live calls',...input,rows,total:rows.length,passed:rows.length-failures.length,
    failures,external,removed:!fs.existsSync(root),exit:+!!failures.length};
 X.report(opts.record,report);console.log('panel fixture',report.passed+'/'+report.total,'external',external);
 process.exitCode=report.exit;
}
module.exports={capture};
if(require.main===module)probes().catch(e=>{console.error(e.stack);process.exitCode=2});

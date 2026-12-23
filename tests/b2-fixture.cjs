'use strict';
// Fixed C2 inputs are read-only. This module never starts application code.
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const X=require('./b-next-base.cjs');
const lane=p.dirname(X.src),inputs=p.join(lane,'inputs');
const sides=['A','B'];
const guid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const read=name=>JSON.parse(X.plain(p.join(inputs,name+'.json')));
const hashFile=f=>X.sha(X.plain(f,32*1024*1024));
const plans={
 full:['batch','split','reverse','same-request','cold','cold-batch',
   'cancel-folder','exit-folder','remote-clash','foreign-folder','slow-setup','same-up','same-web','same-muse',
   'cancel-new-slot','cancel-draft','cancel-content','cancel-upload','cancel-wakeup',
   'cross-bytes','swap-bytes','cross-reference','pending-late','cancel-up','cancel-window','cancel-gate','cancel-receipt','late-live','late-recover','exit-queue','exit-accepted',
   'gate-exit','lost-upload','quota','gate-timeout','gate-late','gate-reject','gate-conflict','dispatch-timeout',
   'wrong-drive','wrong-login','cross-receipt','cross-file','swap-receipts','swap-files','duplicate-receipt','missing',
   'startup','stale','dup-web','dup-muse','no-subscription','bad-route','bad-gate'],
 race:['split','same-request','cold','same-up','same-muse','same-web','cancel-up','cancel-window','cancel-gate',
   'exit-queue','exit-accepted','late-recover','late-live','gate-exit','gate-timeout','lost-upload',
   'cancel-folder','exit-folder','slow-setup','cancel-upload','cancel-wakeup','pending-late','cross-bytes']
};
const preflight=['stale','dup-web','dup-muse','no-subscription','bad-route','bad-gate'];
const combined=['batch','reverse','same-request','cold-batch','startup',...preflight];
const boundary=['cancel-new-slot','cancel-draft','cancel-content','cancel-upload'];
const recoverable=['pending-late','exit-queue','exit-accepted','late-recover'];
const uncertain=['lost-upload','exit-folder'];
const crash={'pending-late':43,'exit-folder':44,'exit-queue':42,'exit-accepted':43,'gate-exit':46};
const commonUp=mode=>['same-up','cancel-up'].includes(mode);
const commonWeb=mode=>['same-web','dup-web'].includes(mode);
const commonMuse=mode=>['same-muse','dup-muse'].includes(mode);
const cold=mode=>['cold','cold-batch','cancel-folder','cancel-wakeup','exit-folder'].includes(mode);
const rootLock='drive-folder-'+X.hash(['root','TeamStudio-Cloud-Inbox']);
const account=key=>key.startsWith('codex_')?'codex':key;
const email=slot=>'b2-offline-'+slot+'@fixture.invalid';
function binding(slot){
 const salt=String(slot).repeat(48);
 return {slot,profile:'Profile '+(10-slot),salt,digest:X.sha(salt+email(slot))};
}
function original(){
 const start=p.join(lane,'START.sha256'),list=p.join(inputs,'INPUTS.sha256');
 assert.equal(hashFile(start),'e1e41b0e95b748fd709c91ac7f55bdb0ed3e25354b49ba74ce0f8f87668b724e');
 assert.equal(hashFile(list),'52eb9b78610b5974fcdbbaa593d8d5620233ea6f015d656b5b3b3dd84b4bb5bc');
 const pins={};
 for(const line of X.plain(list).toString('utf8').trim().split(/\r?\n/)){
   const [h,k]=line.split('  ');
   assert(/^[a-z0-9-]+\.json$/.test(k)&&!pins[k]);assert.equal(hashFile(p.join(inputs,k)),h);pins[k]=h;
 }
 assert.equal(Object.keys(pins).length,6);
 const saved=read('team-with-revision'),capture=read('relay-request'),log=read('c2-rpc-log');
 assert.deepEqual(saved.team,read('saved-team'));
 const submissions=log.filter(e=>e.op==='run_relay_teams');
 assert.equal(submissions.length,1);assert(submissions[0].intercepted);
 assert.deepEqual(submissions[0].request,capture);
 const preceding=log.slice(0,log.indexOf(submissions[0]));
 const latest=op=>preceding.findLast(e=>e.op===op&&!e.simulatedError).responseSummary;
 const restored=latest('load_studio'),listed=latest('list_teams');
 assert(restored.teamNames.includes(saved.team.name)&&listed.teamNames.includes(saved.team.name));
 assert.equal(restored.revision,saved.revision);assert.equal(listed.revision,saved.revision);
 assert.equal(capture.revision,saved.revision);assert.deepEqual(capture.teams,[saved.team.id]);
 assert.deepEqual(capture.routes,['gemini_web2/codebuddy/','muse_web1/muse-drive']);
 const fixture=X.fixture({});
 assert.deepEqual(read('saved-spec'),fixture.spec);
 assert.deepEqual(saved.team.stages[2].roles[0].artifactSpec,fixture.spec);
 return {saved,capture,tsv:fixture.bytes.toString('utf8'),proof:{start:hashFile(start),pins,
   loaded:restored.revision,listed:listed.revision,intercepted:submissions.length,team:X.hash(saved.team),request:X.hash(capture),shared:fixture.info}};
}
function stamps(){
 const drivers=Object.fromEntries(fs.readdirSync(__dirname).filter(n=>/^b2-[a-z-]+\.cjs$/.test(n)).sort().map(n=>[n,hashFile(p.join(__dirname,n))]));
 return {...X.inputs(),driversB2:drivers,source:original().proof};
}
function fixture(mode,f){
 const a=f.saved.team,up=commonUp(mode)?'codebuddy':'codex_main';
 const web=commonWeb(mode)?2:1,slot=commonMuse(mode)?1:2;
 const suffix=web===1?'A':'X',who=up==='codebuddy'?'WorkBuddy':'Codex 主号';
 const spec={...structuredClone(a.stages[2].roles[0].artifactSpec),cutPointsMs:[6000]};
 const id=k=>'b2000000-0000-4000-8000-'+String(k).padStart(12,'0');
 const role=(node,name,task,extra={})=>({name,node,task,model:'',access:'只读',...extra});
 const roles=[
   role(up,who+' 拆解乙队任务','分解海港和灯塔两镜头的独立创作要求。'),
   role('gemini_web'+web,'乙队 Gemini 网页 '+suffix,'代派至网页 '+suffix+' 完成海港与灯塔的两个镜头。',
     {model:'gemini-ego',dispatchNode:up,dispatchModel:''}),
   role('muse_web'+slot,'乙队 Muse '+slot,'通过 Drive 交付 2 行 4 列 timeline.tsv，总长 10000 ms，切点 6000 ms。',
     {model:'muse-drive',artifactSpec:spec}),
   role(mode==='bad-gate'?up:'doubao','乙队独立复核','独立核对已确认规格、时间轴和附件摘要。',{gate:true})
 ];
 const b={id:id(1),name:'海港分镜协作乙队',goal:'按乙队规格独立完成海港、灯塔两个镜头。',
   stages:roles.map((r,i)=>({id:id(2+i),name:'乙队第 '+(i+1)+' 阶段',roles:[{id:id(6+i),...r}]}))};
 const all=[a,b].flatMap(t=>[t.id,...t.stages.flatMap(s=>[s.id,s.roles[0].id])]);
 assert.equal(new Set(all).size,18);assert(all.every(k=>guid.test(k)));
 const raw={A:f.tsv,B:'S01\t0\t6000\t海港\nS02\t6000\t10000\t灯塔\n'};
 const def={};
 for(const side of sides){
   const team=side==='A'?a:b,[work,site,muse]=team.stages.map(s=>s.roles[0]);
   const bytes=Buffer.from(raw[side]);
   def[side]={team,up:work.node,web:site.node,slot:+muse.node.at(-1),muse:muse.node,
     routes:[site.node+'/'+site.dispatchNode+'/'+site.dispatchModel,muse.node+'/'+muse.model],
     spec:muse.artifactSpec,tsv:raw[side],sha:X.sha(bytes),bytes:bytes.length,
     prepared:side==='A'?'甲队拆解完成，雨巷切至车站。':'乙队拆解完成，海港切至灯塔。',
     direction:side==='A'?'为甲队创作雨巷和车站两镜头。':'为乙队创作海港和灯塔两镜头。',
     created:side==='A'?'甲队网页稿，S01 雨巷，S02 车站。':'乙队网页稿，S01 海港，S02 灯塔。'};
 }
 assert.notEqual(def.A.sha,def.B.sha);assert.equal(def.A.bytes,def.B.bytes);
 return {mode,def,task:'合成双团队工作单。依各自保存的规格交付 timeline.tsv 并独立验收。'};
}
async function prepare(api,dir,config,f){
 const {def,mode,task}=config;
 const teams=sides.map(k=>def[k].team);
 const make=items=>({version:1,active:items[0].id,teams:items,nodes:[...new Set(items.flatMap(t=>t.stages.map(s=>s.roles[0].node)))].map(id=>({id,name:id,note:'',models:[]}))});
 const {call,ok}=api;
 const before=ok(await call('load_studio',{}));assert.equal(before.revision,0);
 for(let revision=0;revision<f.saved.revision;revision++){
   const saved=ok(await call('save_studio',{revision,data:make([def.A.team])}));
   assert.equal(saved.revision,revision+1);
 }
 const prev=ok(await call('load_studio',{}));
 assert.equal(prev.revision,f.saved.revision);assert.deepEqual(prev.data.teams,[f.saved.team]);
 const next=ok(await call('save_studio',{revision:prev.revision,data:make(teams)}));
 const fresh=ok(await call('load_studio',{})),list=ok(await call('list_teams',{}));
 assert.equal(fresh.revision,prev.revision+1);assert.equal(fresh.revision,next.revision);assert.equal(list.revision,fresh.revision);
 assert.deepEqual(fresh.data.teams,teams);assert.equal(list.teams.length,2);
 for(const [i,t] of list.teams.entries()){
   assert.equal(teams[i].id,t.id);
   assert.deepEqual(t.stages.map(s=>s.roles[0].node),teams[i].stages.map(s=>s.roles[0].node));
   assert.deepEqual(t.stages[2].roles[0].artifactSpec,teams[i].stages[2].roles[0].artifactSpec);
   assert.equal(t.stages[1].roles[0].dispatchNode,teams[i].stages[1].roles[0].dispatchNode);
   assert.equal(t.stages[3].roles[0].gate,true);
 }
 const build=keys=>({teams:keys.map(k=>def[k].team.id),task,revision:mode==='stale'?prev.revision:fresh.revision,
   request:randomUUID(),routes:keys.flatMap(k=>def[k].routes).sort()});
 const requests=combined.includes(mode)?[build(mode==='reverse'?['B','A']:sides)]:sides.map(k=>build([k]));
 if(mode==='bad-route')requests[0].routes[0]='gemini_web1/codebuddy/';
 assert(requests.every(q=>q.request!==f.capture.request)&&new Set(requests.map(q=>q.request)).size===requests.length);
 const local=p.join(dir,'TeamStudioLocal');
 for(const slot of [1,2])X.put(p.join(local,'web-'+slot+'.json'),binding(slot));
 const exe=p.join(dir,'.local/share/ego/active_version_dir/ego-browser.exe');
 fs.mkdirSync(p.dirname(exe),{recursive:true});fs.writeFileSync(exe,'inert test marker',{flag:'wx'});
 X.put(p.join(dir,'case.json'),config);
 return {requests,revision:fresh.revision,loaded:X.hash(fresh.data.teams),listed:X.hash(list.teams)};
}
module.exports={X,sides,guid,plans,preflight,combined,boundary,recoverable,uncertain,rootLock,crash,commonUp,commonWeb,commonMuse,cold,account,email,binding,original,stamps,fixture,prepare};

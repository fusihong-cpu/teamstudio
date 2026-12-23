'use strict';
// Probe the real save -> read -> preflight -> launch path. Stop in the
// first synthetic WorkBuddy call so this routing test can never open a task.
const p=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const X=require('./b-next-base.cjs');
async function main(){
 const opts=X.flags(process.argv.slice(2),['record','spec','timeline']);
 const f=X.fixture(opts),before=X.inputs(),root=X.allocate(),rows=[];
 let external=0,up=0;
 const deny=()=>{external++;throw Error('external operation denied')};
 try{
   X.isolate(root,deny);
   const runners=require(X.server('runners'));
   runners.subscribed=deny;
   runners.runNode=async a=>{if(a.node!=='codebuddy')return deny();up++;throw Error('任务入口验证到此停止')};
   const api=X.client();
   for(const [name,slot,want] of [['X',2,true],['A',1,true],['Y',3,false],['independence',1,false],
     ['wrong-confirmed-route',2,false],['old-revision',2,false],['muse-duplicate',2,false]]){
     const dir=p.join(root,name);fs.mkdirSync(dir);Object.assign(process.env,X.env(dir));
     const t=X.team(f.spec,slot);
     if(name==='independence')t.stages[3].roles[0].node='codebuddy';
     if(name==='muse-duplicate')t.stages[2].roles.push(structuredClone(t.stages[2].roles[0]));
     const args=await api.save(t);up=0;
     if(name==='wrong-confirmed-route')args.routes[0]='gemini_web1/codebuddy/';
     if(name==='old-revision')args.revision++;
     if(name==='muse-duplicate')args.routes.push('muse_web1/muse-drive');
     const out=await api.call('run_relay_teams',args);
     const id=out.structuredContent?.jobs?.[0]?.id;
     if(id){const j=await api.terminal(id);assert.equal(j.status,'failed');assert(!j.stages[1].roles[0].startedAt)}
     const recorded=fs.existsSync(p.join(dir,'TeamStudioLocal','relay-request-'+args.request+'.json'));
     const actual={started:!!id,recorded,up,external};
     const expected={started:want,recorded:want,up:+want,external:0};
     rows.push({name,route:args.routes,revision:args.revision,savedSpec:true,expected,actual,
       reason:out.isError?out.content[0].text:'已在首岗按测试计划停止',pass:X.equal(expected,actual)});
   }
   assert.deepEqual(X.inputs(),before);
 }finally{X.cleanup(root)}
 const failures=rows.filter(x=>!x.pass).map(x=>x.name);
 const doc={scope:'Local launch preflight only',...before,input:f.info,rows,total:rows.length,passed:rows.length-failures.length,
   failures,external,skipped:[],removed:!fs.existsSync(root),exit:+!!failures.length};
 X.report(opts.record,doc);console.log('routes',doc.passed+'/'+doc.total,'failed',failures.join(','),'external',external);
 for(const r of rows)if(!r.pass)console.log(r.name,r.reason);
 process.exitCode=doc.exit;
}
main().catch(e=>{console.error(e.stack);process.exitCode=2});

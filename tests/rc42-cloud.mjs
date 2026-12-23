// Run the real Worker in local workerd. Synthetic credentials exist only in this process.
import {createRequire} from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {sha} from '../connectors/command-core.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const {Miniflare,convertV4MiniflareOptions}=createRequire(path.join(root,'../../RC42/work/broker-cli/package.json'))('miniflare');
const token=(prefix='tsb_')=>prefix+crypto.randomBytes(32).toString('base64url');
const prod=token(),a=token(),b=token(),c=token(),d=token(),inv=token('tsj_'),inv2=token('tsj_'),invDup=token('tsj_');
const target='muse-1';
const mf=new Miniflare(await convertV4MiniflareOptions({workers:[{name:'testbox',modules:['inbox-worker.mjs','command-core.mjs'].map(n=>({type:'ESModule',path:path.join(root,'connectors',n)})),modulesRoot:path.join(root,'connectors'),
 compatibilityDate:'2026-04-01',compatibilityFlags:['nodejs_compat'],
 durableObjects:{MAILBOX:{className:'Mailbox',useSQLite:true}},bindings:{INBOX_HASHES:JSON.stringify({producer:sha(prod),workers:{[target]:sha(a),'muse-2':sha(b)}})}}]}));
let checks=0,rounds=0,claims=0;const events=[];
async function api(op,key,body,expected=200){
 const res=await mf.dispatchFetch('https://local.test/v1/'+op,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify(body)});
 events.push({op,status:res.status});
 if(expected!==null){assert.equal(res.status,expected,op+' code '+res.status);checks++}
 const x=await res.json();
 assert.doesNotMatch(JSON.stringify(x),/ts[bj]_[a-zA-Z0-9_-]{42}/);
 return {...x,code:res.status};
}
try{
 await api('ready',a,{target},403);
 await api('ready',prod,{target});
 await api('poll',a,{target:'muse-2'},403);
 await api('invite',prod,{target,hash:sha(inv),deadline:Date.now()+120000});
 // Duplicate invitation hash across targets must return 409 (not 500)
 await api('invite',prod,{target:'muse-2',hash:sha(inv),deadline:Date.now()+120000},409);
 await api('enroll',inv,{target,keyHash:sha(c)});
 await api('enroll',inv,{target,keyHash:sha(b)},403);
 // Duplicate worker keyHash across targets must return 409 (not 500)
 await api('invite',prod,{target:'muse-2',hash:sha(invDup),deadline:Date.now()+120000});
 await api('enroll',invDup,{target:'muse-2',keyHash:sha(c)},409);
 await api('poll',a,{target},401);
 await api('poll',token(),{target},401);
 await api('poll',token(),{target:'muse-999'},401);
 await api('poll',b,{target:'muse-999'},403);
 await api('ready',a,{target},403);
 await api('poll',c,{target});
 const first=await api('ready',prod,{target});
 assert.equal(first.fingerprint,sha(c).slice(0,16));assert.ok(first.lastPoll>0);
 for(let i=0;i<5;i++){
  const job=crypto.randomUUID(),expires=Date.now()+120000,command='sample-'+i;
  const digest=sha(JSON.stringify([target,job,expires,command]));
  const q={target,job,digest,expires,command},s={target,job,digest},st={target,job};
  await api('dispatch',prod,q);
  await api('dispatch',prod,q,409);
  const poll=await api('poll',c,{target,waitMs:250});
  assert.equal(poll.offer.job,job);assert.equal(poll.offer.command,undefined);
  const results=await Promise.all([1,2,3].map(()=>api('take',c,{target,job},null)));
  assert.deepEqual(results.map(x=>x.code).sort(),[200,409,409]);
  const won=results.find(x=>x.code===200);claims++;
  assert.equal(won.command,command);
  const worker={target,job,ticket:won.ticket};
  await api('progress',c,{...worker,event:'running'});
  await api('progress',c,{...worker,event:'running',contents:'unexpected'},400);
  await api('progress',b,{...worker,event:'uploaded'},403);
  await api('state',c,st,401);
  await api('verify',c,s,401);
  if(i===0){
   await api('state',prod,s,400);
   await api('state',prod,{target,job:'not-a-uuid'},400);
   await api('state',prod,{target,job:{bad:1}},400);
  }
  if(i===3){
   await api('cancel',prod,s);
   await api('progress',c,{...worker,event:'uploaded'},409);
   assert.equal((await api('check',c,worker)).state,'cancelled');
   await api('verify',prod,s,409);
  }else{
   await api('progress',c,{...worker,event:'uploaded'});
   await api('progress',c,{...worker,event:'uploaded'});
   await api('verify',prod,s);
   assert.equal((await api('state',prod,st)).state,'verified');
  }
  rounds++;
 }
 // Producer revoke + key rotation lifecycle (blocks both old enrolled key and old static key)
 await api('revoke',c,{target},401);
 await api('revoke',b,{target},403);
 const rev=await api('revoke',prod,{target});
 assert.equal(rev.revoked,true);assert.equal(rev.registered,false);
 const revReady=await api('ready',prod,{target});
 assert.equal(revReady.registered,false);assert.equal(revReady.revoked,true);assert.equal(revReady.fingerprint,null);
 await api('poll',c,{target},401);
 await api('poll',a,{target},401);
 await api('invite',prod,{target,hash:sha(inv2),deadline:Date.now()+120000});
 const reEnrolled=await api('enroll',inv2,{target,keyHash:sha(d)});
 assert.equal(reEnrolled.registered,true);assert.equal(reEnrolled.fingerprint,sha(d).slice(0,16));
 await api('poll',c,{target},401);
 await api('poll',a,{target},401);
 await api('poll',d,{target});
 const rotated=await api('ready',prod,{target});
 assert.equal(rotated.registered,true);assert.equal(rotated.fingerprint,sha(d).slice(0,16));assert.equal(rotated.revoked,undefined);
 const report={at:new Date().toISOString(),mode:'local workerd SQLite',rounds,claims,checks,events,external:0,realAccounts:0};
 fs.writeFileSync(path.join(root,'../evidence/rc42-cloud.json'),JSON.stringify(report,null,2));
 console.log('cloud runtime',rounds,'rounds',claims,'unique claims',checks,'HTTP status assertions');
}finally{await mf.dispose()}

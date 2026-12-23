'use strict';
// Run: node test-quota.cjs. No live file, app, account, subprocess or I/O other than this module + stdout.
const assert=require('node:assert/strict');
const {projectQuota}=require('./project-quota.cjs');
const now=Date.UTC(2026,4,2,12), ms=60000;
const context={now,running:true}, cases=[];
const test=(name,fn)=>{fn();cases.push(name);};
const win=(v=64,t=300,r=now+ms,extra={})=>({minutes:t,remainingPercent:v,resetAt:r,updatedAt:null,family:'',...extra});
const provider=(id,windows,extra={})=>({id,error:false,windows,updatedAt:now-ms,...extra});
const src=(p=[provider('codex',[win()])],others={},envelope={})=>({version:1,enabled:true,generatedAt:now,quotas:{providers:p,...others},...envelope});
const relay=(props={},group={})=>src([],{stations:[{accounts:[{ok:true,remaining:2.15,currency:'USD',updatedAt:now-ms,...props}],...group}]});
const project=(s=src(),c=context)=>projectQuota(s,c);
const one=s=>project(s).rows[0];
const unavailable=(o,r)=>{assert.equal(o.state,'unavailable');if(r)assert.equal(o.reason,r);assert.equal(o.dotTokens,null);for(const t of o.rows){assert.equal(t.value,null);assert.equal(t.resetAt,null);}};
const deny=(o,r)=>{unavailable(o,r);assert.deepEqual(o.rows,[]);assert.equal(o.generatedAt,null);};
test('independentResetTimesByProductAndWindow',()=>{
 const p=project(src([provider('codex',[win(0,300,now+5*ms),win(73,10080,now+4*24*60*ms)]),
  provider('antigravity',[win(68.25,300,now+48*ms,{family:'Gemini'}),win(99,10080,now+2*24*60*ms,{family:'Claude/GPT'})]),
  provider('dsh',[],{balance:12.3456,currency:'CNY'})]));
 assert.deepEqual(p.rows.map(r=>[r.product,r.minutes,r.family,r.value,r.resetAt]),[
 ['codex',300,'general',0,now+5*ms],['codex',10080,'general',73,now+4*24*60*ms],
 ['antigravity',300,'gemini',68.25,now+48*ms],['antigravity',10080,'claude_gpt',99,now+2*24*60*ms],
 ['dsh',null,'general',12.3456,null]]);
 assert.equal(p.state,'live');assert.ok(p.rows.every(x=>x.state==='live'));
});
test('zeroIsRealAndMissingResetHasNoCountdown',()=>{const r=one(src([provider('codex',[win(0,300,null)])]));assert.equal(r.value,0);assert.equal(r.resetAt,null);assert.equal(r.sampledAt,now-ms);});
test('nativeAndReadOnlyCLIAndJsonEquivalent',()=>{
 const s=src(); assert.deepEqual(project(JSON.stringify(s)),project(s));
 const cli={available:true,stale:false,generatedAt:now,quotas:s.quotas};
 assert.deepEqual(project(cli),project(s));assert.equal(project({...cli,stale:true}).state,'cached');
});
test('offlineFailsClosedEvenOnFreshFile',()=>deny(project(src(),{running:false,now}),'offline'));
test('unknownProcessIsNotRunning',()=>{for(const running of [null,undefined,'true',1])deny(project(src(),{running,now}),'unknown_process');});
test('oldProcessSnapshotRejectedAfterRestart',()=>{
 deny(project(src([],{}, {generatedAt:now-ms}),{...context,startedAt:now-1000}),'previous_process');
 deny(project(src(),{...context,startedAt:'stale'}),'invalid_time');
 assert.equal(project(src(),{...context,startedAt:now-ms}).state,'live');
});
test('privacyOrSharingDisabledAlwaysWins',()=>{
 deny(project({...src(),enabled:false,available:true}),'disabled');
 deny(project({...src(),available:false}),'disabled');
 deny(project({available:false,reason:'untrusted-message'}),'disabled');
});
test('invalidOrMissingEnvelope',()=>{
 for(const raw of [null,'{','[]',{},{version:'1',enabled:true},src([],{}, {version:2}),{available:true,quotas:{}}])deny(project(raw));
 deny(project(src([],{}, {quotas:null})),'missing');
});
test('clockMustBeValidUtcMilliseconds',()=>{
 for(const generatedAt of [null,'123',now+1,now/1000,NaN,Infinity,now+0.1,Number.MAX_SAFE_INTEGER])deny(project({...src(),generatedAt}),'invalid_time');
 deny(project(src(),{now:null,running:true}),'invalid_time');
});
test('wrapperThreeMinuteBoundaryAndHardExpiry',()=>{
 const p=provider('codex',[win(60,300,null)],{updatedAt:now-3*ms-1});
 const s=src([p]);s.generatedAt=now-3*ms;assert.equal(project(s).state,'live');
 s.generatedAt--;assert.equal(project(s).state,'cached');s.generatedAt=now-15*ms-1;deny(project(s),'expired');
});
test('oldItemNotRevivedByFreshWrapper',()=>{
 const timed=age=>one(src([provider('codex',[win(60,10080,now+ms)],{updatedAt:now-age})]));
 assert.equal(timed(6*ms).state,'live');assert.equal(timed(6*ms+1).state,'cached');
 assert.equal(timed(24*60*ms+1).state,'unavailable');assert.equal(timed(24*60*ms+1).value,null);
});
test('olderWindowWinsAndNoSiblingTimestamp',()=>{
 const p=provider('codex',[win(4,10080,now+ms,{updatedAt:now-20*ms}),win(70,300,now+ms)]);
 assert.deepEqual(project(src([p])).rows.map(x=>x.state),['cached','live']);
});
test('futureOrMissingSamplesDoNotUseWrapperTime',()=>{
 for(const t of [undefined,now+1,now/1000,'12',null])unavailable(project(src([provider('codex',[win()],{updatedAt:t})])));
 for(const t of [now+1,now/1000,'12'])unavailable(project(src([provider('codex',[win(70,300,now+ms,{updatedAt:t})])])));
});
test('elapsedResetDropsOnlyThatWindow',()=>{
 const p=project(src([provider('codex',[win(1,300,now),win(32,10080,now+ms)])]));
 assert.deepEqual(p.rows.map(x=>[x.state,x.value,x.resetAt]),[['unavailable',null,null],['live',32,now+ms]]);
});
test('invalidResetOrLongerThanItsKnownWindow',()=>{
 for(const r of [now-ms,now/1000,now+24*60*ms,'123',NaN])unavailable(project(src([provider('codex',[win(13,300,r)])])));
});
test('missingOrInvalidPercentNotCoercedIntoZero',()=>{
 for(const v of [null,-1,101,Infinity,NaN,true,'23'])unavailable(project(src([provider('codex',[win(v)])])));
 const w=win();delete w.remainingPercent;unavailable(project(src([provider('codex',[w])])));
 const z=win();delete z.minutes;unavailable(project(src([provider('codex',[z])])));
});
test('failuresAreNeverLiveEvenWithRecentWrapper',()=>{
 for(const error of [undefined,'false',null])unavailable(project(src([provider('codex',[win()],{error})])));
 const cached=project(src([provider('codex',[win()],{error:true})]));
 assert.equal(cached.state,'cached');assert.equal(cached.rows[0].state,'cached');assert.equal(cached.rows[0].value,64);
 unavailable(project(src([provider('codex',[win(null)],{error:true})])));
 unavailable(project(src([provider('codex',[win(10,300,now)],{error:true})])));
 unavailable(project(src([provider('codex',[win()],{cached:'false'})])));
});
test('recentHistoryIsNotOfficialPrimaryLiveReading',()=>{
 const fromHistory=one(src([provider('codex',[win()],{source:'Cockpit Tools'})]));
 assert.equal(fromHistory.state,'cached');
});
test('historicalOrUnboundAccountNotUsed',()=>{
 const profile=(binding,account)=>src([],{antigravity:{profiles:[{binding,account,updatedAt:now-ms,windows:[win(88,null,now+ms,{family:'Gemini'})]}]}});
 for(const b of [undefined,null,'lastLogin','manual-but-wrong'])unavailable(project(profile(b,'synthetic')));
 unavailable(project(profile('manual','')));
 const valid=one(profile('manual','synthetic'));assert.equal(valid.slot,'p01');assert.equal(valid.minutes,null);assert.equal(valid.value,88);
});
test('stationBalanceVersusConsumptionAndUnlimited',()=>{
 assert.deepEqual([one(relay()).metric,one(relay()).value],['balance',2.15]);
 const r=one(relay({usageOnly:true,used:53.5,remaining:9001}));assert.equal(r.metric,'used');assert.equal(r.value,53.5);
 const un=one(relay({unlimited:true,remaining:9001}));assert.equal(un.metric,'unlimited');assert.equal(un.value,null);
 unavailable(project(relay({usageOnly:true,unlimited:true})));
 unavailable(project(relay({usageOnly:true,remaining:9001})));
});
test('stationAndAccountCacheFailureOrMissingFlags',()=>{
 assert.equal(one(relay({cached:true})).state,'cached');
 for(const data of [{ok:false},{ok:null},{ok:'true'},{cached:'false'},{remaining:null},{currency:'unknown'},{updatedAt:0}])unavailable(project(relay(data)));
 unavailable(project(relay({},{ok:false})));
});
test('neverAggregateSharedWalletOrMixCurrencies',()=>{
 const row={ok:true,remaining:5,currency:'USD',updatedAt:now-ms};
 const o=project(src([],{stations:[{accounts:[row,{...row}]},{accounts:[{...row,currency:'CNY'}]}]}));
 assert.deepEqual(o.rows.map(r=>[r.slot,r.unit,r.value]),[['r01.01','USD',5],['r01.02','USD',5],['r02.01','CNY',5]]);
 assert.equal(o.total,undefined);
});
test('noDotTokenEstimateOrAccountHistoryBackfill',()=>{
 const s=relay({todayTokens:1200});s.dotTokens=500;s.quotas.codexHistory=[{alias:'private',remaining:55}];s.quotas.antigravity={accounts:[{tokens30d:999}]};
 const o=project(s);assert.equal(o.dotTokens,null);assert.deepEqual(o.rows.map(r=>r.metric),['balance','today_tokens']);assert.equal(o.rows[1].product,'relay');
});
test('arbitraryLabelsPathsAndIdentifiersNeverEcho',()=>{
 const secret='private-marker.invalid', bad=secret+'@'+secret;
 const s=src([provider('codex',[win(20,300,now+ms,{name:secret,family:bad})],{source:bad,account:bad,alias:bad}),
 provider(bad,[win()])],{stations:[{id:secret,name:secret,accounts:[{ok:true,id:secret,label:secret,harnessProvider:bad,models:[secret],currency:bad,remaining:0,updatedAt:now-ms}]}],
 antigravity:{profiles:[{binding:'manual',account:bad,id:bad,windows:[win(65,300,now+ms,{name:bad})],updatedAt:now-ms}]},
 codexHistory:[{alias:bad}]},{todos:[{project:secret,text:secret,id:secret}],phoneOnline:true,endpoint:'https://'+secret});
 const p=project(s);assert.equal(JSON.stringify(p).includes(secret),false);
 assert.deepEqual(Object.keys(p),['version','state','reason','generatedAt','rows','dotTokens']);
 for(const r of p.rows)assert.deepEqual(Object.keys(r),['product','slot','family','minutes','metric','value','unit','sampledAt','resetAt','state']);
});
test('readOnlyNoInheritedFieldsOrGetters',()=>{
 const a=src(),before=JSON.stringify(a);project(a);assert.equal(JSON.stringify(a),before);
 deny(project(Object.create(src())));
 let touched=false;
 Object.defineProperty(a,'todos',{get(){touched=true;throw Error('never read');}});
 Object.defineProperty(a.quotas.providers[0],'error',{get(){touched=true;throw Error('never read');}});
 unavailable(project(a));assert.equal(touched,false);
});
test('refuseOversizedOrConflictingSources',()=>{
 deny(project(' '.repeat(512*1024+1)),'invalid');deny(project(src(Array(17).fill(provider('codex',[win()])))),'invalid');
 deny(project(src([provider('codex',[win()]),provider('codex',[win()])])),'invalid');
 deny(project(src([],{stations:Array(33).fill(null)})),'invalid');
 deny(project(src([],{stations:[{accounts:Array(17).fill(null)}]})),'invalid');
});
test('disablingAfterValidInputDoesNotRetainOldRows',()=>{
 const valid=project();assert.equal(valid.state,'live');deny(project({...src(),enabled:false}),'disabled');deny(project(null),'missing');
});
console.log(JSON.stringify({version:1,scope:'synthetic projection only',runtime:process.version,tests:cases.length,cases}));

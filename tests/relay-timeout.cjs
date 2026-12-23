'use strict';
// Offline integration. Reproduce a review provider timeout after collecting the original file.
const fs=require('node:fs'), p=require('node:path'), os=require('node:os'), crypto=require('node:crypto');
const assert=require('node:assert/strict'),{setTimeout:wait}=require('node:timers/promises');
const temp=fs.realpathSync.native(os.tmpdir()), root=fs.mkdtempSync(p.join(temp,'ts-a-review-'));
for(const k of ['LOCALAPPDATA','USERPROFILE','APPDATA','HOME','STUDIO_STORAGE_ROOT'])process.env[k]=root;
let external=0;
const deny=()=>{external++;throw Error('unexpected network or provider');};
global.fetch=deny;
require('node:net').Socket.prototype.connect=deny;
for(const k of ['spawn','spawnSync','exec','execFile','execFileSync','fork'])require('node:child_process')[k]=deny;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const checks=[],summary=[];
function ok(label,value){assert(value,label);checks.push(label)}
const mail2='unit@example.invalid',salt='e'.repeat(48),b2={salt,digest:sha(salt+mail2)};
const base=p.join(root,'TeamStudioLocal');fs.mkdirSync(base);
fs.writeFileSync(p.join(base,'web-2.json'),JSON.stringify({slot:2,profile:'Profile 2',...b2}));
const tsv=Buffer.from('S01\t0\t4000\t光影\nS02\t4000\t10000\t落幕\n');
const spec={required:true,filename:'timeline.tsv',format:'tsv',rows:2,columns:4,durationMs:10000,cutPointsMs:[4000]};
  function createMockDrive(ownerEmail = mail2) {
    let seq = 1000;
    const files = new Map();
    const makeId = pfx => pfx + '_' + (++seq) + '_abcdefghij';
    const client = {
      binding: b2,
      close() {},
      async callTool(name, args) {
        if (name === 'create_folder') {
          const id = makeId('fld');
          files.set(id, { id, name: args.name, mimeType: 'application/vnd.google-apps.folder', parents: [args.parent_folder || 'root'], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) });
          return { id };
        }
        if (name === 'create_file') {
          assert.equal(args.mime_type, 'application/vnd.google-apps.document');
          const id = makeId('doc');
          files.set(id, { id, name: args.title, mimeType: args.mime_type, parents: [args.parent_folder_id], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: Buffer.alloc(0) });
          return { id };
        }
        if (name === 'batch_update_document') {
          const f = files.get(args.document_id);
          assert.ok(f && f.mimeType === 'application/vnd.google-apps.document');
          const txt = (args.requests || []).map(r => r?.insertText?.text || '').join('');
          f.bytes = Buffer.from(txt, 'utf8');
          f.modifiedTime = new Date().toISOString();
          return { documentId: f.id, replies: [] };
        }
        if (name === 'get_document_text') {
          const f = files.get(args.document_id);
          assert.ok(f);
          return { documentId: f.id, paragraphs: f.bytes.toString('utf8').split('\n').map(text => ({ text })) };
        }
        if (name === 'upload_file') {
          assert.ok(args.file_uri && typeof args.file_uri === 'object' && args.file_uri.file_id, 'upload_file requires connector file_uri object');
          const src = files.get(args.file_uri.file_id);
          assert.ok(src && !src.trashed);
          const id = makeId('file');
          files.set(id, { id, name: args.file_name, mimeType: args.mime_type || 'application/json', parents: [args.parent_folder_id], shared: false, trashed: false, owner: ownerEmail, modifiedTime: new Date().toISOString(), bytes: src.bytes });
          return { id };
        }
        if (name === 'trash_file') {
          const id = /\/d\/([^/]+)\//.exec(args.url)[1];
          const f = files.get(id);
          if (f) f.trashed = true;
          return { id, trashed: true };
        }
        if (name === 'list_folder') {
          const m = /\/folders\/([^/?]+)/.exec(args.url || '');
          const pid = m ? m[1] : args.url;
          const hits = [...files.values()].filter(f => !f.trashed && f.parents.includes(pid));
          return { files: hits.map(f => ({ id: f.id, title: f.name, shared: f.shared, trashed: f.trashed, mime_type: f.mimeType })) };
        }
        if (name === 'search') {
          const q = args.special_filter_query_str || '';
          const nameM = /name = '([^']+)'/.exec(q);
          if (nameM && /(?:^TSR-|\.tsv$)/.test(nameM[1])) return { results: [] };
          const parentM = /'([^']+)' in parents/.exec(q);
          const mimeM = /mimeType = '([^']+)'/.exec(q);
          const hits = [...files.values()].filter(f => !f.trashed && (!nameM || f.name === nameM[1]) && (!parentM || f.parents.includes(parentM[1])) && (!mimeM || f.mimeType === mimeM[1]));
          return { results: hits.map(f => ({ id: f.id, title: f.name, shared: f.shared, trashed: f.trashed, mime_type: f.mimeType })) };
        }
        if (name === 'get_file_metadata') {
          const f = files.get(args.fileId);
          return { id: f.id, title: f.name, mime_type: f.mimeType, shared: f.shared, trashed: f.trashed, modified_time: f.modifiedTime, permissions: [{ type: 'user', role: 'owner', emailAddress: f.owner }] };
        }
        if (name === 'fetch') {
          const id = /\/d\/([^/]+)\//.exec(args.url)[1];
          const f = files.get(id);
          if (args.include_base64 === false && args.raw_export_mime_type === 'text/plain') {
            f.bytes = Buffer.concat([Buffer.from('\uFEFF', 'utf8'), f.bytes]);
            return { file_uri: { download_url: 'mock://' + id, file_id: id, mime_type: 'text/plain', file_name: f.name + '.txt' } };
          }
          return { b64_string: f.bytes.toString('base64') };
        }
        throw Error('unexpected tool ' + name);
      }
    };
    return { client, files, putDone(slot, filename, buf, opts = {}) {
      const rootF = [...files.values()].find(f => f.name === 'TeamStudio-Cloud-Inbox' && f.parents.includes('root'));
      const slotF = [...files.values()].find(f => f.name === 'muse-' + slot && f.parents.includes(rootF.id));
      const doneF = [...files.values()].find(f => f.name === 'done' && f.parents.includes(slotF.id));
      const id = makeId('done');
      files.set(id, { id, name: filename, mimeType: opts.mime || 'text/plain', parents: [doneF.id], shared: !!opts.shared, trashed: false, owner: opts.owner || ownerEmail, modifiedTime: opts.modifiedTime || new Date().toISOString(), bytes: Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8') });
      return id;
    }};
  }


const runners=require('../app/server/runners'),dq=require('../app/server/drive-queue');
const enqueue=dq.enqueue,poll=dq.poll,reconcile=dq.reconcile;
let drive,counts,mode,queued,ready;
runners.subscribed=()=>true;
runners.runNode=async({node,prompt})=>{
 if(node==='codebuddy'){counts.up++;return {text:'两镜片段。'};}
 if(node==='doubao'){
   counts.gate++;
   if(!prompt.includes(sha(tsv))||!prompt.includes('"verified":true'))throw Error('unverified handoff');
   if(mode==='timeout')throw Error('原厂服务连接失败或超时');
   return {text:JSON.stringify({decision:'approve', reason:'两行与本地摘要相符'})};
 }
 if(node==='codex_main'){counts.downstream++;return {text:'已收件。'};}
 throw Error('unexpected role');
};
dq.enqueue=async a=>{
 counts.enqueue++;queued=a;
 return enqueue({...a,client:drive.client});
};
dq.poll=async a=>{
 if(!ready)throw new dq.DriveQueueError('模拟派单进程中断，等待续取');
 return poll({...a,client:drive.client});
};
dq.reconcile=a=>reconcile({...a,client:drive.client});
const app=require('../app/server/index'),jobs=require('../app/server/jobs');
const call=(name,args)=>app.call({name,arguments:args},true);
async function terminal(id){
 for(let i=0;i<350;i++){
  const j=jobs.jobStatus({id});
  if(!['running','queued'].includes(j.status))return j;
  await wait(25);
 }
 throw Error('no terminal');
}
async function main(){
 const roles=[{node:'codebuddy'},{node:'muse_web1',model:'muse-drive',artifactSpec:spec},{node:'doubao',gate:true},{node:'codex_main'}];
 const team={id:'timeout_test',name:'收件与验收',goal:'隔离收件',stages:roles.map((r,i)=>({name:'阶段'+i,roles:[{name:'岗位'+i,model:'',task:i===1?'上传至 done/TSA-<job>-timeline.tsv。':'检查记录',access:'只读',...r}]}))};
 const save=await call('save_studio',{revision:0,data:{version:1,nodes:[],active:team.id,teams:[team]}});
 assert(!save.isError,save.content?.[0]?.text);
 for (const test of ['success','timeout']) {
  mode=test;ready=false;drive=createMockDrive();queued=null;
  counts={up:0,enqueue:0,gate:0,downstream:0,upload:0,recoveryWrites:0};
  const invoke=drive.client.callTool;
  drive.client.callTool=async(name,args)=>{
    if(name==='upload_file')counts.upload++;
    if(ready&&['create_folder','create_file','batch_update_document','upload_file','trash_file'].includes(name))counts.recoveryWrites++;
    return invoke(name,args);
  };
  const request={revision:save.structuredContent.revision,teams:[team.id],task:'两镜分镜'+test,request:crypto.randomUUID(),routes:['muse_web1/muse-drive']};
  const launch=await call('run_relay_teams',request);
  assert(!launch.isError,launch.content?.[0]?.text);
  const original=launch.structuredContent.jobs[0].id;
  const parent=await terminal(original);
  ok(test+' staged once',parent.status==='failed'&&counts.upload===1&&counts.up===1&&counts.gate===0&&queued);
  const {order,role}=queued,receipt={job:order.id,slot:1,ref:role.ref,text:'timeline.tsv SHA256 '+sha(tsv),
    artifact:{bytes:tsv.length,sha256:sha(tsv),filename:'timeline.tsv',format:'tsv',rows:2,columns:4,durationMs:10000}};
  ok(test+' required constraints persisted',order.artifactSpec?.required===true&&order.artifactSpec.durationMs===10000);
  drive.putDone(1,'TSA-'+order.id+'-timeline.tsv',tsv);
  drive.putDone(1,'TSR-'+order.id+'.json',JSON.stringify(receipt));
  ready=true;
  const recovery={id:original,stage:1,index:0};
  const req=await call('recover_relay',recovery);
  assert(!req.isError,req.content?.[0]?.text);
  const child=await terminal(req.structuredContent.id);
  const received=child.stages[1].roles[0],review=child.stages[2].roles[0];
  ok(test+' original artifact recovered',received.cloudReceipt?.recovered&&received.artifact?.verified&&received.artifact?.sha256===sha(tsv));
  ok(test+' correct review status',test==='success'?child.status==='succeeded'&&review.verdict==='approve':
       child.status==='failed'&&review.status==='failed'&&!review.verdict&&review.reason.includes('超时'));
  ok(test+' subsequent recovery denied on original',(await call('recover_relay',recovery)).isError);
  ok(test+' subsequent recovery denied on collected child',(await call('recover_relay',{...recovery,id:child.id})).isError);
  const dup=await call('run_relay_teams',request);
  ok(test+' duplicate request cannot start another order',dup.isError||dup.structuredContent.jobs?.[0]?.id===original);
  await wait(75);
  ok(test+' exactly one delivery to review and no second enqueue',counts.up===1&&counts.enqueue===1&&counts.gate===1&&counts.upload===1&&counts.recoveryWrites===0);
  ok(test+' downstream count',counts.downstream===(test==='success'?1:0));
  summary.push({test,...counts});
 }
 ok('all providers mocked with network and child process denial',external===0);
 const result={passed:checks.length,checks,summary,external};
 fs.writeFileSync(p.join(__dirname,'../evidence/relay-timeout.json'),JSON.stringify(result,null,2)+'\n');
 console.log('PASS',checks.length,JSON.stringify(summary));
}
main().catch(e=>{console.error(String(e.stack).slice(0,490));process.exitCode=1}).finally(()=>{
 assert.equal(p.dirname(root),temp);assert.equal(fs.realpathSync.native(root),root);
 fs.rmSync(root,{recursive:true,force:true});
});

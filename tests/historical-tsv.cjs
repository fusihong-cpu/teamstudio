'use strict';
// Simulate old sealed summaries without shipping cloud records in the app or the tests.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const artifact = require('../app/server/cloud-artifact');
const temp = fs.realpathSync.native(os.tmpdir());
const root = fs.mkdtempSync(path.join(temp,'ts-old-table-'));
const checks=[];
function check(name,ok){assert.ok(ok,name);checks.push(name)}
function reject(name,fn){assert.throws(fn,artifact.ArtifactError);checks.push(name)}
const hash = data=>crypto.createHash('sha256').update(data).digest('hex');
const contents=Buffer.from('F1\t0\t1200\t门外\nF2\t1200\t2900\t窗前\n');
const order={id:crypto.randomUUID(),checksum:hash('offline sample')};
const role={slot:1,ref:crypto.randomUUID(),receipt:{text:'本地合成回执'}};
const meta=path.join(root,'1.artifact.json'),bin=path.join(root,'1.artifact.bin');
const old={rows:2,columns:4,durationMs:2900};
const spec={required:true,filename:'story.tsv',format:'tsv',rows:2,columns:4,durationMs:2900,cutPointsMs:[1200]};
function write(tsv,change={}){
 const body={job:order.id,ref:role.ref,slot:1,filename:'story.tsv',bytes:contents.length,sha256:hash(contents),
   format:'tsv',source:'drive-queue',orderChecksum:order.checksum,receiptDigest:hash(role.receipt.text),tsv,...change};
 const seal=hash(JSON.stringify([order.checksum,role.ref,role.slot,body]));
 fs.writeFileSync(meta,JSON.stringify({...body,seal}));
}
const read=(overrides={})=>artifact.verify({folder:root,role,order,historical:true,...overrides});
try {
 fs.writeFileSync(bin,contents,{flag:'wx'});
 write(old);
 const source=fs.readFileSync(meta);
 const prior=read(),live=read({historical:false}),mandatory=read({artifactSpec:spec});
 check('historical rows and columns exactly retained',require('node:util').isDeepStrictEqual(prior.tsv,old)&&prior.verified);
 check('fresh delivery includes full timeline metadata',live.tsv.segments.length===2&&live.tsv.cutPointsMs[0]===1200);
 check('current explicit requirements force complete recheck',mandatory.tsv.segments.length===2&&mandatory.tsv.cutPointsMs[0]===1200);
 check('no rewrite of sealed history',fs.readFileSync(meta).equals(source)&&fs.readFileSync(bin).equals(contents));
 reject('incorrect required cut rejected',()=>read({artifactSpec:{...spec,cutPointsMs:[1199]}}));
 reject('wrong job rejected',()=>read({order:{...order,id:crypto.randomUUID()}}));
 reject('changed reply rejected',()=>read({role:{...role,receipt:{text:'different'}}}));
 const damaged=JSON.parse(source);damaged.tsv.durationMs=2910;fs.writeFileSync(meta,JSON.stringify(damaged));
 reject('broken seal rejected',read);
 write({...old,columns:3});reject('wrong old column count rejected',read);
 write({...old,durationMs:2800});reject('wrong old duration rejected',read);
 write({...old,rows:1});reject('wrong old row count rejected',read);
 write({...old,cutPointsMs:[1199]});reject('additional cut fields checked against bytes',read);
 write({...live.tsv,segments:[...live.tsv.segments].reverse()});reject('incorrect segment sequence rejected',read);
 write(live.tsv);check('new record keeps its additional fields',read().tsv.segments.length===2);
 write(old);fs.writeFileSync(bin,Buffer.from(contents.toString().replace('门','屋')));
 reject('same length different source rejected',read);
} finally {
 assert.equal(path.dirname(root),temp);assert.equal(fs.realpathSync.native(root),root);
 for (const f of [meta,bin]) if(fs.existsSync(f)){assert.equal(fs.lstatSync(f).nlink,1);fs.unlinkSync(f)}
 fs.rmdirSync(root);
}
const report={passed:checks.length,checks,external:0,temporaryFilesRemoved:!fs.existsSync(root)};
fs.writeFileSync(path.join(__dirname,'../evidence/historical-tsv.json'),JSON.stringify(report,null,2)+'\n');
console.log('PASS',checks.length,'historical timeline attachment checks');

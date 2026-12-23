'use strict';
// Use the same expectations reviewed against both R2 and its repair. Only the inputs change.
const L=require('./b-lab.cjs');
const fs=require('node:fs'),p=require('node:path'),assert=require('node:assert/strict');
const cases=['recovery','drive','attachments','mobile'];
const plan='656277c89eba960cf793c028e25a6b0bd7a6839175403130f7fda5a6e1f17b93';
async function main(){
 const variant='integrated', info=L.inputs(variant), root=fs.mkdtempSync(p.join(L.B,'b-run-'));
 const target=p.join(L.B,'b-independent.json');
 let result;
 try{
   L.stage(root,info);
   fs.mkdirSync(p.join(root,'home'));
   const h=L.isolate(root,variant),log=L.recorder();
   for(const name of cases){
     await require('./b-'+name+'.cjs')(h,root,variant,log.check);
     assert.equal(h.attempts,0);
   }
   const r=log.finish();
   assert.deepEqual(Object.keys(r.groups),cases);
   assert.deepEqual(L.inputs(variant),info);
   assert.equal(r.plan,plan);
   assert.equal(r.total,190);
   assert.deepEqual(r.skipped,[]);
   result={...r,sourceHashes:info.pins,driverHashes:info.drivers,external:h.attempts,
     scope:'Synthetic Drive, real local processes and isolated disk. No signed-in clients.',
     checks:r.rows.filter(v=>v.pass).map(v=>v.name)};
 }finally{L.clean(root)}
 assert(!fs.existsSync(root));
 if(fs.existsSync(target))L.raw(target);
 fs.writeFileSync(target,JSON.stringify(result,null,2)+'\n');
 assert.deepEqual(result.failures,[]);
 console.log('PASS',result.passed,'cases including simultaneous recovery in two processes');
}
main().catch(e=>{console.error(e.stack);process.exitCode=1});

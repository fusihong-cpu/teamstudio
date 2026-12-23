'use strict';
// Command for a connected computer, not an MCP server. Accept no file names,
// text, session cookies or service addresses. One request, never a blind retry.
const {randomUUID}=require('node:crypto');
const {check,exact,folder,validateQuery,validateResult}=require('./dot-wire.cjs');
async function ask(argv){
  check(process.env.TEAMSTUDIO_WORKER!=='1');
  const [kind,view,revision,ticket,action]=argv;
  const request=randomUUID(),q={version:1,view,request,kind};
  if(kind==='suggest'){
    check(argv.length===5&&/^[1-9]\d{0,14}$/.test(revision));
    Object.assign(q,{revision:Number(revision),ticket,action});
  }else check(argv.length===2);
  validateQuery(q);
  const wire=folder(view),start=Date.now(),lease=wire.lease(start);
  return new Promise((resolve,reject)=>{
    let closed=false,remove,unwatch,poll,limit;
    const finish=value=>{
      if(closed)return;
      closed=true;
      clearInterval(poll);clearTimeout(limit);unwatch?.();remove?.();
      if(value)resolve(value);else reject(Error('not_observed'));
    };
    const receive=()=>{
      if(closed)return;
      let response;
      try{response=wire.read('out-'+request)}catch{return}
      try{
        const now=Date.now();
        check(now>=start&&wire.lease(now).expiresAt===lease.expiresAt);
        check(exact(response,['version','view','request','value'])&&
          response.version===1&&response.view===view&&response.request===request);
        validateResult(q,response.value,now);
        if(kind==='read')check(response.value.expiresAt===lease.expiresAt);
        finish(response.value);
      }catch{finish(null)}
    };
    try{
      unwatch=wire.watch(name=>{if(name==='out-'+request+'.json')receive()},()=>finish(null));
      remove=wire.put('in-'+request,q);
      // Only check for this unique local reply, never rewrite the request.
      poll=setInterval(receive,180);
      limit=setTimeout(()=>{receive();finish(null)},Math.max(1,Math.min(3200,lease.expiresAt-start)));
    }catch{finish(null)}
  });
}
module.exports={ask};
if(require.main===module){
  ask(process.argv.slice(2)).then(result=>process.stdout.write(JSON.stringify(result)+'\n'),()=>{
    process.stdout.write('{"state":"not_observed","dispatched":false}\n');
    process.exitCode=2;
  });
}

'use strict';
// A user gesture can open a single bound BitBrowser profile. No CDP, account
// data, URL injection, login or browser credentials are needed by this module.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {randomUUID} = require('node:crypto');
const {setTimeout:wait} = require('node:timers/promises');

class Notice extends Error {}
const check = (ok, message) => { if (!ok) throw new Notice(message); };
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const profile = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{32}$/.test(v);
const pid = n => Number.isSafeInteger(n) && n > 0;
const validSlot = n => Number.isInteger(n) && n >= 1 && n <= 7;
const offline = '比特浏览器本机接口不可用。请检查主程序与本地 API，勿重复开窗。';
const uncertain = '暂时无法确认窗口归属，请在比特浏览器核对。工作室不会自动关闭。';
const unbound = '该岗位没有匹配的比特环境，请核对绑定。';
const result = (status,message,owned=false) => ({status,message,owned});
const endpoints = new Map();
const leaseKey = (id, slot, ticket) => id + ':' + slot + ':' + ticket;

function post(endpoint, data) {
  return new Promise((resolve,reject) => {
    const body = JSON.stringify(data);
    let req, timer;
    function fail() {
      clearTimeout(timer);
      reject(new Notice(offline));
      req?.destroy();
    }
    req = http.request({
      hostname:'127.0.0.1', port:54349, method:'POST', path:'/browser/'+endpoint,
      agent:false, headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}
    },res => {
      res.on('error',fail);
      if (res.statusCode !== 200) return fail();
      const chunks=[];
      let size=0;
      res.on('data',buf => {
        if ((size+=buf.length)>8*1024*1024) return fail();
        chunks.push(buf);
      });
      res.on('end',() => {
        clearTimeout(timer);
        try {
          const response=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (response?.success !== true) return fail();
          resolve(response.data);
        } catch { fail(); }
      });
    });
    timer=setTimeout(fail,endpoint==='open'?45000:5000);
    req.on('error',fail);
    req.end(body);
  });
}

function read(file,optional=false) {
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!st && optional) return null;
  check(st?.isFile()&&!st.isSymbolicLink()&&st.size<32768,optional?uncertain:unbound);
  const data=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  check(object(data),optional?uncertain:unbound);
  return data;
}
function save(file,state) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(state),{mode:0o600,flag:'wx'});
  fs.renameSync(tmp,file);
}

// Ticket order is shared by the Claude and local UI processes. Ignore dead
// owners, never delete another process's lock, and bound the wait for the UI.
async function withTurn(dir,fn) {
  const queue=path.join(dir,'bit-window-queue');
  try {fs.mkdirSync(queue,{mode:0o700});} catch(e) {if(e.code!=='EEXIST')throw e;}
  check(fs.lstatSync(queue).isDirectory(),uncertain);
  const entries=()=>fs.readdirSync(queue).filter(file=>{
    const match=/^(?:new|\d{12})-(\d+)-[a-f0-9-]+$/.exec(file);
    if (!match) return false;
    try {process.kill(Number(match[1]),0);return true;} catch(e) {return e.code!=='ESRCH';}
  });
  const owner=process.pid+'-'+randomUUID();
  let mine=path.join(queue,'new-'+owner);
  fs.writeFileSync(mine,'',{flag:'wx',mode:0o600});
  try {
    const order=1+entries().reduce((n,f)=>Math.max(n,Number(f.split('-')[0])||0),0);
    const ticket=String(order).padStart(12,'0')+'-'+owner;
    fs.renameSync(mine,path.join(queue,ticket));
    mine=path.join(queue,ticket);
    const deadline=Date.now()+2500;
    while(entries().some(f=>f.startsWith('new-')||f<ticket)){
      check(Date.now()<deadline,'比特窗口正在处理其他操作，请稍后刷新。');
      await wait(75);
    }
    return await fn();
  } finally {fs.unlinkSync(mine);}
}

// A missing key means closed. Other responses are never treated as permission
// to launch a new profile. Confirm each active PID against both endpoints.
async function running(ids) {
  const unique=[...new Set(ids)];
  const all=await post('pids/all',{});
  const selected=await post('pids',{ids:unique});
  check(object(all)&&object(selected),uncertain);
  for(const key of unique) {
    check(all[key]===selected[key] && (!Object.hasOwn(all,key)||pid(all[key])),uncertain);
  }
  return selected;
}
async function run({action,slot,id,ticket,dir,stillPending}) {
  const config=read(path.join(dir,'bit-bindings.json'));
  const binding=config.slots?.[slot];
  check(config.version===1&&binding?.seq===slot&&profile(binding.id),unbound);
  const target=binding.id;
  const profiles=await post('list',{page:0,pageSize:100});
  check(Array.isArray(profiles?.list),offline);
  const name='账号'+slot+'-muse';
  const matches=profiles.list.filter(v=>v?.id===target||v?.seq===slot||v?.name===name);
  check(matches.length===1&&matches[0].seq===slot&&matches[0].id===target&&matches[0].name===name,unbound);

  const file=path.join(dir,'bit-window.json');
  let lease=read(file,true);
  if(lease) check(uuid(lease.id)&&uuid(lease.ticket)&&validSlot(lease.slot)&&profile(lease.target)&&
    Number.isSafeInteger(lease.at)&&(lease.pid===null||pid(lease.pid)),uncertain);
  const active=await running(lease?[lease.target,target]:[target]);
  if(lease && !lease.pid) {
    // An interrupted or ambiguous open is never replayed or claimed. The
    // profile must be idle after the launch timeout before a new attempt.
    if(active[lease.target] || Date.now()-lease.at<60000) return result('unknown',uncertain);
  }
  if(lease && lease.pid!==active[lease.target]) {
    fs.unlinkSync(file);
    lease=null;
  }
  const mine=lease&&lease.target===target&&lease.id===id&&lease.slot===slot&&lease.ticket===ticket;
  // Waiting for other hosts and the profile/PID queries can outlive the ticket.
  if(action!=='state'&&stillPending) check(stillPending(),'岗位已关闭，未更改窗口。');
  if(action==='close'){
    check(mine&&active[target]===lease.pid,'未找到本次任务持有的窗口，已拒绝关闭。');
    await post('close',{id:target});
    for(let i=0;i<12;i++){
      await wait(250);
      const now=await running([target]);
      if(!now[target]){
        fs.unlinkSync(file);
        endpoints.delete(leaseKey(id,slot,ticket));
        return result('idle','本次比特专窗已关闭。');
      }
      check(now[target]===lease.pid,uncertain);
    }
    throw new Notice('关闭尚未确认，请在比特浏览器核对，不会自动重试。');
  }
  if(mine) return result('running','本次专窗已打开。请核对登录状态与账号后手动交接。',true);
  if(lease||active[target]){
    const reason=lease?'另一岗位占用比特专窗，请先处理完该岗位。':'该窗口已在运行，请自行核对。工作室不会接管或关闭。';
    check(action==='state',reason);
    return result('running',reason);
  }
  if(action==='state')return result('idle','比特环境已匹配。登录状态需开窗后核对。');

  lease={target,slot,id,ticket,pid:null,at:Date.now()};
  save(file,lease);
  const receipt=await post('open',{id:target,queue:true});
  check(pid(receipt?.pid)&&(await running([target]))[target]===receipt.pid,uncertain);
  save(file,{...lease,pid:receipt.pid});
  if(typeof receipt?.ws==='string'&&/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+$/i.test(receipt.ws)){
    endpoints.set(leaseKey(id,slot,ticket),{ws:receipt.ws,http:typeof receipt.http==='string'?receipt.http:'',pid:receipt.pid,target});
  }
  return result('running','已打开对应比特窗口，请核对登录状态与账号。尚未发送任务。',true);
}

async function control(args) {
  try {
    const {action,slot,id,ticket,dir}=args;
    check(['state','open','close'].includes(action)&&validSlot(slot)&&uuid(id)&&uuid(ticket)&&
      typeof dir==='string'&&path.isAbsolute(dir)&&fs.lstatSync(dir).isDirectory(),unbound);
    return await withTurn(dir,()=>run({action,slot,id,ticket,dir,stillPending:args.stillPending}));
  } catch(e) {
    throw new Error(e instanceof Notice?e.message:uncertain);
  }
}
async function endpoint({slot,id,ticket,dir}) {
  try {
    check(validSlot(slot)&&uuid(id)&&uuid(ticket)&&typeof dir==='string'&&path.isAbsolute(dir),unbound);
    const lease=read(path.join(dir,'bit-window.json'),true);
    if(!lease||lease.id!==id||lease.slot!==slot||lease.ticket!==ticket||!pid(lease.pid))return null;
    const active=await running([lease.target]);
    if(active[lease.target]!==lease.pid)return null;
    const entry=endpoints.get(leaseKey(id,slot,ticket));
    return entry&&entry.pid===lease.pid?{ws:entry.ws,http:entry.http}:null;
  } catch { return null; }
}
module.exports={control,endpoint};

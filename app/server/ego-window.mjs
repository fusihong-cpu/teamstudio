import fs from 'node:fs';
import p from 'node:path';
import {createHash} from 'node:crypto';
const digest=v=>createHash('sha256').update(v).digest('hex');
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const visibleGemini=t=>!Array.isArray(t.recentTabTitles)||t.recentTabTitles.some(s=>/gemini|双子座/i.test(s));
const modeText=/^(?:任务|Tasks?|Work)$/i;
const sendText=/^(?:发送|发送消息|Send|Send message|Submit)$/i;
const textField='[contenteditable="true"][role="textbox"]';
const validateHome=async page=>{
 const u=new URL(await page.url());
 check(u.origin==='https://gemini.google.com'&&['/','/app','/tasks'].includes(u.pathname)&&!u.search&&!u.hash,'仅在空白任务页派发，请核对登录或当前页面。');
};
function read(dir,name){
 const f=p.join(dir,name),s=fs.lstatSync(f);
 check(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<240000,'网页派单记录异常。');
 return fs.readFileSync(f,'utf8');
}
function write(dir,name,v){fs.writeFileSync(p.join(dir,name),JSON.stringify(v),{flag:'wx',mode:0o600})}
const normalize=s=>s.trim().replace(/\r?\n+/g,'\n');
export async function operate(dir,action,api){
 const {listTaskSpaces,taskSpace}=api;
 const PROFILES={1:'Profile 1',2:'Profile 2',3:'Profile 3',4:'Profile 4'};
 if(action==='preflight'){
  const req=JSON.parse(read(dir,'preflight-request.json'));
  const slots=Array.isArray(req.slots)?req.slots.filter(n=>[1,2,3,4].includes(n)):[1,2,3,4];
  const results=[];
  for(const slot of slots){
   const profile=(req.profiles&&typeof req.profiles[slot]==='string'&&/^(?:Default|Profile \d{1,3})$/.test(req.profiles[slot]))?req.profiles[slot]:PROFILES[slot];
   const rec={slot,label:'AXYE'[slot-1],profile,gemini:{signedIn:false,mode:null,hasTasks:false}};
   let t;
   try{
    t=await taskSpace('TeamStudio-Preflight-'+slot+'-'+Date.now(),{profileId:profile});
    const page=t.page('p1');
    await page.goto('https://gemini.google.com/',{waitUntil:'domcontentloaded',timeout:25000});
    await new Promise(r=>setTimeout(r,3500));
    rec.gemini=await page.evaluate(()=>{
     const vis=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;
     const acc=Array.from(document.querySelectorAll('a[aria-label],button[aria-label]')).map(e=>e.getAttribute('aria-label')).find(s=>/Google/i.test(s)&&s.includes('@'));
     const buttons=Array.from(document.querySelectorAll('button')).filter(vis).map(e=>({text:(e.getAttribute('aria-label')||e.innerText||'').trim(),pressed:e.getAttribute('aria-pressed')}));
     const model=buttons.find(b=>/打开模式选择器|Open mode (picker|selector)|current mode/i.test(b.text))?.text||null;
     return {signedIn:!!acc,hasTasks:buttons.some(b=>/^(任务|Tasks?|Work)$/i.test(b.text)&&b.pressed!==null),mode:model};
    });
    if(req.checkFlow){
     await page.goto('https://labs.google/fx/tools/flow',{waitUntil:'domcontentloaded',timeout:25000}).catch(()=>{});
     await new Promise(r=>setTimeout(r,3000));
     rec.flow=await page.evaluate(()=>({signedIn:!location.href.includes('accounts.google.com')&&!/sign in|登录/i.test(document.title)}));
    }
    if(req.checkFlowMusic){
     await page.goto('https://www.flowmusic.app/',{waitUntil:'domcontentloaded',timeout:25000}).catch(()=>{});
     await new Promise(r=>setTimeout(r,3000));
     rec.flowMusic=await page.evaluate(()=>({signedIn:!location.href.includes('accounts.google.com')&&!/sign in|登录/i.test(document.title)&&!/^\s*Log in\s+Sign up/i.test(document.body?.innerText||'')}));
    }
   }catch{
    rec.error='preflight_failed';
   }finally{
    if(t)try{await t.finish({keep:[]})}catch{}
   }
   results.push(rec);
  }
  return {preflight:true,at:new Date().toISOString(),profiles:results};
 }
 const orderText=read(dir,'director-order.json'),grantText=read(dir,'ego-authorization.json');
 const a=JSON.parse(orderText),auth=JSON.parse(grantText);
 const msg=read(dir,'instruction.txt'),slot=a.slot;
 const validSlot=[1,2,3,4].includes(slot)&&a.target==='gemini_web'+slot;
 check(validSlot&&auth.job===a.job&&auth.digest===digest(msg)&&auth.slot===slot&&auth.channel==='one-web-task','派单账号或内容变更，未操作。');
 const profile=PROFILES[slot];
 const name='TeamStudio '+a.job;
 const inspect=async()=>await listTaskSpaces();
 const occupied=(s,skip)=>s.some(t=>t.id!==skip&&((t.profileId===profile&&visibleGemini(t))||
  (t.ownership==='agent'&&/^TeamStudio TS[AXYE]-/.test(t.name))));
 const matching=t=>t.name===name&&t.ownership==='agent'&&t.profileId===profile;
 const live=()=>check(!fs.existsSync(p.join(p.dirname(dir),'cancel'))&&Date.now()<auth.expires,'派单已取消或确认过期。');
 const assertOwned=async (t,exclusive=false)=>{
  const s=await inspect();
  if(exclusive)check(!occupied(s,t.spaceId),'此账号出现其他页面，保留草稿。');
  check(s.some(v=>v.id===t.spaceId&&matching(v)),'EgoLite 空间归属已变，已停止。');
  const tabs=await t.tabs();
  check(tabs.length===1&&tabs[0].openedBy==='agent'&&tabs[0].label==='p1','EgoLite 页面已变化，保留现场。');
  return tabs[0];
 };
 if(action==='finish'){
  const entry=(await inspect()).find(matching);
  if(!entry)return {closed:false,absent:true};
  const t=await taskSpace(entry.id),tab=await assertOwned(t);
  check(new URL(tab.url).origin==='https://gemini.google.com'&&fs.existsSync(p.join(dir,'drive-receipt.json')),'保留用户页面或未确认的原单。');
  await t.finish({keep:[]});return {closed:true};
 }
 check(action==='send','未知窗口操作。');
 live();
 const before=await inspect();
 check(!before.some(v=>v.name===name)&&!occupied(before),'该账号已有页面或其他网页岗位在用，未新开、未发送。');
 check(!fs.existsSync(p.join(dir,'attempt.json')),'本单已操作过，不重发。');
 write(dir,'space-open.json',{at:new Date().toISOString(),job:a.job});
 const t=await taskSpace(name,{profileId:profile}),page=t.page('p1');
 try{
 await assertOwned(t);
 live();
 await page.goto('https://gemini.google.com/',{waitUntil:'domcontentloaded',timeout:30000});
 await validateHome(page);
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(e=>/^(任务|Tasks?|Work)$/i.test((e.getAttribute('aria-label')||e.innerText||'').trim())&&e.hasAttribute('aria-pressed'))&&document.querySelector('[contenteditable=true][role=textbox]')&&(Array.from(document.querySelectorAll('a[aria-label],button[aria-label]')).some(e=>/Google/i.test(e.getAttribute('aria-label')||'')&&(e.getAttribute('aria-label')||'').includes('@'))||Array.from(document.querySelectorAll('a,button')).some(e=>/^(登录|Sign in)$/i.test((e.innerText||'').trim()))),undefined,{timeout:45000});
 const local=p.dirname(p.dirname(p.dirname(dir))),key='web-'+slot+'.json';
 const identity=read(local,key),binding=JSON.parse(identity);
 const confirmOrder=()=>{
  check(read(local,key)===identity&&read(dir,'ego-authorization.json')===grantText&&
   read(dir,'director-order.json')===orderText&&read(dir,'instruction.txt')===msg,'原单、授权或账号已有变动，未发送。');
  live();
 };
 async function status(exclusive=false){
  live();
  await assertOwned(t,exclusive);
  await validateHome(page);
  const v=await page.evaluate(()=>{
   const vis=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;
   const account=Array.from(document.querySelectorAll('a[aria-label],button[aria-label]')).map(e=>e.getAttribute('aria-label')).find(s=>/Google/i.test(s)&&s.includes('@'))?.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/)?.[0]?.toLowerCase();
   const buttons=Array.from(document.querySelectorAll('button')).filter(vis).map(e=>({text:(e.getAttribute('aria-label')||e.innerText||'').trim(),pressed:e.getAttribute('aria-pressed'),enabled:!e.disabled&&e.getAttribute('aria-disabled')!=='true'}));
   const editors=Array.from(document.querySelectorAll('[contenteditable=true][role=textbox]')).filter(vis);
   const warnings=Array.from(document.querySelectorAll('[role=dialog],[role=alertdialog],[role=alert],.error-message,iframe[src*="recaptcha"]')).filter(vis);
   const error=warnings.some(e=>e.matches('[role=dialog],[role=alertdialog],iframe')||/异常活动|上限|额度|请登录|登录以|付费|付款|积分|授权|验证|限制|verify|usage limit|credit|captcha|sign in|access denied|unusual activity/i.test(e.innerText||''));
   return {account,error,editor:editors.length===1?editors[0].innerText:null,
    tasks:buttons.filter(e=>/^(任务|Tasks?|Work)$/i.test(e.text)&&e.pressed!==null),
    models:buttons.filter(e=>/打开模式选择器|Open mode (picker|selector)|current mode/i.test(e.text)).map(e=>e.text),
    send:buttons.filter(e=>/^(发送|发送消息|Send|Send message|Submit)$/i.test(e.text)&&e.enabled).map(e=>e.text)};
  });
  check(binding.slot===slot&&binding.profile===profile&&v.account&&digest(binding.salt+v.account)===binding.digest,'登录与指定 Gemini 账号不一致，未发送。');
  check(!v.error&&v.editor!==null&&v.tasks.length===1&&v.tasks[0].enabled&&modeText.test(v.tasks[0].text),'任务页需要人工确认或不可用，已停止。');
  return v;
 }
 let v=await status();
 check(!v.editor.trim(),'页面内有草稿，未覆盖。');
 if(v.tasks[0].pressed==='false'){
  await page.click('loc=role:button[name="'+v.tasks[0].text+'"]',{label:'选择 Gemini 任务模式'});
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('button[aria-pressed=true]')).some(e=>/^(任务|Tasks?|Work)$/i.test((e.getAttribute('aria-label')||e.innerText||'').trim())),undefined,{timeout:10000});
  v=await status();
 }
 check(v.tasks[0].pressed==='true'&&!v.editor.trim()&&v.models.length===1,'未确认任务模式或模型，未发送。');
 const model=v.models[0].match(/\b(?:Hydrogen|Neon)\b(?: (?:高|中|低|High|Low|Medium))?/i)?.[0];
 check(model,'模型无法核实，未发送。');
 await page.fill('loc=css:'+textField,msg);
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('button[aria-label]')).some(e=>/^(发送|发送消息|Send|Send message|Submit)$/i.test((e.getAttribute('aria-label')||'').trim())&&!e.disabled),undefined,{timeout:10000});
 const ready=s=>s.tasks[0].pressed==='true'&&s.models.length===1&&s.models[0]===v.models[0]&&
  normalize(s.editor)===normalize(msg)&&s.send.length===1&&sendText.test(s.send[0]);
 const draft=await status();
 check(ready(draft),'网页内容或模式发生变化，未提交。');
 const stable=s=>{
  check(ready(s)&&s.send[0]===draft.send[0],'网页内容或模式发生变化，未提交。');
  confirmOrder();
  return s;
 };
 stable(await status(true));
 write(dir,'attempt.json',{job:a.job,at:new Date().toISOString(),target:a.target,channel:'web-task',model,count:1,hash:digest(msg)});
 // The attempt must remain durable even if the final snapshot blocks the click.
 const last=stable(await status(true));
 await page.click('loc=css:button[aria-label="'+last.send[0]+'"]',{label:'提交这一份网页任务'});
 write(dir,'clicked.json',{at:new Date().toISOString(),submittedOnce:true});
 return {sent:true,model};
 }catch(err){
  // Clean up our own blank space only if nothing was ever submitted (no attempt.json).
  if(!fs.existsSync(p.join(dir,'attempt.json'))){
   try{await t.finish({keep:[]})}catch{}
  }
  throw err;
 }
}
export async function main(dir,action,api){
 try{console.log('TEAM_STUDIO_RESULT '+JSON.stringify(await operate(dir,action,api)))}
 catch(e){
  const reason=typeof e?.message==='string'&&/^[\u4e00-\u9fa5。，、A-Za-z ]{5,85}$/.test(e.message)&&/[\u4e00-\u9fa5]/.test(e.message)?e.message:'网页状态无法确认。请核对原单，不会重发。';
  console.log('TEAM_STUDIO_RESULT '+JSON.stringify({reason}));
 }
}

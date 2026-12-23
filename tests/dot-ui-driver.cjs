'use strict';
// Use the generated view handler with an in-memory dialog driver and the
// same real project service and command as the process tests. No browser.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const {serve}=require('../app/server/dot-review'),{ask}=require('../app/server/dot.cjs');
const html=fs.readFileSync(path.join(__dirname,'../app/server/studio.html'),'utf8');
const source=html.slice(html.indexOf('function makeDotHandoff('),html.indexOf('const desk=(()=>'));
module.exports=async function exercise(id,test){
  const host=serve();
  let timer=0,text='',fields={},selected,job=id,opened,hold=false,release,last;
  const pending=new Map(),events={},log=[];
  const handlers={
    setTimeout(fn,ms){pending.set(++timer,{fn,ms});return timer},
    clearTimeout(t){pending.delete(t)},
    window:{addEventListener(event,fn){events[event]=fn},getSelection(){return {removeAllRanges(){},addRange(r){selected=r.value}}}},
    document:{hidden:false,createRange(){return {selectNodeContents(x){this.value=x}}}}
  };
  const build=vm.runInNewContext(source+'\nmakeDotHandoff',handlers);
  const dock={open:false,querySelector:key=>fields[key],addEventListener(event,fn){events[event]=fn}};
  const options={
    enabled:true,dock,current:()=>job,names:{succeeded:'完成'},
    inspect:async which=>{opened=which},
    call:async(name,args)=>{
      assert.equal(name,'dot_review');log.push(args.command);
      const result=host.panel(args);
      if(args.command==='grant'){
        last=result;
        if(hold)await new Promise(resolve=>{release=resolve});
      }
      return result;
    },
    btn:(key,label)=>'<button data-desk="'+key+'">'+label+'</button>',
    fieldView:(label,value)=>'<b>'+label+'</b><pre>'+value+'</pre>',
    modal:(title,body)=>{
      text=title+'\n'+body;dock.open=true;fields={};
      for(const m of body.matchAll(/id="(dot\w+)"/g))fields['#'+m[1]]={
        checked:false,textContent:'',innerHTML:'',setAttribute(){},focus(){},
        querySelector(){return (body.match(/id="dotInvitation".+?<pre>([^<]+)<\/pre>/)||[])[1]}
      };
    }
  };
  const quit=()=>{dock.open=false;events.close()};
  const jobView={id,projectJob:true,project:{}};
  test(!build({...options,enabled:false}).entry(jobView),'no invitation in unsupported host');
  const app=build(options),press=op=>app.click('dot-'+op);
  try{
    test(html.includes('dot.entry(j)')&&html.includes("op.startsWith('dot-')")&&html.includes('window.__studioReview===true'),'panel wired to real hook');
    test(!app.entry({id})&&app.entry(jobView).includes('与 Dot 交接'),'project-only command');
    await press('preview');
    test(log.join(',')==='preview'&&text.includes('预览项目摘要')&&fields['#dotAllow'].checked===false,'preview is not authorization');
    test(!/Private|\.js|[a-z]:[\\/]/i.test(text),'preview contains no project, actor, file or local path');
    await press('grant');
    const first=last.view;
    test(text.includes('只读')&&!text.includes('待审建议')&&last.card.queue[0].proposal===null,'default grant read-only');
    await press('select');test(selected.includes(first)&&!selected.includes(id),'copy selection exposes reference, never original ID');
    await ask(['read',first]);
    const tick=Array.from(pending.values()).find(x=>x.ms===5000);
    await tick.fn();
    test(fields['#dotStatus'].textContent.includes('本机工具已请求读取')&&!fields['#dotAction'].innerHTML,'request does not indicate acceptance');
    await press('take');test(!opened&&!log.includes('take'),'no take before advice');
    await press('revoke');
    test(text.includes('已撤销交接')&&log.at(-1)==='revoke','explicit revocation read back');
    await assert.rejects(ask(['read',first]));quit();
    await press('preview');fields['#dotAllow'].checked=true;
    await press('grant');
    const board=await ask(['read',last.view]);
    test(board.queue[0].proposal==='review_result'&&last.view!==first,'scope and permission renewed');
    await ask(['suggest',last.view,String(board.revision),'Q01','review_result']);
    await press('status');
    test(fields['#dotAction'].innerHTML.includes('确认接手')&&fields['#dotStatus'].textContent.includes('复核已交付')&&!opened,'one suggested action, owner still in control');
    await press('take');
    test(opened===id&&log.at(-1)==='take','take navigates to selected original only');
    quit();opened=null;
    await press('preview');await press('grant');
    const closed=last.view;
    quit();
    await assert.rejects(ask(['read',closed]));
    test(log.at(-1)==='revoke','closing modal revokes');
    await press('preview');hold=true;
    const wait=press('grant');
    quit();release();await wait;
    await assert.rejects(ask(['read',last.view]));
    test(log.at(-1)==='revoke'&&!dock.open,'closing while grant is in-flight revokes its late success');
    hold=false;
    await press('preview');await press('grant');events.pagehide();
    test(log.at(-1)==='revoke'&&!opened,'page teardown requests revocation');
    quit();
    await press('preview');await press('grant');
    const due=Array.from(pending.values()).find(x=>x.ms>299000);
    due.fn();
    test(text.includes('交接已停止')&&!text.includes(last.view)&&!opened,'expired invitation no longer shown');
    quit();
    test(!pending.size||[...pending.values()].every(t=>t===tick),'no pending work after close');
  }finally{host.close()}
};

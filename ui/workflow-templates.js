// Shared store and revision control belong to the original Studio editor.
// This view can only append recipes; choosing one never dispatches or grants.
function mountRecipes(container,{catalog,current,choose,changed,saved}){
  const ui=s=>container.querySelector(s);
  container.innerHTML=
    '<summary>团队流程模板 <span id="wfTemplateState"></span></summary>'+
    '<p>下次只填新目标。保留岗位、顺序、能力偏好和资源类型，不复用目标、文件、结果、账号或许可。</p>'+
    '<div class="wf-library"><label>本机模板<select id="wfTemplates" aria-label="本机模板"></select></label>'+
    '<button type="button" class="ds-secondary" id="wfUse">使用模板</button>'+
    '<button type="button" class="ds-secondary" id="wfBlank" hidden>改用空白流程</button></div>'+
    '<div class="wf-library"><label>新模板名称<input id="wfTemplateName" type="text" maxlength="48" placeholder="例：短片与配乐"></label>'+
    '<button type="button" class="ds-primary" id="wfSave">保存当前分工</button>'+
    '<button type="button" class="ds-secondary" id="wfCopy">另存所选副本</button></div>'+
    '<details><summary>粘贴或复制模板</summary><p>只接受工作流模板 v1。先核对内容，再导入；不会自动执行。</p>'+
    '<textarea id="wfTemplateJson" aria-label="模板 JSON" maxlength="40000" rows="5" spellcheck="false"></textarea>'+
    '<div class="wf-library"><button type="button" class="ds-secondary" id="wfExport">查看所选 JSON</button>'+
    '<button type="button" class="ds-secondary" id="wfImport">导入新模板</button></div></details>'+
    '<p id="wfRecipeMessage" role="status" aria-live="polite"></p>';
  const list=ui('#wfTemplates'),name=ui('#wfTemplateName'),data=ui('#wfTemplateJson');
  const label=ui('#wfTemplateState'),use=ui('#wfUse'),copy=ui('#wfCopy'),saveAs=ui('#wfSave');
  const input=ui('#wfImport'),output=ui('#wfExport'),blank=ui('#wfBlank'),note=ui('#wfRecipeMessage');
  let busy=false,active=null;
  function say(text,bad=false){note.textContent=text;note.classList.toggle('wf-error',bad)}
  function sync(){
    const row=!!list.value;
    use.disabled=busy||!row;copy.disabled=busy||!row;output.disabled=busy||!row;
    saveAs.disabled=busy||!current()||changed();input.disabled=busy;blank.hidden=!active;
    label.textContent=active?'· '+active.name:'· '+catalog.list().length;
  }
  function refresh(select=list.value){
    const rows=catalog.list();
    list.replaceChildren();
    const option=(value,text)=>{const o=document.createElement('option');o.value=value;o.textContent=text;list.append(o)};
    if(!rows.length)option('','尚未保存模板');
    for(const row of rows)option(row.name,row.name+' · '+workflowCore.kinds[row.kind]+' · '+row.slots.length+' 步');
    if(rows.some(x=>x.name===select))list.value=select;
    sync();
  }
  const selected=()=>{
    const row=catalog.list().find(x=>x.name===list.value);
    if(!row)throw Error('请选择已保存的模板。');
    return workflowCore.template(row);
  };
  function set(row){
    if(changed()){say('先应用或放弃当前步骤的修改。',true);return}
    active=row;choose(row);sync();say(row?'已载入分工。输入新目标，再生成预览。':'已改用空白流程。');
  }
  async function append(build){
    if(busy)return;
    busy=true;sync();
    try{
      const x=workflowCore.template(build());
      await catalog.append(x);refresh(x.name);saved();
      name.value='';data.value='';say('已保存「'+x.name+'」，没有启动任务。');
    }catch(e){say(e.message||'模板保存未确认，请核对本机记录。',true)}
    finally{busy=false;sync()}
  }
  list.onchange=()=>{say('');sync()};
  use.onclick=()=>{try{set(selected())}catch(e){say(e.message,true)}};
  blank.onclick=()=>set(null);
  saveAs.onclick=()=>append(()=>workflowCore.toTemplate(current(),name.value.trim()));
  copy.onclick=()=>append(()=>({...selected(),name:name.value.trim()}));
  output.onclick=()=>{try{data.value=JSON.stringify(selected(),null,2);data.focus();data.select();say('已选中模板内容，按 Ctrl+C 复制。')}catch(e){say(e.message,true)}};
  input.onclick=()=>append(()=>{
    if(data.value.length>40000)throw Error('模板过大。');
    let row;try{row=JSON.parse(data.value.replace(/^\uFEFF/,''))}catch{throw Error('请粘贴有效的工作流模板 JSON。')}
    const safe=workflowCore.template(row);
    return name.value.trim()?{...safe,name:name.value.trim()}:safe;
  });
  refresh();
  return {refresh,sync,forget(){active=null;sync()},get:()=>active,
    restore(row){
      active=row&&catalog.list().some(v=>JSON.stringify(workflowCore.template(v))===JSON.stringify(row))?row:null;
      sync();
    }};
}

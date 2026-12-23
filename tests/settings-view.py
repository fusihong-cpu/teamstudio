"""Isolated, real desktop-renderer journey. Run serially with other UI tests."""
from http.server import HTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
import importlib.util,json,re,sys,tempfile,time,traceback

HERE=Path(__file__).resolve().parent
SPEC=importlib.util.spec_from_file_location('settings_host',HERE/'settings-host.py')
host=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(host)
E=HERE.parent/'evidence'
ALLOW={'load_studio','list_team_runs','save_studio','local_model_status','workflow_trial','team_status','team_trace'}
def exercise(browser,home,fixture):
    checks=[];rpc=[];unknown=[];errors=[];images={}
    store=home/'TeamStudioLocal'
    def ok(label,condition):
        assert condition,label
        checks.append(label)
    def state():return json.loads((store/'studio-v41.json').read_text('utf8'))
    def empty():return all(not (store/n).exists() for n in ['studio-v41.json','studio.json'])
    def until(fn,page,seconds=8):
        end=time.monotonic()+seconds
        while time.monotonic()<end:
            page.wait_for_timeout(40)
            if fn():return
        raise AssertionError('state did not settle')
    with host.child('local.js',home) as proc:
        url=proc.stdout.readline().decode().strip()
        assert re.fullmatch(r'http://127[.]0[.]0[.]1:\d+/studio/[0-9a-f]{64}',url)
        origin='http://'+urlsplit(url).netloc
        page=browser.new_page(viewport={'width':1350,'height':990},device_scale_factor=1,accept_downloads=False)
        page.set_default_timeout(7000)
        q=page.locator
        click=lambda s:q(s).first.click()
        text=lambda s:q(s).first.inner_text()
        value=lambda s:q(s).first.input_value()
        nav=lambda key:click('.ds-nav[data-desk='+key+']')
        pick=lambda f,v:q('#'+f).select_option(v)
        shot=lambda n:E/('settings-'+n+'.png')
        def screen(name):
            page.screenshot(path=str(shot(name)),full_page=True,animations='disabled')
            images[name]=host.sha(shot(name))
        def route(r):
            req=r.request
            if req.url==url and req.method=='GET':r.continue_();return
            if req.url==origin+'/rpc' and req.method=='POST':
                body=req.post_data_json
                if body.get('name') in ALLOW:
                    if body['name']=='local_model_status':
                        assert set(body['arguments'])=={'action','revision','request'}
                    if body['name']=='workflow_trial':
                        assert not body['arguments']['example'] and body['arguments']['project']==''
                    rpc.append(body['name']);r.continue_();return
            unknown.append(req.resource_type);r.abort()
        def save(n):
            click('#setSave')
            q('#setStatus').filter(has_text='已保存并回读配置版本 '+str(n)).wait_for()
            ok('设置修订 '+str(n)+' 已落盘且表单干净',state()['revision']==n and q('#setSave').is_disabled())
        def job_done():
            paths=list(store.rglob('status.json'))
            if len(paths)!=1:return False
            job=json.loads(paths[0].read_text('utf8'))['job']
            return job['status'] not in ('queued','running')
        page.route('**/*',route)
        page.on('pageerror',lambda e:errors.append(type(e).__name__+': '+re.sub(r'http[^ ]*','[local]',str(e))[:80]))
        try:
            page.goto(url)
            q('.ds-welcome').wait_for()
            nav('settings')
            ok('统一设置入口包含五个有效分区',q('#deskSettings .set-section').count()>=5 and q('#setSave').is_disabled())
            ok('首次启动无个人登记和自动连接','0 个登记节点' in text('#setVersion') and not fixture.history and empty())
            pick('setMode','parallel');pick('setPolicy','local')
            ok('本机限制切回兼容模式',value('#setMode')=='auto' and q('#setMode option[value=parallel]').is_disabled())
            pick('setMode','sequence');pick('setRetries','2');pick('setFallback','no')
            q('#setUse').check();pick('setEngine','lmstudio')
            q('#setLabel').fill('合成本机模型')
            q('#setOrigin').fill('https://example.invalid:4455')
            click('#setSave')
            ok('非法连接在表单中被拒，没有落盘或发起请求',empty() and 'save_studio' not in rpc and not unknown)
            q('#setOrigin').fill('http://127.0.0.1:'+str(fixture.server_port))
            ok('未保存前不能请求目录',q('#setInventory').is_disabled())
            save(1)
            data=state()['data']
            ok('首次保存不夹带演示岗位或模型',not data['nodes'] and not any(r['node'] for t in data['teams'] for s in t['stages'] for r in s['roles']) and not fixture.history)
            click('#setInventory');q('#setModelPick').wait_for()
            ok('目录单次读取，不自动选择或测试',fixture.history==['/api/v1/models'] and not value('#setModel') and q('#setSample').is_disabled())
            pick('setAvailable','trial-7b')
            ok('明确选择目录项后仍须保存',value('#setModel')=='trial-7b' and q('#setSample').is_disabled())
            save(2)
            click('#setSample')
            q('#setLocalState').filter(has_text='固定短回复已核对').wait_for()
            ok('测试只发一个固定短句，显示接口、目录、加载和结果',fixture.history==['/api/v1/models']*2+['/v1/chat/completions'] and '已加载' in text('#setLocalState'))
            click('#setExport')
            portable=json.loads(value('#setJson'))
            ok('迁移只包含可重用默认，不含账号、主机或连接',set(portable)=={'version','workflow'} and portable['workflow']==state()['data']['settings']['workflow'])
            q('#setJson').fill(json.dumps({**portable,'local':data['settings']['local']}))
            click('#setImport')
            ok('含连接的伪迁移文件被拒','无法载入' in text('#setStatus') and q('#setSave').is_disabled())
            q('#setJson').fill('')
            screen('desktop')
            for width in (1190,990,820,720,560,460,390,350,320):
                page.set_viewport_size({'width':width,'height':870})
                ok(str(width)+'px 配置表单无文档溢出',page.evaluate('document.documentElement.scrollWidth<=innerWidth && document.querySelector("#deskSettings").scrollWidth<=innerWidth'))
                if width==390:screen('narrow')
            page.emulate_media(forced_colors='active',reduced_motion='reduce')
            q('#setPolicy').focus()
            ok('高对比键盘焦点可见',q('#setPolicy').evaluate("e=>e===document.activeElement&&getComputedStyle(e).outlineStyle!=='none'"))
            page.emulate_media(forced_colors='none',reduced_motion='no-preference')
            page.set_viewport_size({'width':1350,'height':990})
            nav('workflow');q('#workflowGoal').wait_for()
            local=lambda:value('#wfPolicy')=='local' and '顺序接力' in text('#wfMode')
            ok('新工作流读取已存本机顺序默认值',local())
            click('#wfCode');click('#wfExit')
            ok('离开示例不留下示例文本或放宽边界',local() and not value('#workflowGoal'))
            pick('wfPolicy','review');click('#wfMode');click('#wfOpt-parallel')
            nav('settings');pick('setRetries','1');save(3)
            nav('workflow')
            ok('显式空目标保持单次设置','并行协作' in text('#wfMode') and value('#wfPolicy')=='review')
            click('#wfDefaults');ok('重新采用本机默认值',local())
            nav('settings');click('#deskSettings [data-desk=models]')
            click('[data-do=addnode]');q('#form [name=adapter]').select_option('codebuddy')
            ok('按已知固定类型登记节点',value('#form [name=name]')=='WorkBuddy')
            q('#form [name=name]').fill('本机候选')
            click('#form [data-apply]')
            until(lambda:state()['revision']==4 and '已存入本机' in text('.savetop'),page)
            d=state()['data']
            ok('保存固定入口不绑定岗位，不误调模型',[n['id'] for n in d['nodes']]==['codebuddy'] and not d['teams'][0]['stages'][0]['roles'][0]['node'] and len(fixture.history)==3)
            click('main .toHub');nav('workflow')
            q('#workflowGoal').fill('核对合成签收说明');click('#wfGenerate')
            for name,slot in {'persona':'planner','skill':'evidence','mcp':'bridge','knowledge':'receipt'}.items():
                q('select[data-resource='+name+']').select_option(slot)
            click('#wfApply');click('#wfTemplatesBox>summary')
            q('#wfTemplateName').fill('本机交接核查')
            click('#wfSave');q('#wfRecipeMessage').filter(has_text='已保存').wait_for()
            recipe=state()['data']['workflowTemplates'][0]
            ok('模板保存岗位选择但不带上次目标',recipe['slots'][0]['resources']['mcp']=='bridge' and '核对合成签收说明' not in json.dumps(recipe,ensure_ascii=False))
            click('#wfUse')
            ok('模板留空新目标且不自动派单',not value('#workflowGoal') and 'workflow_trial' not in rpc)
            click('#wfBlank')
            ok('空白流程恢复默认',local())
            click('#wfUse')
            q('#workflowGoal').fill('重新核对另一份合成说明');click('#wfGenerate')
            ok('新目标可编辑，岗位四类资源按逻辑重绑',value('#wfTask').startswith('重新核对') and all(value('select[data-resource='+n+']') for n in ('persona','skill','mcp','knowledge')))
            screen('template')
            click('#wfTrial')
            until(job_done,page,16)
            job=json.loads(next(store.rglob('status.json')).read_text('utf8'))['job']
            ok('实际试跑：单次签收、四类资源，未调用本地模型',job['status']=='succeeded' and len(job['stages'][0]['roles'][0]['monitor']['resources'])==4 and rpc.count('workflow_trial')==1 and len(fixture.history)==3)
            page.reload();q('.ds-nav[data-desk=settings]').wait_for()
            nav('settings')
            ok('重载后保留设置，不保留连接成功状态',value('#setModel')=='trial-7b' and value('#setRetries')=='1' and '尚未检查' in text('#setLocalState') and len(fixture.history)==3)
            ok('仅批准的本地 RPC，未发生浏览器异常',not unknown and not errors and not set(rpc)-ALLOW)
        except BaseException:
            print('checks',len(checks),checks[-2:],'errors',errors[:2],'request-kind',unknown[:2],'rpc',rpc[-6:])
            raise
        finally:page.close()
    return {'checks':checks,'passed':len(checks),'external':0,'screenshots':images,'rpc':sorted(set(rpc)),
            'fixtureCalls':len(fixture.history),'sha256':host.sha(host.SERVER/'studio.html')}
def main():
    from playwright.sync_api import sync_playwright
    with tempfile.TemporaryDirectory(prefix='ts-settings-') as directory,HTTPServer(('127.0.0.1',0),host.Fixture) as mock:
        mock.history=[]
        thread=Thread(target=mock.serve_forever,daemon=True);thread.start()
        try:
            with sync_playwright() as pw:
                browser=pw.chromium.launch(channel='chrome',headless=True,args=['--disable-background-networking','--no-first-run'])
                try:report=exercise(browser,Path(directory),mock)
                finally:browser.close()
        finally:mock.shutdown();thread.join(2)
    (E/'settings-view.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf8')
    print('PASS',report['passed'],'isolated browser settings assertions',report['sha256'][:12])
if __name__=='__main__':
    try:main()
    except BaseException:
        print(re.sub(r'http[^\s\x1b]*','[local]',traceback.format_exc())[-1400:])
        sys.exit(1)

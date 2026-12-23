"""Exercise the actual preview page and loopback transport, isolated from real data."""
from pathlib import Path
import hashlib,json,os,re,subprocess as sp,sys,tempfile,traceback
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
E=ROOT/'evidence'
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def fixture(d):
    nodes=[dict(id=s,name=s,note='',models=[]) for s in ('codebuddy','doubao','codex_main','gemini_web1')]
    actor=dict(id='actor',name='开发岗',node='codebuddy',task='',model='',access='只读')
    team=dict(id='team',name='测试团队',goal='本机验收',stages=[dict(id='s1',name='开发',roles=[actor])])
    data=dict(version=1,active='team',teams=[team],nodes=nodes)
    (d/'TeamStudioLocal').mkdir()
    (d/'TeamStudioLocal/studio.json').write_text(json.dumps(dict(revision=1,data=data),ensure_ascii=False),'utf8')
def snapshot(d):return {str(f.relative_to(d)):sha(f) for f in d.rglob('*') if f.is_file()}
def local_env(d):
    env={k:os.environ[k] for k in ('SystemRoot','WINDIR','COMSPEC','PATHEXT','PATH','TMP','TEMP') if k in os.environ}
    env.update({k:str(d) for k in ('STUDIO_STORAGE_ROOT','APPDATA','LOCALAPPDATA','USERPROFILE','HOME')})
    env.update(STUDIO_TEST_NO_OPEN='1',TEAMSTUDIO_DESKTOP='1')
    return env
def check_case(browser,folder,registered):
    if registered:fixture(folder)
    before=snapshot(folder)
    proc=sp.Popen(['node',str(ROOT/'app/server/local.js')],cwd=ROOT,env=local_env(folder),
            stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.PIPE,creationflags=sp.CREATE_NO_WINDOW)
    checks=[];bad=[];errors=[];rpc=[];shots={}
    def ok(label,flag=True):
        if not flag:raise AssertionError(label)
        checks.append(label)
    try:
        url=proc.stdout.readline().decode().strip()
        assert re.fullmatch(r'http://127[.]0[.]0[.]1:\d+/studio/[0-9a-f]{64}',url),'endpoint'
        origin='http://'+urlsplit(url).netloc
        page=browser.new_page(viewport=dict(width=1440,height=1024),device_scale_factor=1)
        page.set_default_timeout(4400)
        def route(r):
            req=r.request
            if req.url==url and req.method=='GET':r.continue_();return
            if req.url==origin+'/rpc' and req.method=='POST':
                name=req.post_data_json.get('name')
                if name in ('load_studio','list_team_runs','list_projects') and not req.post_data_json.get('arguments'):
                    rpc.append(name);r.continue_();return
            bad.append('unexpected request');r.abort()
        page.route('**/*',route)
        page.on('pageerror',lambda err:errors.append(type(err).__name__+': '+re.sub(r'http[^ ]*','[local]',str(err))[:95]))
        page.goto(url)
        q=page.locator
        click=lambda s:q(s).first.click()
        text=lambda s:q(s).inner_text()
        def shot(name,full=False):
            path=E/('workflow-'+name+'.png')
            page.screenshot(path=str(path),full_page=full,animations='disabled')
            shots[name]=sha(path)
        q('.ds-welcome h1:text("从一个目标开始")').wait_for()
        ok('初始运行台无待发任务',not q('[data-desk=commit]').count())
        click('.ds-nav[data-desk=workflow]' if registered else '.wf-welcome [data-desk=workflow]')
        goal=q('#workflowGoal')
        goal.wait_for()
        ok('工作流入口不展示真实运行按钮',not q('.ds-top [data-do=dispatch]').is_visible() and not q('.ds-layout').is_visible())
        if registered:
            click('#wfGuide>summary')
            ok('11 类工具与状态边界',q('#wfGuide details').count()==11 and '暂不可用' in text('[data-capability=muse_bridge] summary'))
            click('[data-capability=gemini_web] summary')
            ok('Gemini 多模态和检索分别可查','分析已选' in text('[data-capability=gemini_web]') and '检索' in text('[data-capability=gemini_web]'))
            click('#wfGuide>summary')
            goal.fill('写一份核对清单');click('#wfGenerate')
            ok('当前登记只作候选',q('#wfAgent').input_value()=='codebuddy' and '候选' in text('#wfDetail'))
            ok('未自动读取项目','list_projects' not in rpc)
            click('#wfRead');q('#wfStatus:text("尚未登记代码项目")').wait_for()
            ok('只在显式动作后读取项目',rpc.count('list_projects')==1)
            goal.fill('修改代码并验收');click('#wfGenerate');click('#wfCheck summary')
            ok('缺登记范围阻断写回','没有文件写权' in text('#wfCheck'))
            goal.fill('整理链接 https://example.invalid/data');click('#wfGenerate')
            click('#wfMode');click('#wfOpt-review')
            ok('手动选模式保留目标且清除陈旧计划',goal.input_value().endswith('/data') and not q('#wfPreview').is_visible())
            click('#wfGenerate')
            ok('不同资源复核',q('[data-step=review]').is_visible() and 'Codex' in text('[data-step=review]'))
        else:
            goal.fill('整理公开资料');click('#wfGenerate')
            ok('空配置不将预置节点视为已接入',q('#wfAgent').input_value()=='owner')
            goal.fill('');goal.press('/')
            ok('起始斜杠打开菜单',q('#wfModes').is_visible() and q('#wfMode').get_attribute('aria-expanded')=='true')
            ok('四种模式有读屏名称',page.get_by_role('listbox',name='推进方式').get_by_role('option').count()==4)
            goal.press('ArrowUp')
            ok('向上环绕',goal.get_attribute('aria-activedescendant')=='wfOpt-review')
            goal.press('ArrowDown');goal.press('ArrowDown')
            shot('slash')
            goal.press('Enter')
            ok('模式选择只消费单独的斜杠','顺序接力' in text('#wfMode') and goal.input_value()=='' and not q('#wfModes').is_visible() and not q('#wfPreview').is_visible())
            goal.press('/');goal.press('Escape')
            ok('Esc 保留斜杠',goal.input_value()=='/' and not q('#wfModes').is_visible())
            goal.press_sequentially('workspace/src/a.js')
            ok('绝对路径保留',goal.input_value()=='/workspace/src/a.js' and not q('#wfModes').is_visible())
            goal.fill('https://example.invalid/');goal.press('/');goal.press('Enter')
            ok('URL 与普通回车不拦截',goal.input_value().endswith('//\n') and not q('#wfModes').is_visible())
            goal.evaluate("""el=>{el.value='/';el.dispatchEvent(new CompositionEvent('compositionstart'));
              el.dispatchEvent(new InputEvent('input',{data:'/',inputType:'insertText',isComposing:true,bubbles:true}));
              el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));
              el.dispatchEvent(new CompositionEvent('compositionend'))}""")
            ok('中文输入法合成不弹菜单',not q('#wfModes').is_visible() and '顺序接力' in text('#wfMode'))
            goal.fill('显示清单');click('#wfMode');click('#wfOpt-parallel')
            ok('鼠标选择并行','并行协作' in text('#wfMode') and goal.input_value()=='显示清单')
            click('#wfMode');goal.press('Tab')
            ok('Tab 离开时关闭且不吞键',not q('#wfModes').is_visible() and not goal.evaluate('e=>document.activeElement===e'))
            q('#wfPolicy').select_option('local');click('#wfMode')
            ok('受限方式展示原因',q('#wfOpt-review').get_attribute('aria-disabled')=='true' and '仅限本机' in text('#wfOpt-parallel'))
            goal.press('ArrowDown');goal.press('ArrowDown')
            ok('跳过禁用项',goal.get_attribute('aria-activedescendant')=='wfOpt-auto')
            goal.press('Escape');click('#wfGenerate')
            ok('仅本机不显示启用的外部选项',q('#wfAgent option:not([disabled])').count()==1)
            click('#wfCode')
            ok('代码样例标记演示、两条独立写权',q('#wfDemo').is_visible() and '并行协作' in text('#wfSummary') and q('.wf-wave:has([data-step=write1]) button').count()==2)
            click('[data-step=write1]')
            ok('输入、验收、交接齐全',all(k in text('#wfDetail') for k in ('stage.js','验收','交接','SHA-256')))
            shot('wide',True)
            q('#wfTask').fill('只修复保存提示，不能编辑其它文件。');click('[data-step=write2]')
            ok('未应用的修改不会被切换步骤覆盖',q('#wfApply').is_visible() and '先应用' in text('#wfStatus'))
            click('#wfApply');click('[data-step=write2]');click('[data-step=write1]')
            ok('修改后重新核对并保留步骤',q('#wfTask').input_value().startswith('只修复保存提示'))
            q('#wfAgent').select_option('doubao');click('#wfApply');click('#wfCheck summary')
            ok('改派产生登记冲突，不能自授写权','登记分工不符' in text('#wfCheck') and '顺序接力' in text('#wfSummary'))
            click('#wfVideo')
            ok('四镜头视频和配乐分别推荐','Flow Music' in text('[data-step=music]') and 'Flow' in text('[data-step=shots]'))
            ok('共用浏览器不得同时抢占',q('.wf-wave:has([data-step=music]) [data-step=shots]').count()==0)
            click('[data-step=shots]');shot('video',True)
            ok('Flow 多镜头有操作边界','导演式多镜头生成' in text('#wfAction') and '限制' in text('#wfAction'))
            click('[data-step=music]')
            ok('配乐独立指向 Flow Music','原创纯器乐' in text('#wfAction') and '验收' in text('#wfAction'))
            click('#wfMode');click('#wfOpt-sequence');click('#wfGenerate')
            ok('工作流按选择重排','顺序接力' in text('#wfSummary'))
            for w in (1280,1024,850,721,660,520,410,390,350,320):
                page.set_viewport_size(dict(width=w,height=885))
                ok(str(w)+'px 无横向溢出',page.evaluate('document.documentElement.scrollWidth<=innerWidth && document.querySelector(".ds-top").scrollWidth<=innerWidth'))
                if w==390:shot('narrow',True)
            page.emulate_media(forced_colors='active')
            goal.fill('');goal.press('/');goal.press('ArrowDown')
            ok('高对比度焦点可见',q('#wfModes [aria-selected=true]').evaluate("e=>getComputedStyle(e).outlineStyle!=='none'"))
            goal.press('Escape');click('#wfExit')
            goal.fill('只在本机处理 <img src=x onerror="window.err=1">');click('#wfGenerate')
            ok('用户输入只作为文本',not q('#workflow img').count() and q('#wfTask').input_value().startswith('只在本机处理'))
            goal.fill('password=synthetic_fixture_not_real');click('#wfGenerate')
            ok('拒绝含凭据的目标',not q('#wfPreview').is_visible() and '密钥' in text('#wfStatus'))
            click('.ds-nav[data-desk=home]');q('.ds-welcome').wait_for()
            ok('返回运行台，窄屏导航可用',q('.ds-top').is_visible())
        ok('无浏览器脚本异常',not errors)
        ok('没有外部请求或写入 RPC',not bad and set(rpc)<={'load_studio','list_team_runs','list_projects'})
        page.close()
    except BaseException:
        print('passed before failure:',len(checks),'last check:',checks[-1:] or [],'errors:',errors,'rpc:',rpc[:5])
        raise
    finally:
        proc.stdin.close()
        try:proc.wait(timeout=4)
        except sp.TimeoutExpired:proc.terminate();proc.wait();raise
    ok('隔离数据逐字节未变',snapshot(folder)==before)
    return dict(registered=registered,passed=len(checks),checks=checks,rpc=rpc,shots=shots)
def main():
    data=dict(sha256=sha(ROOT/'app/server/studio.html'),cases=[],remote=0)
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=r'C:\Program Files\Google\Chrome\Application\chrome.exe',headless=True,
            args=['--disable-background-networking','--no-first-run'])
        try:
            for reg in (False,True):
                with tempfile.TemporaryDirectory(prefix='ts-wf-') as d:
                    data['cases'].append(check_case(browser,Path(d),reg))
        finally:browser.close()
    data['passed']=sum(c['passed'] for c in data['cases'])
    (E/'workflow-view.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),'utf8')
    print('PASS',data['passed'],data['sha256'][:10])
if __name__=='__main__':
    try:main()
    except BaseException:
        print(re.sub(r'http[^\s\x1b]*','[local]',traceback.format_exc())[-1780:])
        sys.exit(1)

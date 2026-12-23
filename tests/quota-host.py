"""Actual desktop service, nonce and stdio. All process replies and quota records are synthetic."""
from pathlib import Path
from contextlib import contextmanager
from threading import Thread
import concurrent.futures as cf, os,json,hashlib,runpy,re,subprocess as sp,shutil,tempfile,time
root=Path(__file__).resolve().parents[1]
runtime=runpy.run_path(str(root/'tests/settings-host.py'))
Local=runtime['Local']
sha=lambda f:hashlib.sha256(f.read_bytes()).hexdigest()
node=Path(shutil.which('node')).resolve(strict=True)
def now():return int(time.time()*1000)
def data(age=0,disabled=False):
 t=now()-age-30
 return dict(version=1,enabled=not disabled,generatedAt=t,tasks=[{'note':'SYNTHETIC_PII_MARKER'}],
     quotas=dict(providers=[dict(id='codex',error=False,account='SYNTHETIC_PII_MARKER',updatedAt=t,windows=[
         dict(minutes=300,remainingPercent=31,resetAt=t+290000),dict(minutes=10080,remainingPercent=79,resetAt=t+801000)])]))
@contextmanager
def service(home,enabled=True,isolated=False):
 assert home.resolve()==home and home.parent==Path(tempfile.gettempdir()).resolve()
 env=runtime['env'](home)
 if not isolated:
    del env['STUDIO_STORAGE_ROOT'];del env['STUDIO_TEST_NO_OPEN']
 env['TEAMSTUDIO_QUOTA']='win18' if enabled else 'none'
 env.update(TEMP=str(home),TMP=str(home))
 proc=sp.Popen([node,'--max-old-space-size=32',root/'app/server/local.js'],cwd=home,env=env,creationflags=sp.CREATE_NO_WINDOW,
               stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.PIPE)
 ctx={'proofs':[],'mode':'on','started':now()-3600000,'fail':False}
 def respond():
    try:
        for raw in proc.stdout:
            if not re.fullmatch(b'QV1 [a-f0-9]{32}\\r?\\n',raw):ctx['fail']=True;return
            after=len(ctx['proofs'])%2==1
            ctx['proofs'].append(raw)
            value='210 '+str(ctx['started'])
            mode=ctx['mode']
            if mode=='delay':time.sleep(.15)
            if mode=='stop':value='OFF'
            if mode=='err':value='UNKNOWN'
            if mode=='switch' and after:value='210 '+str(ctx['started']+1)
            if mode=='swap' and after:ctx['path'].write_text(json.dumps(data(disabled=True)),'utf8')
            proc.stdin.write(raw.strip()+b' '+value.encode()+b'\n');proc.stdin.flush()
    except BrokenPipeError:ctx['fail']=True
 try:
    conn=Local(proc);ctx['origin']=conn.origin
    thread=Thread(target=respond,daemon=True);thread.start();yield conn,ctx
 finally:
    proc.stdin.close()
    try:code=proc.wait(timeout=8)
    except sp.TimeoutExpired:proc.terminate();proc.wait();raise
    assert code==0 and not proc.stderr.read() and not ctx['fail']
def main():
 labels=[]
 def check(label,v):assert v,label;labels.append(label)
 with tempfile.TemporaryDirectory(prefix='ts-quota-host-') as td:
    home=Path(td).resolve()
    assert home.parent==Path(tempfile.gettempdir()).resolve()
    folder=home/'QuotaView WebView2';folder.mkdir()
    path=folder/'agent-view.json'
    path.write_text(json.dumps(data()),'utf8')
    with service(home,False) as (client,state):
        check('未声明原生支持时，无权访问',client.post('quota_view',{})[0]==403 and not state['proofs'])
    with service(home,True,True) as (client,state):
        check('隔离验收不能改读真实配置',client.call('quota_view')['state']=='unavailable' and not state['proofs'])
    with service(home) as (client,state):
        original=sha(path);state['path']=path
        check('真实入口仅附加本机许可位而非读数','window.__studioQuota=true' in client.html and 'SYNTHETIC_PII_MARKER' not in client.html and not state['proofs'])
        check('无效令牌不能查摘要',client.post('quota_view',{},True)[0]==403 and not state['proofs'])
        for arg in ['running','pid','path','file','startedAt','content','__proto__']:
            check('拒绝页面附加 '+arg,client.post('quota_view',{arg:True})[0]==403 and not state['proofs'])
        state['mode']='delay'
        with cf.ThreadPoolExecutor(2) as pool:pair=list(pool.map(lambda _:client.call('quota_view'),range(2)))
        check('两个同时发起的读取只核对一轮身份',pair[0]==pair[1] and len(state['proofs'])==2 and pair[0]['state']=='live')
        check('读数不含账号、待办、原始路径与凭据',all(s not in json.dumps(pair) for s in ('SYNTHETIC','account','tasks',str(home),client.nonce)) and pair[0]['dotTokens'] is None)
        check('不会覆盖 QuotaView 摘要或工作室状态',sha(path)==original and not (home/'TeamStudioLocal').exists())
        for mode,reason in [('switch','unknown_process'),('err','unknown_process'),('stop','offline')]:
            state['mode']=mode
            obj=client.call('quota_view')
            check(mode+' 时不沿用上轮值',obj['reason']==reason and not obj['rows'])
        state['mode']='swap'
        check('前后两次校验间关闭共享时清空',not client.call('quota_view')['rows'])
        state['mode']='on'
        check('关闭共享持续生效',client.call('quota_view')['reason']=='disabled')
        path.write_text(json.dumps(data(185000)),'utf8')
        check('过时 185 秒的摘要单独显示缓存',client.call('quota_view')['state']=='cached')
        path.write_text(json.dumps(data(905000)),'utf8')
        check('超过 15 分钟过期',client.call('quota_view')['reason']=='expired')
        path.write_text(json.dumps(data()),'utf8')
        check('重新取得授权文件后恢复',client.call('quota_view')['state']=='live')
        check('每次私管询问有独立编号',len(state['proofs'])==len(set(state['proofs'])))
    assert not (home/'TeamStudioLocal').exists()
    with runtime['child']('index.js',home) as peer:
        call=lambda method,params:runtime['read_stdio'](peer,method,params)['result']
        call('initialize',dict(protocolVersion='2025-06-18',capabilities={'extensions':{'io.modelcontextprotocol/ui':{'mimeTypes':['text/html;profile=mcp-app']}}},clientInfo={'name':'studio-qa','version':'1'}))
        peer.stdin.write(b'{"jsonrpc":"2.0","method":"notifications/initialized"}\n');peer.stdin.flush()
        check('真实 stdio MCP 没有额度工具','quota_view' not in [t['name'] for t in call('tools/list',{})['tools']])
        rejected=runtime['read_stdio'](peer,'tools/call',dict(name='quota_view',arguments={}))
        check('不能经 MCP 猜参数调用',rejected['error']['code']==-32602 and 'result' not in rejected)
 result={'passed':len(labels),'checks':labels,'outbound':0,'scope':'Temporary synthetic file, native attestation simulated, real isolated local service and stdio, no account.',
    'sources':{f:sha(root/f) for f in ('tests/quota-host.py','app/server/local.js','app/server/quota-view.js','app/server/quota-core.cjs')}}
 (root/'evidence/quota-host.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf8')
 print('PASS',len(labels),'quota host checks')
if __name__=='__main__':main()

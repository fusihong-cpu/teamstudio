"""Real UI transport and isolated stdio host. No browser, model or user data."""
from pathlib import Path
from http.server import BaseHTTPRequestHandler,HTTPServer
from http.client import HTTPConnection
from threading import Thread
import hashlib,json,os,re,subprocess as sp,tempfile,time,uuid
from contextlib import contextmanager

ROOT=Path(__file__).resolve().parents[1]
SERVER=ROOT/'app/server'
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def env(home):
    d={key:os.environ[key] for key in ('SystemRoot','WINDIR','COMSPEC','PATHEXT','TMP','TEMP','PATH') if key in os.environ}
    d.update({key:str(home) for key in ('LOCALAPPDATA','USERPROFILE','HOME','APPDATA','STUDIO_STORAGE_ROOT')})
    d.update(STUDIO_TEST_NO_OPEN='1',TEAMSTUDIO_DESKTOP='1')
    return d
@contextmanager
def child(name,home):
    process=sp.Popen(['node','--max-old-space-size=32',str(SERVER/name)],cwd=ROOT,env=env(home),
        stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.PIPE,creationflags=sp.CREATE_NO_WINDOW)
    try:yield process
    finally:
        process.stdin.close()
        try:process.wait(timeout=6)
        except sp.TimeoutExpired:process.terminate();process.wait();raise
        assert process.returncode==0
class Local:
    def __init__(self,process):
        self.process=process
        url=process.stdout.readline().decode().strip()
        m=re.fullmatch(r'http://127[.]0[.]0[.]1:(\d+)(/studio/[0-9a-f]{64})',url)
        assert m
        self.port=int(m[1]);self.origin='http://127.0.0.1:'+m[1]
        c=HTTPConnection('127.0.0.1',self.port,timeout=6)
        c.request('GET',m[2]);r=c.getresponse()
        assert r.status==200
        self.html=r.read().decode('utf8')
        self.nonce=re.search(r'window[.]__studioNonce="([0-9a-f]{64})"',self.html)[1]
        c.close()
    def post(self,name,args,wrong=False):
        c=HTTPConnection('127.0.0.1',self.port,timeout=10)
        headers={'Content-Type':'application/json','Origin':self.origin,'X-Studio-Nonce':'1'*64 if wrong else self.nonce}
        c.request('POST','/rpc',json.dumps(dict(name=name,arguments=args)).encode(),headers)
        r=c.getresponse();payload=json.loads(r.read());c.close()
        return r.status,payload
    def call(self,name,**args):
        status,payload=self.post(name,args)
        assert status==200 and not payload.get('isError'),name
        return payload['structuredContent']
    def trial(self,rev):
        goal='核对单条说明'
        inputs=dict(goal=goal,mode='auto',policy='review',kind='general',edits={})
        shape=dict(kind='general',mode='auto',goal=goal,policy='review',
                   steps=[dict(id='task1',role='text',node='owner',wave=1,task=goal,needs=[],writes=[],resources={})])
        result=self.call('workflow_trial',revision=rev,request=str(uuid.uuid4()),example=False,project='',input=inputs,outline=shape)
        rid=result['id']
        for _ in range(300):
            job=self.call('team_status',id=rid)
            if job['status'] not in ('queued','running'):return job
            time.sleep(.02)
        raise RuntimeError('checklist timeout')
class Fixture(BaseHTTPRequestHandler):
    def send(self,data):
        self.server.history.append(self.path)
        raw=json.dumps(data).encode('utf8')
        self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(raw)));self.end_headers()
        self.wfile.write(raw)
    def do_GET(self):
        assert self.path=='/api/v1/models'
        self.send(dict(models=[dict(key='trial-7b',type='llm',size_bytes=1160000,loaded_instances=[dict(id='trial-live')])]))
    def do_POST(self):
        assert self.path=='/v1/chat/completions'
        data=json.loads(self.rfile.read(int(self.headers['content-length'])))
        assert data['model']=='trial-live' and data['messages']==[dict(role='user',content='Reply with exactly READY. No other text.')]
        self.send(dict(model='trial-live',choices=[dict(finish_reason='stop',message=dict(role='assistant',content='READY'))]))
    def log_message(self,*args):pass
def read_stdio(proc,method,params):
    x=dict(jsonrpc='2.0',id=1,method=method,params=params)
    proc.stdin.write((json.dumps(x)+'\n').encode());proc.stdin.flush()
    out=json.loads(proc.stdout.readline());assert out['id']==1
    return out
def test(home,fixture):
    checks=[]
    def ok(name,v):assert v,name;checks.append(name)
    local=dict(engine='lmstudio',origin='http://127.0.0.1:'+str(fixture.server_port),label='本机独立模型',model='trial-7b')
    settings=dict(version=1,workflow=dict(mode='sequence',policy='review',retries=2,fallback=False),local=local)
    data=dict(version=1,active='t1',nodes=[],teams=[dict(id='t1',name='当前团队',goal='',stages=[])],settings=settings)
    backup=home/'TeamStudioLocal/studio-v41.json'
    def probe(conn,revision,action):
        return conn.call('local_model_status',request=str(uuid.uuid4()),revision=revision,action=action)
    with child('local.js',home) as process:
        conn=Local(process)
        ok('原本机入口提供全局设置及试跑界面',all(s in conn.html for s in ('deskSettings','setExport','wfTrial','setEngine','setPolicy')))
        ok('无旧配置的目录可用',conn.call('load_studio')==dict(revision=0,data=None))
        ok('无效会话不触发模型检查',conn.post('local_model_status',{},True)[0]==403 and not fixture.history)
        ok('保存没有联系模型',conn.call('save_studio',revision=0,data=data)['revision']==1 and not fixture.history)
        ok('模型目录只走固定 GET',probe(conn,1,'inventory')['state']=='ready' and fixture.history==['/api/v1/models'])
        ok('同一入口固定短回复',probe(conn,1,'sample')['state']=='tested' and fixture.history[-1]=='/v1/chat/completions')
        old=sha(backup)
    with child('index.js',home) as process:
        info=read_stdio(process,'initialize',dict(protocolVersion='2025-11-25',clientInfo={'name':'studio-qa','version':'1'},
             capabilities={'extensions':{'io.modelcontextprotocol/ui':{'mimeTypes':['text/html;profile=mcp-app']}}}))
        ok('独立程序能初始化原 stdio','result' in info)
        tools=read_stdio(process,'tools/list',{})['result']['tools']
        ok('模型检查不会出现在外部 MCP',not any(x['name']=='local_model_status' for x in tools))
        embedded=read_stdio(process,'tools/call',dict(name='load_studio',arguments={}))['result']['structuredContent']
        ok('第三方宿主看不到本机连接',embedded['data']['settings']['local'] is None and 'trial-7b' not in json.dumps(embedded))
        submit=read_stdio(process,'tools/call',dict(name='save_studio',arguments=dict(revision=1,data=data)))['result']
        ok('第三方宿主不可改写本机连接',submit.get('isError') and sha(backup)==old)
        sent=read_stdio(process,'tools/call',dict(name='local_model_status',arguments={'action':'sample'}))
        ok('第三方宿主不得发起测试',sent.get('error') and len(fixture.history)==3)
    with child('local.js',home) as process:
        conn=Local(process)
        ok('新进程重读同版本与本地设置',sha(backup)==old and conn.call('load_studio')==dict(revision=1,data=data))
        ok('重启后不自动启动推理',len(fixture.history)==3)
        root=home/'TeamStudioLocal/jobs'
        flag=root/'queue-local_prepare'
        flag.mkdir(parents=True)
        assert flag.resolve().is_relative_to(home.resolve())
        # Private fixture: a live but non-working holder in this synthetic job root.
        (flag/('000000000001-'+str(os.getpid())+'-'+str(uuid.uuid4()))).write_bytes(b'')
        def audit(job):
            folder=root/job['id']/'guard-0-0'
            return [json.loads(f.read_text(encoding='utf8'))['type'] for f in sorted(folder.glob('[0-9][0-9][0-9].json'))]
        job=conn.trial(1);events=audit(job)
        ok('默认重试 2 次确实生效并禁止换人',events.count('wait')==2 and 'send' not in events and 'replace' not in events and job['status']!='succeeded')
        settings['workflow'].update(retries=0,fallback=True)
        ok('只变更工作流默认值',conn.call('save_studio',revision=1,data=data)['revision']==2)
        retry=conn.trial(2);events=audit(retry)
        ok('允许替补后只有实际接单者收到一个任务',retry['status']=='succeeded' and 'wait' not in events and events.count('replace')==1 and events.count('send')==1 and retry['stages'][0]['roles'][0]['monitor']['provider']=='local_backup')
        ok('设置变更不会改变已存原订单',conn.call('team_status',id=job['id'])['status']==job['status'])
        ok('试跑不会偷偷使用已登记的推理服务',len(fixture.history)==3)
        ok('旧版本无法继续测试',probe(conn,1,'sample')['state']=='changed' and len(fixture.history)==3)
    return checks
if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='ts-setup-host-') as d,HTTPServer(('127.0.0.1',0),Fixture) as server:
        server.history=[]
        t=Thread(target=server.serve_forever,daemon=True);t.start()
        try:checks=test(Path(d),server)
        finally:server.shutdown();t.join(2)
        evidence=dict(checks=checks,passed=len(checks),syntheticLoopback=len(server.history),outbound=0,
            files={f:sha(SERVER/f) for f in ['studio.html','jobs.js','index.js','local.js','local-station.js','local-model.js','workflow-runtime.js','settings-core.cjs']})
        (ROOT/'evidence/settings-host.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2),'utf8')
        print('PASS',len(checks),'isolated host, settings, restart and defaults')

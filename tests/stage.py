"""Run the integrated A-side offline gate serially. Not a portable release or a live-model test."""
from pathlib import Path
import datetime, hashlib, json, os, shutil, subprocess, sys
assert __debug__, 'requires Python assertions'
root=Path(__file__).resolve().parents[1]
E=root/'evidence'
node=Path(shutil.which('node')).resolve(strict=True)
sha=lambda b:hashlib.sha256(b).hexdigest()
def valid(p):
    assert p.resolve()==p and p.is_file() and p.stat().st_nlink==1,p.name
    return p.read_bytes()
def digest(p):return sha(valid(p))
def inventory():
    return {f.relative_to(root).as_posix():digest(f) for d in ('app','ui','examples','tests','connectors') for f in sorted((root/d).rglob('*')) if f.is_file() and '__pycache__' not in f.parts and f.suffix!='.pyc'}|{key:digest(root/key) for key in ('build-view.cjs','desktop/Studio.cs','desktop/QuotaIdentity.cs','desktop/Brand.cs','desktop/native.manifest','build-desktop.py')}
def run(*cmd):
    allow=['SYSTEMROOT','WINDIR','COMSPEC','TEMP','TMP','PATH','PATHEXT','OS','SYSTEMDRIVE']
    if any(str(k).endswith(('c-ui-verify.py','rc42-bot-ui.py')) for k in cmd):
        allow+=['PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMDATA','LOCALAPPDATA']
    if any(str(k).endswith('rc42-dsh.cjs') for k in cmd):
        allow+=['APPDATA']
    env={k:os.environ[k] for k in allow if k in os.environ}
    env['NODE_OPTIONS']='--max-old-space-size=40'
    res=subprocess.run(cmd,timeout=280,env=env,cwd=root,stdin=subprocess.DEVNULL,capture_output=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    if res.returncode:raise RuntimeError((res.stdout+res.stderr).decode('utf8','replace')[:850])
    print(res.stdout.decode('utf8','replace').strip()[:120],flush=True)
    return res.stdout
CASES={'planner':18,'capability':26,'first-run':15,'templates':50,'ui-save':26,'ordinary-gates':12,'guard':56,
       'managed':19,'role-resources':35,'workflow-trial':30,'project-guard':25,'settings':84,'settings-host':19,
       'settings-recovery':13,'version-config':16,'relay':39,'legacy-protocols':16,'quota':63,'quota-host':25,'dot':78,
       'schedule':76,'schedule-panel':23,'replace':14,'room-model':34,'rooms':75,'room-panel':39,'dispatch':52,'buddy-pipe':18,
       'cloud-verdict-artifact':11,'drive-relay-auto':15,'config-save-race':3,
       'ts-423-bfix':34,'ts-423-bfix-r2':23,'relay-timeout':19,'desktop-sync':20,'relay-harness-only':44,'rc42-dsh':33,'rc42-agy-parallel':55,'rc42-bot-ui':44,'rc42-bot-engine':24,'rc42-command-broker':18,'rc43-relay-router':32,'rc48-platform-film-ops':24,'rc49-relay-write':16,
       'b-independent':190,'b-durability':28,'b-direct':26,'b-continuity':20,
       'historical-tsv':15,'evidence-labels':18,'c-media':31,'c-ui':40}
def execute(name):
    file=E/(name+'.json')
    previous=file.stat().st_mtime_ns if file.exists() else 0
    if name in ('legacy-protocols','settings-host','relay','quota-host','desktop-sync'):
        run(sys.executable,'-I','-B','-X','utf8','tests/'+name+'.py')
    elif name=='c-media':
        run(sys.executable,'-I','-B','-X','utf8','tests/c-media.py','--c1-only')
    elif name=='c-ui':
        run(sys.executable,'-I','-B','-X','utf8','tests/c-ui-verify.py')
    elif name=='rc42-bot-ui':
        run(sys.executable,'-I','-B','-X','utf8','tests/rc42-bot-ui.py')
    elif name=='rc42-dsh':
        output=run(node,'--max-old-space-size=96','tests/rc42-dsh.cjs')
        file.write_text(output.decode('utf8'),'utf8')
    elif name=='rc42-command-broker':
        run(node,'--max-old-space-size=64','tests/rc42-command-broker.cjs')
    elif name=='rc43-relay-router':
        run(node,'--max-old-space-size=64','tests/rc43-relay-router.cjs')
    elif name=='rc48-platform-film-ops':
        run(node,'--max-old-space-size=64','tests/rc48-platform-film-ops.cjs')
    elif name=='rc49-relay-write':
        run(node,'--max-old-space-size=64','tests/rc49-relay-write.cjs')
    elif name.startswith('b-'):
        run(node,'--max-old-space-size=112','tests/'+name+('.cjs' if name=='b-independent' else '.mjs'))
    else:
        output=run(node,'--max-old-space-size=40','tests/'+name+'.cjs')
        if name in ('planner','capability'):
            assert file.resolve()==file
            if file.exists():valid(file)
            file.write_text(json.dumps(json.loads(output),ensure_ascii=False,indent=2)+'\n','utf8')
    raw=valid(file);assert file.stat().st_mtime_ns>previous,name+' did not refresh'
    data=json.loads(raw)
    for flag in ('network','dispatches','outbound','external','externalRequests'):
        if flag in data:assert data[flag]==0
    if name=='c-media':
        assert data['mode']=='c1-only' and data['offlineIsolated'] and data['external']==0
        assert len(data['samples'])==13 and data['ffmpeg']['sha256']=='3256173f3f8bffd7df12227c68adf68025edb1832273a9530688a7bb1ed8edec'
        c=data['c1']
        assert c['passed']==CASES[name]==len(set(c['checks']))
        assert c['external']==0 and c['downstreamCalls']==4 and not c['htmlScriptExecuted']
        assert c['truncatedWavObservation']['rejected'] is True
        assert all(x['sha256'] in {m['sha256'] for m in data['samples'].values()} for x in c['decodedMetrics'])
    elif name=='legacy-protocols':
        cp,cloud=data['checks']
        assert data['offline'] and cp['passed']==15 and cloud['result'].startswith('PASS durable')
    elif name=='relay':
        assert data['summary']['passed']==CASES[name] and data['summary']['externalCalls']==0
    else:
        assert data['passed']==CASES[name]==len(data['checks'])
        if name.startswith('b-'):
            assert not data['failures'] and not data['skipped'] and data['total']==len(data['rows'])==CASES[name]
            assert all(row['pass'] for row in data['rows']) and data['external']==0
            if name=='b-independent':
                assert data['sourceHashes']=={k:h for k,h in inventory().items() if k.startswith('app/')}
        if name=='c-ui':
            assert not data['consoleErrors'] and not data['pageErrors'] and data['external']==0
            assert data['panel']==digest(root/'app/server/studio.html')
            for k in ('narrow','wide'):
                assert data['screenshotHashes'][k]==digest(E/('c-ui-'+k+'.png'))
        if name=='first-run':assert data['panel']==digest(root/'app/server/studio.html')
    return {'suite':name,'count':CASES[name],'file':file.name,'sha256':sha(raw)}
def ensure_docs():
    catalog=json.loads(valid(root/'app/server/tool-catalog.json'))
    for row in catalog.values():
        for tool in row['tools']:
            for ref in tool['evidence']:
                if not ref.startswith('https://'):
                    assert ref=='BRIDGE.md'
                    assert tool['id'] in valid(root/'app/server'/ref).decode('utf8')
if __name__=='__main__':
    assert len(sys.argv)==1
    before=inventory();run(node,'--max-old-space-size=32','build-view.cjs','--verify')
    ensure_docs()
    suites=[execute(key) for key in CASES]
    assert before==inventory(),'build changed while checking'
    report={'at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'scope':'Isolated local tests with simulated Drive and providers, real Windows processes, pinned FFmpeg and Edge over loopback. No signed-in profile or live model calls.',
       'suites':suites,'passed':sum(CASES.values()),'sources':before,
       'fingerprint':sha(json.dumps(before,sort_keys=True).encode())}
    path=E/'stage.json'
    assert path.resolve()==path
    if path.exists():valid(path)
    path.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n','utf8')
    assert json.loads(valid(path))==report
    print('PASS',len(suites),'suites,',report['passed'],'cases',report['fingerprint'][:10])

"""Build once; exercise the actual release binary off-screen in an empty store."""
from pathlib import Path
import subprocess as sp,sys,shutil,os,tempfile,hashlib,json,argparse,time
here=Path(__file__).resolve().parent
src=here/'desktop'
pkg=Path(os.environ.get('TEAMSTUDIO_WEBVIEW2_PKG') or (Path.home()/'.nuget/packages/microsoft.web.webview2/1.0.4314.35'))
csc=Path('C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe')
out=here/'desktop-out'
out.mkdir(exist_ok=True)
def run(args,**opts):
 r=sp.run([str(x) for x in args],capture_output=True,timeout=55,creationflags=sp.CREATE_NO_WINDOW,**opts)
 if r.returncode:
    print('process failed',r.returncode,r.stdout.decode('utf8','replace')[:850],r.stderr.decode('utf8','replace')[:260])
    raise SystemExit(1)
 return r
def build(d):
 d.mkdir(exist_ok=True)
 b=d/'TeamStudio.exe'
 refs=['/r:System.dll','/r:System.Core.dll','/r:System.Windows.Forms.dll','/r:System.Drawing.dll']
 for key in ['Core','WinForms']:
    f=pkg/('lib/net462/Microsoft.Web.WebView2.'+key+'.dll')
    shutil.copyfile(f,d/f.name);refs.append('/r:'+str(f))
 for rel,name in [('runtimes/win-x64/native/WebView2Loader.dll','WebView2Loader.dll'),('LICENSE.txt','WebView2-License.txt'),('NOTICE.txt','WebView2-Notice.txt')]:
    shutil.copyfile(pkg/rel,d/name)
 args=[csc,'/nologo','/optimize+','/target:winexe','/platform:x64','/codepage:65001','/utf8output']
 with tempfile.TemporaryDirectory(prefix='tsa-icon-') as td:
    icon=Path(td)/'brand.ico';gen=Path(td)/'make-icon.exe'
    run([*args,'/out:'+str(gen),'/r:System.Drawing.dll',src/'Brand.cs'])
    run([gen,icon])
    run([*args,*refs,'/win32manifest:'+str(src/'native.manifest'),'/win32icon:'+str(icon),'/out:'+str(b),src/'Studio.cs',src/'QuotaIdentity.cs'])
 return b
def digest(f):return hashlib.sha256(f.read_bytes()).hexdigest()
class WebViewScratch(tempfile.TemporaryDirectory):
 """Retry only cleanup of the private WebView2 scratch tree on a transient sharing violation."""
 def cleanup(self):
    for delay in (.1,.25,.5,1,2):
        try:
            return super().cleanup()
        except PermissionError as exc:
            if getattr(exc,'winerror',None) not in (32,33):
                raise
            time.sleep(delay)
    super().cleanup()  # A persistent lock must fail the check.

def verify(directory,installed):
 b=directory/'TeamStudio.exe'
 assert b.resolve()==b and digest(b)==digest(out/'TeamStudio.exe')
 # Require an explicit opt-in, a fresh temp directory and a second mutex.
 def command(target):
    return dict(env=dict(os.environ,STUDIO_STORAGE_ROOT=str(target)),cwd=directory,creationflags=sp.CREATE_NO_WINDOW,timeout=100,capture_output=True)
 with WebViewScratch(prefix='ts-win-') as td:
    root=Path(td).resolve()
    assert root.parent==Path(tempfile.gettempdir()).resolve()
    (root/'occupied.txt').write_text('synthetic','utf8')
    rejected=sp.run([b,'--isolated-check'],**command(root))
    assert rejected.returncode==3 and list(root.iterdir())==[root/'occupied.txt']
 with WebViewScratch(prefix='ts-win-') as td:
    root=Path(td).resolve()
    assert root.parent==Path(tempfile.gettempdir()).resolve()
    home=root/'TeamStudioLocal'
    proc=sp.run([b,'--isolated-check'],**command(root))
    # The verifier waits on the private WebView2 process handle before returning.
    if (home/'failure.txt').exists():print((home/'failure.txt').read_text('utf8')[:30])
    assert proc.returncode==0,'isolated native check did not complete: '+str(proc.returncode)
    prefix='native-installed' if installed else 'native-panel'
    img=home/'native.png';edit=home/'editor.png'
    slash=home/'slash.png';workflow=home/'workflow.png'
    for entry,name in [(img,prefix+'.png'),(edit,prefix+'-editor.png'),(slash,prefix+'-slash.png'),(workflow,prefix+'-workflow.png')]:
        assert entry.stat().st_size>12000 and entry.read_bytes().startswith(b'\x89PNG\r\n\x1a\n')
        (here/'evidence').mkdir(exist_ok=True)
        shutil.copyfile(entry,here/'evidence'/name)
    assert len({digest(f) for f in (img,edit,slash,workflow)})==4 and not any((home/f).exists() for f in ('studio.json','studio-v41.json'))
    assert not list((home/'jobs').glob('*')) and not (home/'projects.json').exists()
    result={'privateBrowserExitChecked':True,'engine':(home/'native.txt').read_text('utf8'),'host':'WebView2 x64','data':'isolated empty store',
            'workflow':True,'methods':'WebView2 DOM InputEvent and KeyboardEvent; no OS input',
            'slashSha':digest(slash),'workflowSha':digest(workflow),'htmlSha':digest(directory/'server/studio.html'),
            'editor':True,'sha':digest(img),'editorSha':digest(edit),'executableSha':digest(b),'sourceSha':digest(src/'Studio.cs'),
            'installed':installed,'sameReleaseBinary':True,'nonEmptyRootRejected':True,'changedUserConfig':False}
    (here/'evidence'/(prefix+'.json')).write_text(json.dumps(result,indent=2),encoding='utf8')
    print('native OK',result['engine'])
def main():
 if not __debug__:raise RuntimeError('verification requires assertions')
 p=argparse.ArgumentParser();group=p.add_mutually_exclusive_group()
 group.add_argument('--verify',action='store_true');group.add_argument('--verify-installed',action='store_true')
 opts=p.parse_args()
 if opts.verify_installed:
    store=Path(os.environ['LOCALAPPDATA'])/'TeamStudioLocal'
    config=lambda:{f:digest(store/f) for f in ('studio.json','studio-v41.json') if (store/f).exists()}
    before=config();verify(store/'app-4.2.12',True)
    assert before==config()
    return
 exe=build(out);print('native x64 compiled',exe.stat().st_size,'bytes',flush=True)
 if opts.verify:
    with WebViewScratch(prefix='ts-staging-') as td:
        directory=Path(td).resolve()/'app-4.2.12'
        shutil.copytree(here/'app',directory)
        shutil.copytree(out,directory,dirs_exist_ok=True)
        verify(directory,False)
if __name__=='__main__':main()

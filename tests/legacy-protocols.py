"""Replay pinned, local-only adapters against the current app, never against installed state."""
from pathlib import Path
import hashlib, json, os, re, shutil, subprocess, tempfile
root=Path(__file__).resolve().parents[1]
sha=lambda b:hashlib.sha256(b).hexdigest()
node=Path(shutil.which('node')).resolve(strict=True)
tests={
 'checkpoint':(root.parent/'a-401/test-checkpoint.cjs','35f62b8365468f3361b23b90ed2f2144cb1bdb661be1c11dc0049418e8330285'),
 'cloud':(root.parent/'test-cloud.cjs','be66fa5b03654a7b3c48564729013d794fd684e72482d7c095ce90d3f7aae968')}
temp=Path(tempfile.gettempdir()).resolve(strict=True)
case=Path(tempfile.mkdtemp(prefix='ts-replay-',dir=temp)).resolve(strict=True)
def own():
 assert case.resolve(strict=True)==case and case.parent==temp and re.fullmatch(r'ts-replay-[0-9a-z_]{8}',case.name)
own()
try:
 src=root/'app'
 files={str(f.relative_to(src)).replace('\\','/'):sha(f.read_bytes()) for f in sorted(src.rglob('*')) if f.is_file()}
 assert all((src/x).resolve()==src/x and (src/x).stat().st_nlink==1 for x in files)
 for name in ['app','team-ext']:
  for rel,h in files.items():
   dest=case/name/rel;dest.parent.mkdir(parents=True,exist_ok=True)
   data=(src/rel).read_bytes();assert sha(data)==h;dest.write_bytes(data)
 (case/'evidence').mkdir()
 env={k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT','WINDIR','OS','SYSTEMDRIVE')}
 env.update({k:str(case) for k in ('TEMP','TMP','TMPDIR','USERPROFILE','HOME','STUDIO_STORAGE_ROOT','APPDATA','LOCALAPPDATA')})
 env['NODE_OPTIONS']='--max-old-space-size=32'
 proofs=[]
 for name,(source,h) in tests.items():
  data=source.read_bytes()
  assert sha(data)==h and source.resolve()==source
  code=case/(name+'.cjs');code.write_bytes(data)
  proc=subprocess.run([node,code],cwd=case,env=env,capture_output=True,encoding='utf8',timeout=36,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
  if proc.returncode or 'PASS' not in proc.stdout:raise RuntimeError((proc.stdout+proc.stderr).replace(str(case),'[fixture]')[:900])
  report={'name':name,'fixture':h,'result':proc.stdout.strip()}
  if name=='checkpoint':
   detail=json.loads((case/'evidence/checkpoint-401.json').read_text('utf8'))
   assert detail['externalCalls']==0 and detail['passed']==len(detail['checks'])==15
   report.update(detail)
  proofs.append(report)
  print(name,report['result'])
 result={'application':sha(json.dumps(files,sort_keys=True).encode()),'offline':True,'checks':proofs}
 (root/'evidence/legacy-protocols.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf8')
finally:
 own()
 shutil.rmtree(case)

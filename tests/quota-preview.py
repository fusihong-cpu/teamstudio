"""Rebuild the offline *synthetic* drawer preview. No Studio shell, bridge, reader, assets or account data."""
from pathlib import Path
import hashlib,re
assert __debug__
root=Path(__file__).resolve().parents[1]
def read(file):
    assert file in ('quota.css','quota-core.cjs','quota.js')
    p=root/'ui'/file
    assert p.resolve()==p and p.stat().st_nlink==1
    return p.read_text('utf-8')
core=read('quota-core.cjs')
view,cut,unused=read('quota.js').partition('\nconst quotaView=makeQuotaView(')
assert cut and 'quota_view' in unused
html=r'''<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none';base-uri 'none'">
<title>TeamStudio · 额度侧栏 | 合成数据交互预览</title>
<style>
:root{--paper:#fbfaf6;--ink:#222925;--pine:#176656;--pineDark:#0e5043;--sage:#e5efe8;--edge:#e6e4dc;--secondary:#676e66;--copper:#aa4b2e;--bone:#f3f2eb;--shadow:0 2px 3px #242e2210,0 6px 20px #242e2205;--serif:Georgia,"Noto Serif CJK SC",SimSun,serif}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.7 "Segoe UI","Microsoft YaHei UI",sans-serif}
button{font:inherit;color:inherit;background:transparent;cursor:pointer}
button:focus-visible{outline:2px solid var(--pine);outline-offset:3px}
header{display:flex;align-items:center;gap:11px;padding:15px clamp(14px,4vw,48px);border-bottom:1px solid var(--edge)}
.brand{font:600 21px/1 Georgia,serif;letter-spacing:-.5px}
.mark{width:27px;height:27px;background:var(--pine);color:white;border-radius:8px;display:grid;place-content:center;font:italic 600 21px Georgia,serif}
.scope{font-size:12px;color:var(--secondary);padding:0 0 0 12px;border-left:1px solid var(--edge)}
#open{display:flex;margin-left:auto}
main{width:min(620px,100% - 40px);margin:clamp(32px,10vh,95px) auto 32px}
.kicker{color:var(--pine);font-size:13px;font-weight:600;letter-spacing:.16em}
h1{font:600 clamp(27px,5vw,40px)/1.35 var(--serif);margin:13px 0 12px;letter-spacing:.015em}
main p{color:var(--secondary);margin:0 0 26px}
#scenes{display:grid;gap:0;border-top:1px solid var(--edge)}
#scenes button{border:0;display:flex;align-items:center;text-align:left;gap:14px;padding:16px 7px;border-bottom:1px solid var(--edge)}
#scenes button[aria-pressed=true]{color:var(--pineDark);background:#e8f0e96b}
#scenes button:hover{background:var(--sage)}
#scenes i{font:italic 500 16px Georgia,serif;min-width:25px;color:var(--secondary)}
#scenes b{font-size:16px;display:block}
#scenes small{display:block;font-size:13px;color:var(--secondary)}
#scenes em{font:500 21px Georgia,serif;color:var(--pineDark);margin-left:auto}
#scenes button[aria-pressed=true] i{font-weight:bold;color:var(--pine)}
.note{font-size:12px;color:var(--secondary);margin-top:22px}
#qvTitle:after{content:"合成示例";color:var(--copper);font:500 12px/1.3 "Microsoft YaHei UI",sans-serif;display:inline-block;vertical-align:middle;margin-left:8px}
@media(max-width:540px){.scope{display:none}#scenes button{padding:13px 3px;gap:8px}.note{margin-top:16px}}
''' +read('quota.css')+r'''
</style>
<body>
<header><span class="mark" aria-hidden="true">T</span><span class="brand">TeamStudio</span><span class="scope">交互预览 · 合成数据</span><span id="open"></span></header>
<main>
<div class="kicker">离线演示　/　合成数据</div>
<h1>工作时，瞥一眼剩余额度</h1>
<p>点击右上角的气泡查看明细，按 Esc 或点「收起」回到工作区。也可以选一个示例，看看读数变化时会显示什么。</p>
<div id="scenes" role="group" aria-label="选择演示情境">
<button type="button" data-view="live" aria-pressed="true"><i>01</i><span><b>实时读数</b><small>五小时和每周额度分开显示。</small></span><em aria-hidden="true">↗</em></button>
<button type="button" data-view="cached" aria-pressed="false"><i>02</i><span><b>只有缓存</b><small>侧栏保留上次读数，气泡不把旧数当成余额。</small></span><em aria-hidden="true">↗</em></button>
<button type="button" data-view="zero" aria-pressed="false"><i>03</i><span><b>当期已用完</b><small>五小时余额是 0%，不会拿每周余额顶替。</small></span><em aria-hidden="true">↗</em></button>
<button type="button" data-view="offline" aria-pressed="false"><i>04</i><span><b>未读到数据</b><small>提示来源不可用，不显示过期的数字。</small></span><em aria-hidden="true">↗</em></button>
</div>
<p class="note">所有数字均为示例，不代表你的实际用量。此文件不会联网、读取本机账号或更改设置。</p>
</main>
<script>
'use strict';
const esc=x=>String(x).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const quotaCore=(()=>{const module={exports:{}};
'''+core+r'''
return module.exports;})();
'''+view+r'''
let scene='live';
function synthetic(){
 if(scene==='offline')return quotaCore.blank('offline');
 const now=Date.now(),cached=scene==='cached',state=cached?'cached':'live';
 const item={product:'codex',slot:'main',family:'general',minutes:300,metric:'remaining_percent',value:scene==='zero'?0:62,unit:'%',sampledAt:now-(cached?12:1)*60000,resetAt:now+7500000,state};
 return {version:1,state,reason:cached?'cache_only':'ok',generatedAt:now-2000,dotTokens:null,rows:[
 item,{...item,minutes:10080,value:84,resetAt:now+329400000},
 {...item,product:'antigravity',slot:'p01',family:'gemini',state:'cached',value:46,sampledAt:now-840000},
 {...item,product:'relay',slot:'r01.01',minutes:null,metric:'balance',value:13.75,unit:'CNY',resetAt:null},
 {...item,product:'relay',slot:'r02.01',minutes:null,metric:'credits',value:null,unit:'credits',state:'unavailable',resetAt:null}
 ]};
}
const preview=makeQuotaView({core:quotaCore,enabled:true,read:synthetic});
document.getElementById('open').innerHTML=preview.trigger();
preview.start();
const scenes=document.querySelectorAll('[data-view]');
for(const button of scenes)button.addEventListener('click',()=>{
 scene=button.dataset.view;
 for(const candidate of scenes)candidate.setAttribute('aria-pressed',String(candidate===button));
 document.querySelector('.qv-trigger').click();
});
</script>
</body>
</html>
'''
assert not re.search(r'(?i)https?:|[A-Z]:[\\/]|(?:APPDATA|USERPROFILE|USERDATA|QuotaIdentity|quota_view|__studio|api[_-]?key)|[\w.-]+@[\w.-]+\.\w+|(?:fetch|WebSocket|XMLHttpRequest|require|sendBeacon)\s*\(|<[^>]+\s(?:href|src)=',html)
assert html.count('<script>')==html.count('</script>')==1 and html.count('<style>')==html.count('</style>')==1
out=root/'evidence'/'TeamStudio-额度抽屉-交互预览（合成数据）.html'
assert out.resolve()==out
if out.exists():assert out.is_file() and out.stat().st_nlink==1
data=html.encode('utf8')
out.write_bytes(data)
assert out.read_bytes()==data
print(len(data),hashlib.sha256(data).hexdigest())

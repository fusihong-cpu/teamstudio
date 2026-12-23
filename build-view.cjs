'use strict';
// Build the same self-contained document for packaged MCP Apps and WebView2.
const fs=require('node:fs'),p=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const read=f=>fs.readFileSync(p.join(__dirname,'ui',f),'utf8').replace(/\r/g,'');
const css=read('hub.css')+'\n'+read('workflow.css')+'\n'+read('settings.css')+'\n'+read('quota.css')+'\n'+read('schedule.css')+'\n'+read('rooms.css');
const catalog=JSON.stringify(JSON.parse(read('tool-catalog.json'))),roleOptions=JSON.stringify(JSON.parse(read('role-options.json')));
const core='const workflowCore=(()=>{const module={exports:{}};const catalogData='+catalog+',profileOptions='+roleOptions+';\n'+read('workflow-core.cjs')+'\nreturn module.exports;})();';
const preferences='const studioSettings=(()=>{const module={exports:{}};\n'+read('settings-core.cjs')+'\nreturn module.exports;})();';
const quota='const quotaCore=(()=>{const module={exports:{}};\n'+read('quota-core.cjs')+'\nreturn module.exports;})();';
const js=[core,preferences,quota,read('settings.js'),read('workflow-templates.js'),read('dispatch.js'),read('workflow.js'),read('quota.js'),read('dot-view.js'),read('schedule.js'),read('rooms.js'),read('hub.js')].join('\n');
assert.doesNotMatch(css+js,/<\/(?:script|style)>/i);
let html=read('studio-base.html');
for(const [key,value] of [['JS',js],['CSS',css]]){
 const marker='/* TEAMSTUDIO_'+key+' */';
 assert.equal(html.split(marker).length,2);html=html.replace(marker,()=>value);
}
new vm.Script(html.match(/<script>([\s\S]+)<\/script>/)[1]);
const target=p.join(__dirname,'app/server/studio.html');
const sealed=fs.existsSync(p.join(__dirname,p.basename(__dirname)==='src'?'..':'../..','collab/baseline-4.2.12.sha256'));
assert.equal(fs.realpathSync.native(target),target);assert.equal(fs.lstatSync(target).nlink,1);
if(!process.argv.includes('--verify')&&!sealed&&fs.readFileSync(target,'utf8')!==html)fs.writeFileSync(target,html);
assert.equal(fs.readFileSync(target,'utf8'),html);
// Both the offline renderer and host compile from identical, pinned source.
for(const f of ['tool-catalog.json','role-options.json','workflow-core.cjs','settings-core.cjs','quota-core.cjs']){
 const dst=p.join(__dirname,'app/server',f);
 const data=read(f);
 if(fs.existsSync(dst)){assert.equal(fs.realpathSync.native(dst),dst);assert.equal(fs.lstatSync(dst).nlink,1)}
 if(!process.argv.includes('--verify')&&!sealed&&(!fs.existsSync(dst)||fs.readFileSync(dst,'utf8')!==data))fs.writeFileSync(dst,data);
 assert.equal(fs.readFileSync(dst,'utf8'),data);
}
console.log('PASS self-contained panel',Buffer.byteLength(html));

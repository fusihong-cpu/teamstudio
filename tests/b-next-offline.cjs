'use strict';
// Preload only for these older, synthetic test suites. Preserve their source
// files and allow only their named local worker modes with a fresh test root.
const p=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const cp=require('node:child_process'),spawn=cp.spawn,X=require('./b-next-base.cjs');
const allow={
 'drive-relay-auto.cjs':[],
 'cloud-verdict-artifact.cjs':[],
 'ts-423-bfix.cjs':['--race-worker'],
 'ts-423-bfix-r2.cjs':['--r2-parent-crash','--r2-race-worker','--r2-crash-lock']
};
const script=p.resolve(process.argv[1]),name=p.basename(script);
assert(Object.hasOwn(allow,name)&&script===p.join(__dirname,name)&&fs.realpathSync.native(script)===script);
assert.equal(process.cwd(),X.src);
X.folder(p.dirname(X.evidence));X.folder(X.evidence);
const out=p.join(X.folder(p.join(X.src,'evidence')),name.replace(/\.cjs$/,'.json'));
let external=0,workers=0;
function deny(){external++;throw Error('legacy suite attempted external activity')}
function check(args){
 assert.equal(args[0],script);assert(allow[name].includes(args[1]));
 const root=args[2];
 assert(p.dirname(root)===X.evidence&&/^ts-423-(?:bfix|r2)-[a-zA-Z0-9]{6}$/.test(p.basename(root)));
 X.folder(root);
}
const helper=process.argv.length>2;
if(helper)check(process.argv.slice(1));
else assert(!fs.lstatSync(out,{throwIfNoEntry:false}),'archive the previous report before rerunning');
X.isolate(X.evidence,deny);
cp.spawn=(file,args,opts)=>{
 if(helper||file!==process.execPath||!opts?.windowsHide||opts.shell||opts.cwd||opts.env)return deny();
 check(args);workers++;
 return spawn(file,['--require',__filename,...args],{...opts,env:X.env(X.evidence)});
};
process.on('exit',()=>{
 if(external){process.exitCode=89;console.error('external attempts',external)}
 if(!helper)console.log('offline',name,'workers',workers,'external',external);
});

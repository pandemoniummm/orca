// QA preload, loaded before the app in main, its workers and its child Node processes. No product file is changed.
// - answers every credential call with "nothing stored" and counts it   - hides the user's own registry PATH
// - puts the stand-in folder first for every program start, and refuses programs from the real user's folders
// - in the app's main process: takes driver commands over loopback, so no debugger is attached at quit
const path=require('path'),fs=require('fs'),cp=require('child_process'),Module=require('module'),wt=require('worker_threads')
if(!globalThis.__qaGuard){
const h=process.env.ORCA_E2E_QA_HOME,top=(process.env.ORCA_E2E_QA_TOP||'').toLowerCase(),bin=process.env.ORCA_E2E_QA_BIN||h+'\\bin',self=__filename
const electron=!!process.versions.electron,main=electron&&process.type==='browser'
const kind=main?'main':process.type||(wt.isMainThread?'child':'worker')
const note=x=>{if(globalThis.__qaTrace&&process.env.ORCA_E2E_QA_TRACE)try{fs.appendFileSync(process.env.ORCA_E2E_QA_TRACE,JSON.stringify({at:Date.now()-globalThis.__qaTrace,...x})+'\n')}catch{}
 try{fs.appendFileSync(h+'\\guard.log',JSON.stringify({at:Date.now(),pid:process.pid,kind,...x})+'\n')}catch{}}
globalThis.__qaGuard={kind};globalThis.__qaSpawns=[]
const AG=/(^|[\\/"' ])(claude|codex|agy|antigravity|gemini|grok|cursor-agent|copilot|opencode|droid|amp|auggie|gh|glab)(\.exe|\.cmd|\.bat|\.ps1)?(["' ]|$)/i
const inspect=m=>{
 if(m&&typeof m==='object'){
  if(typeof m.readGenericCredential==='function'&&!m.__qa){Object.defineProperty(m,'__qa',{value:1})
   m.readGenericCredential=()=>{note({credential:'read',blocked:true});return null}
   for(const k of ['writeGenericCredential','compareAndWriteGenericCredential'])m[k]=()=>{note({credential:k,blocked:true});throw Error('refused by QA')}
   note({credentialGuard:m.readGenericCredential('probe-by-qa')===null})}
  if(typeof m.getKey==='function'&&!m.__qa&&!m.HK){Object.defineProperty(m,'__qa',{value:1});const o=m.getKey
   m.getKey=(root,p)=>root===0x80000001&&/^environment$/i.test(p)?(note({registryUserPath:'hidden'}),[]):o.call(m,root,p)}
 }
 return m}
const load=Module._load;Module._load=function(r,...a){const m=load.call(this,r,...a);return typeof r==='string'&&r.endsWith('.node')?inspect(m):m}
const ext=Module._extensions['.node'];Module._extensions['.node']=function(m,f){ext(m,f);inspect(m.exports)}
const net0=require('net'),sc=net0.Socket.prototype.connect
net0.Socket.prototype.connect=function(...a){let o=Array.isArray(a[0])?a[0][0]:a[0];if(typeof o!=='object'||!o)o=typeof a[0]==='number'||/^\d+$/.test(a[0])?{port:a[0],host:typeof a[1]==='string'?a[1]:undefined}:{path:a[0]}
 const host=o.path&&!o.port?null:String(o.host||'localhost')
 if(host&&!/^(127\.|localhost$|::1$|\[::1\]$|0\.0\.0\.0$|::ffff:127\.)/i.test(host)){note({blockedNet:host});process.nextTick(()=>this.destroy(Object.assign(Error('blocked by QA'),{code:'ECONNREFUSED'})));return this}
 return sc.apply(this,a)}
require('os').hostname=()=>'demo'
const W=wt.Worker;wt.Worker=class extends W{constructor(f,o={}){super(f,{...o,execArgv:[...(o.execArgv||[]),'-r',self]})}}
Module.syncBuiltinESMExports()
// 'WSL does not answer': from the moment the driver says so, every file call on a \\\\wsl share stays open and wsl.exe is a program that says nothing
const share=p=>/^[\\/]{2}(\?[\\/]UNC[\\/])?wsl(\.localhost|\$)[\\/]/i.test(String(p))
for(const o of [fs.promises,fs])for(const k of Object.keys(o)){const f=o[k];if(typeof f!=='function'||/Sync$|^[A-Z]|^_/.test(k))continue
 o[k]=function(p,...a){if(globalThis.__qaHang&&(typeof p==='string'||p instanceof URL)&&share(p)){note({heldShareCall:k});return o===fs.promises?new Promise(()=>{}):undefined}const tr=o===fs.promises&&globalThis.__qaTrace&&typeof p==='string'&&share(p)?Date.now():0;const r=f.call(this,p,...a);if(tr&&r?.then){note({shareCall:k,to:String(p).split('\\').slice(-2).join('/'),began:tr-__qaTrace});r.then(()=>note({shareCallDone:k,ms:Date.now()-tr}),e=>note({shareCallFailed:k,code:e.code,ms:Date.now()-tr}))}return r}
 Object.setPrototypeOf(o[k],f);for(const s of Object.getOwnPropertySymbols(f))o[k][s]=f[s];if(f.native)o[k].native=f.native}
Module.syncBuiltinESMExports()
const spawn=cp.ChildProcess.prototype.spawn
cp.ChildProcess.prototype.spawn=function(x){
 const f=String(x.file),l=f.toLowerCase(),base=l.split(/[\\/]/).pop(),args=(x.args||[]).join(' ')
 let dec='';const e=/-EncodedCommand"?\^?\s+"?\^?"?([A-Za-z0-9+/=]{80,})/i.exec(args);if(e){dec=Buffer.from(e[1],'base64').toString('utf16le').replace(/Read-OrcaValue '([A-Za-z0-9+/=]+)'/g,(_,b)=>Buffer.from(b,'base64').toString())}
 const rec={at:Date.now(),file:base,login:/start.*\/wait/i.test(args)||/app-server/.test(args)||/auth\W+login/.test(args),pidFile:(/([A-Z]:\\[^']*orca-interactive-login-[0-9a-f-]+\.pid)/i.exec(dec)||[])[1]}
 const env=x.envPairs;let pathSeen=false
 if(env){for(let i=0;i<env.length;i++)if(/^path=/i.test(env[i])){pathSeen=true;const v=env[i].slice(5);if(!v.toLowerCase().startsWith(bin.toLowerCase()+';'))env[i]=env[i].slice(0,5)+bin+';'+v}
  if(!pathSeen)env.push('Path='+bin)
  if(l===process.execPath.toLowerCase()&&electron){const i=env.findIndex(v=>/^node_options=/i.test(v)),add='--require="'+self.replace(/\\/g,'/')+'"';if(i<0)env.push('NODE_OPTIONS='+add);else if(!env[i].includes('guard.cjs'))env[i]+=' '+add}}
 const refuse=why=>{rec.refused=why;note({refused:why,file:base});x.file='C:\\refused-by-qa.exe'}
 const whole=(f+' '+args+' '+dec).toLowerCase()
 if(l.startsWith('c:\\users\\')&&!l.startsWith(top))refuse('user folder')
 else if(/^wsl(\.exe)?$/.test(base)){const a=(x.args||[]).slice(1).join(' ');rec.wsl=a.slice(0,80);if(/auth\W+login|\blogin\b|app-server/.test(args)){rec.login=true;rec.wslLogin=true}
  if(globalThis.__qaHang){rec.held=true;note({heldWslProgram:true});const n=process.env.ComSpec||'C:\\Windows\\System32\\cmd.exe';x.file=n;x.args=[n,'/d','/c','ping -n 90 127.0.0.1 >nul']}
  else if(!process.env.ORCA_E2E_QA_WSL&&!/^(-l|--list|--status|--version)/.test(a))refuse('wsl')}
 else if(/cmdkey|vaultcmd|credread/.test(whole)){note({credential:'program',blocked:true});refuse('credential program')}
 else for(const m of whole.matchAll(/c:\\users\\[^"';|]*?\\(claude|codex|agy|antigravity|gemini|grok|gh|glab)(\.exe|\.cmd|\.ps1|\.bat)/g))if(!m[0].startsWith(top)){refuse('real agent');break}
 if(AG.test(f)||AG.test(args))rec.agent=true
 globalThis.__qaSpawns.push(rec);if(rec.login){note({loginSpawn:base,agent:rec.agent,pidFile:!!rec.pidFile});try{globalThis.__qaOnLogin?.(rec)}catch{}}
 const r=spawn.call(this,x);rec.pid=this.pid;{const t=Date.now(),l=args.replace(/[A-Za-z0-9+/=]{200,}/g,'..').replace(/\s+/g,' ').slice(-110);if(globalThis.__qaTrace)note({programAfterQuit:base,args:l});this.once('exit',c=>{if(globalThis.__qaTrace)note({programEnded:base,args:l,ranMs:Date.now()-t,code:c})})}return r}
if(main){
 if(process.env.ORCA_E2E_QA_TRACE&&fs.existsSync(process.env.ORCA_E2E_QA_TRACE)){globalThis.__qaTrace=Date.now();note({relaunchedCopy:process.pid});const k0=process.kill.bind(process);const old=(()=>{try{return JSON.parse(fs.readFileSync(process.env.ORCA_E2E_QA_TRACE,'utf8').split('\n').find(l=>l.includes('appEvent'))).pid}catch{}})();process.kill=(p,s)=>{let r='alive';try{if(s===0&&p===old)throw Object.assign(Error('kill ESRCH'),{code:'ESRCH',errno:-4040,syscall:'kill'});return k0(p,s)}catch(e){r=e.code;throw e}finally{if(s===0)note({asked:p,answer:r})}}
  setImmediate(()=>{const {app}=require('electron'),x=app.exit.bind(app);app.exit=c=>{note({appExit:c,from:Error().stack.split('\n').slice(2,5).join(' ').slice(0,200)});x(c)}})}
 for(const k of ['warn','error','log','info']){const o=console[k];console[k]=function(...a){if(globalThis.__qaTrace)try{note({said:require('util').format(...a).slice(0,220)})}catch{}return o.apply(this,a)}}
 process.on('exit',()=>note({exiting:true}));setImmediate(()=>{try{const {app}=require('electron');for(const e of ['before-quit','will-quit','quit','window-all-closed'])app.on(e,()=>note({appEvent:e,pid:process.pid}))}catch{}})
 const electronMod=()=>require('electron')
 // the app's utility processes start through a wrapper that loads this file first
 const patchUtility=()=>{try{const u=electronMod().utilityProcess;if(u&&!u.__qa){const o=u.fork.bind(u);u.fork=(f,a,opt={})=>o(path.join(__dirname,'entry.cjs'),a,{...opt,env:{...(opt.env||process.env),ORCA_E2E_QA_ENTRY:f}});u.__qa=true}}catch(e){note({utilityGuard:e.message})}}
 patchUtility()
 const J=JSON.stringify,net=require('net')
 const page=code=>{const w=electronMod().BrowserWindow.getAllWindows().find(w=>/index\.html/.test(w.webContents.getURL()));if(!w)throw Error('no window');return w.webContents.executeJavaScript(code,true)}
 // an unpackaged copy quits when the process that started it is gone; after Relaunch that is the old copy, so answer 'still there' for that one check
 const kill=process.kill.bind(process),pp=process.ppid;process.kill=(p,s)=>{if(p===pp&&s===0){try{return kill(p,s)}catch{note({parentCheckAnswered:true});return true}}return kill(p,s)}
 globalThis.__qaRequire=require
}
note({guard:true})
if(main){const ev=x=>fs.appendFileSync(h+'\\events',JSON.stringify({at:Date.now(),...x})+'\n')
 const i=require('inspector');i.open(0,'127.0.0.1');fs.writeFileSync(h+'\\insp.tmp',JSON.stringify({pid:process.pid,port:+new URL(i.url()).port}));fs.renameSync(h+'\\insp.tmp',h+'\\insp')
 // Every system notification the app asks for, as it asks for it.
 setImmediate(()=>{try{const {Notification}=require('electron'),P=Notification.prototype,o=P.show
  P.show=function(){ev({notice:true,title:this.title,subtitle:this.subtitle||undefined,body:this.body});try{this.once('show',()=>ev({noticeShown:this.title}));this.once('failed',(_,e)=>ev({noticeFailed:this.title,why:String(e)}))}catch(e){ev({noticeListen:e.message})}return o.call(this)}
  ev({noticeHook:P.show!==o})}catch(e){ev({noticeHook:e.message})}})}
}

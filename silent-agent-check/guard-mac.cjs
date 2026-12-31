// Loaded into the installed app while it is paused before its first line; no file of the app is changed. Lets agent and credential programs run only from the test's own bin folder; counts what it turned away.
const fs=require('fs'),cp=require('child_process'),p=require('path'),h=__dirname,bin=h+'/bin/'
const note=x=>fs.appendFileSync(h+'/events',JSON.stringify({at:Date.now(),...x})+'\n')
const CRED=new Set(['security','gdbus','secret-tool','dbus-send','busctl','kwallet-query','keyctl','pass']),AG=new Set(fs.readFileSync(h+'/agents','utf8').trim().split(/\s+/))
globalThis.__qaGuard=true
function check(file,env){const f=String(file),n=p.basename(f);
 // The service manager is asked through the driver, which starts only this copy's own service, inside the service sandbox.
 if(n==='launchctl'){note({launchctl:true});return bin+'launchctl-ask'}
 if(!CRED.has(n)&&!AG.has(n))return f
 let r=f;if(!f.includes('/'))r=String(env?.PATH??process.env.PATH).split(':').map(x=>p.join(x,f)).find(x=>fs.existsSync(x))??f
 const own=r.startsWith(bin);note({lookup:n,kind:CRED.has(n)?'credentials':'agent',own});return own?f:bin+n}
const o=cp.ChildProcess.prototype.spawn
cp.ChildProcess.prototype.spawn=function(x){
 // The app starts some programs through a helper copy of itself; the helper gets this file too.
 if(x.file===process.execPath&&x.envPairs?.some(v=>v==='ELECTRON_RUN_AS_NODE=1')&&!x.args.includes(__filename)){x.args=[x.args[0],'-r',__filename,...x.args.slice(1)];note({helperGuarded:true})}
 const env=x.envPairs&&{PATH:x.envPairs.find(v=>v.startsWith('PATH='))?.slice(5)};x.file=check(x.file,env)
 const j=(x.args||[]).slice(1).join(' ');const login=/auth login/.test(j)||/cli_auth_credentials_store=file/.test(j)&&(/\blogin\b/.test(j)||/features\.plugins=false app-server$/.test(j)),r=o.call(this,x);if(login)note({loginSpawn:p.basename(String(x.file)),pid:this.pid});return r}
for(const k of ['spawnSync','execFileSync']){const q=cp[k];cp[k]=function(f,...a){return q.call(this,check(f,a.find(v=>v?.env)?.env),...a)}}
require('module').syncBuiltinESMExports()
// The pause was only for this file: without this every later worker thread would wait for a debugger that is gone.
process.execArgv=process.execArgv.filter(x=>!x.startsWith('--inspect'))
{const wt=require('worker_threads'),W=wt.Worker;wt.Worker=class Worker extends W{constructor(f,o={}){super(f,{...o,execArgv:[...(o.execArgv??[]).filter(x=>!x.startsWith('--inspect')),'-r',__filename]})}};require('module').syncBuiltinESMExports()}

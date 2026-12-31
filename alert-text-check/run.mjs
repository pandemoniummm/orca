// run.mjs <old|new> <provider-login-case> <slot>: one fresh home, one scheduled job, Orca off and on again. Loopback only, invented accounts.
import fs from 'node:fs';import path from 'node:path';import net from 'node:net';import {randomUUID,createHash} from 'node:crypto'
import {spawn,spawnSync,execFileSync} from 'node:child_process';import {setTimeout as sleep} from 'node:timers/promises';import {DatabaseSync} from 'node:sqlite'
const [build,kase,slot]=process.argv.slice(2),q=import.meta.dirname,h=path.join(q,'r',build+'-'+kase),bin=h+'/bin',mac=process.platform==='darwin'
const CO={old:process.env.CHECKOUT_OLD,new:process.env.CHECKOUT_NEW},[P,login,W]=kase.split('-'),up=W==='upgrade',mport=9500+ +slot,J=JSON.stringify
let co=CO[up?'old':build]
const T00=Date.now(),AG=fs.readFileSync(q+'/agents','utf8').trim().split(/\s+/),CRED=['security','gdbus','secret-tool','kwallet-query','keyctl']
for(const d of ['bin','real','stand','data','tmp','run','work','.claude','.codex','config','cache','share','state'])fs.mkdirSync(h+'/'+d,{recursive:true,mode:0o700})
fs.copyFileSync(q+'/guard.cjs',h+'/guard.cjs');fs.copyFileSync(q+'/agents',h+'/agents');fs.writeFileSync(h+'/events','');fs.writeFileSync(h+'/requests','');fs.writeFileSync(h+'/as-packaged','1')
{const d=JSON.parse(fs.readFileSync(`${q}/profile-${up?'old':build}.json`,'utf8'));Object.assign(d.settings,{automaticAccountSwitching:false,nativeChatAutoContinueAfterUsageLimit:W!=='off',nativeChatAutoContinueAfterUsageLimitDefaultedOn:true,nativeChatQueueFollowUps:true,botFollowUps:'queue',botsEnabled:true,agentDefaultSurface:'chat',nativeChatProviders:{claude:true,codex:true},claudeOAuthUsageEnabled:true})
 d.ui={...d.ui,contextualToursAutoEligible:false};fs.writeFileSync(h+'/data/orca-data.json',J(d))}
fs.symlinkSync(process.execPath,bin+'/node')
for(const a of [...AG,...CRED,'dbus-send','busctl','pass','xdg-open','open','browser'])if(a!=='claude'&&a!=='codex')
 fs.writeFileSync(bin+'/'+a,`#!/bin/sh\necho '{"standIn":"${a}"}' >> "${h}/events"\nexit ${a==='security'?44:/open|browser/.test(a)?0:1}\n`,{mode:0o755})
// The app asks for a notification service through this program; that one question may go to the private bus, nothing else.
if(!mac)fs.writeFileSync(bin+'/dbus-send',`#!/bin/sh\ncase "$*" in *org.freedesktop.Notifications.GetCapabilities*) exec /usr/bin/dbus-send "$@";; esac\necho '{"standIn":"dbus-send"}' >> "${h}/events"\nexit 1\n`,{mode:0o755})
// The real programs. Only signing in is a stand-in, because a login needs the provider's own page.
for(const a of ['claude','codex']){fs.symlinkSync(fs.realpathSync(`${process.env.RUNNER_TEMP}/real/node_modules/.bin/${a}`),h+'/real/'+a);fs.writeFileSync(h+'/stand/'+a,`#!${bin}/node\n`+fs.readFileSync(q+'/stand.cjs','utf8'),{mode:0o755})
 fs.writeFileSync(bin+'/'+a,`#!/bin/sh\nl=;for x in "$@"; do [ "$x" = login ] && l=1; [ "$x" = status ] && l=; done\n[ $l ] && exec "${h}/stand/${a}" "$@"\n${a==='claude'?`export ANTHROPIC_BASE_URL=http://127.0.0.1:${mport} CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 CLAUDE_CODE_MAX_RETRIES=2\n`:''}exec "${h}/real/${a}" "$@"\n`,{mode:0o755})}
for(const f of ['.zshenv','.zprofile','.zshrc','.bash_profile','.bashrc','.profile'])fs.writeFileSync(h+'/'+f,`export PATH="${bin}:$PATH"\n`)
const toml=`model = "gpt-5.4"\nmodel_provider = "mock"\nchatgpt_base_url = "http://127.0.0.1:${mport}/backend-api"\napproval_policy = "never"\nsandbox_mode = "danger-full-access"\n[model_providers.mock]\nname = "Mock"\nbase_url = "http://127.0.0.1:${mport}/v1"\nenv_key = "MOCK_OPENAI_KEY"\nwire_api = "responses"\nrequest_max_retries = 1\nstream_max_retries = 1\nsupports_websockets = false\nenv_http_headers = { "x-qa-home" = "CODEX_HOME" }\n`
fs.writeFileSync(h+'/.codex/config.toml',P==='codex'&&login==='saved'?'':toml)
if(login==='system'){const enc=o=>Buffer.from(J(o)).toString('base64url'),jwt=enc({alg:'none',typ:'JWT'})+'.'+enc({email:'Example System',exp:4102444800,'https://api.openai.com/auth':{chatgpt_account_id:'acct-system',chatgpt_plan_type:'plus',chatgpt_user_id:'u-system'}})+'.x'
 if(P==='codex')fs.writeFileSync(h+'/.codex/auth.json',J({auth_mode:'chatgpt',tokens:{id_token:jwt,access_token:jwt,refresh_token:'invented-system',account_id:'acct-system'},last_refresh:new Date().toISOString()}),{mode:0o600})
 else fs.writeFileSync(h+'/.claude/.credentials.json',J({claudeAiOauth:{accessToken:'invented-system',refreshToken:'invented-system',expiresAt:Date.now()+2592e6,scopes:['user:inference','user:profile','user:sessions:claude_code'],subscriptionType:'max',rateLimitTier:'default_claude_max_20x'}}),{mode:0o600})}
fs.writeFileSync(h+'/.claude/.claude.json',J({hasCompletedOnboarding:true,...(login==='system'&&P==='claude'?{oauthAccount:{emailAddress:'Example System',accountUuid:'qa-system',organizationUuid:'org-system',organizationName:'Example'}}:{})}))
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','2','-keyout',h+'/tls.key','-out',h+'/tls.crt','-subj','/CN=mock','-addext','subjectAltName=DNS:api.anthropic.com,DNS:chatgpt.com'],{stdio:'ignore'})
execFileSync('/bin/sh',['-c','git init -q -b main . && git -c user.name=Example -c user.email=example@example.invalid commit -q --allow-empty -m start'],{cwd:h+'/work',env:{PATH:'/usr/bin:/bin',HOME:h}})
const proxy=`http://127.0.0.1:${mport}`
const env={HOME:h,USERPROFILE:h,USER:process.env.USER,LOGNAME:process.env.USER,SHELL:mac?'/bin/zsh':'/bin/bash',LANG:'en_US.UTF-8',TMPDIR:h+'/tmp',ZDOTDIR:h,PATH:bin+':/usr/bin:/bin:/usr/sbin:/sbin',FIXTURE_ROOT:h,CLAUDE_CONFIG_DIR:h+'/.claude',CODEX_HOME:h+'/.codex',DO_NOT_TRACK:'1',MOCK_OPENAI_KEY:'invented',
 HTTP_PROXY:proxy,HTTPS_PROXY:proxy,NO_PROXY:'127.0.0.1,localhost',NODE_TLS_REJECT_UNAUTHORIZED:'0',NODE_EXTRA_CA_CERTS:h+'/tls.crt',CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1',
 ORCA_BACKGROUND_LAUNCH:'1',ORCA_E2E_HEADLESS:'1',ORCA_E2E_USER_DATA_DIR:h+'/data',ORCA_E2E_HOME_DIR:h,ORCA_DISABLE_MACOS_LOGIN_SHELL:'1',ORCA_TELEMETRY_DISABLED:'1',AGY_CLI_FORCE_FILE_TOKEN_STORAGE:'1',NODE_ENV:'development',
 ...(mac?{}:{DISPLAY:':'+(100+ +slot),BROWSER:bin+'/browser',XDG_RUNTIME_DIR:h+'/run',XDG_CONFIG_HOME:h+'/config',XDG_CACHE_HOME:h+'/cache',XDG_DATA_HOME:h+'/share',XDG_STATE_HOME:h+'/state',XDG_DATA_DIRS:h+'/none',DBUS_SESSION_BUS_ADDRESS:`unix:path=${h}/run/bus`,DBUS_SYSTEM_BUS_ADDRESS:`unix:path=${h}/nobus`})}
const clean=s=>s.replaceAll(h,'<run>').replaceAll(process.env.RUNNER_TEMP,'<temp>').replace(/\/(Users|home)\/[^/\s"]+/g,'<home>')
const log=x=>console.log(clean(J({at:Date.now()-T00,...x}))),lines=f=>fs.readFileSync(h+'/'+f,'utf8').split('\n').flatMap(l=>{try{return [JSON.parse(l)]}catch{return []}}),of=k=>lines('events').filter(e=>e[k])
async function until(f,ms=20000,every=60,what=''){const t=Date.now();for(;;){const v=await f();if(v)return v;if(Date.now()-t>ms)throw Error('deadline '+(what||String(f).slice(0,110)));await sleep(every)}}
const kids=[],foreign=new Map()
const table=()=>execFileSync('/bin/ps',['-axww','-o','pid=,command='],{encoding:'utf8',maxBuffer:5e7,env:{LC_ALL:'C',COLUMNS:'4000'}}).split('\n').flatMap(l=>{const m=/^\s*(\d+)\s+(.*)$/.exec(l);return m?[{pid:+m[1],cmd:m[2]}]:[]})
const watch=setInterval(()=>{try{for(const r of table()){const f=r.cmd.split(' ')[0];if(f[0]==='/'&&(CRED.includes(path.basename(f))||AG.includes(path.basename(f)))&&!f.startsWith(q+'/r/')&&!f.includes('/real/'))foreign.set(f,r.cmd.slice(0,120))}}catch{}},700)
const mine=()=>table().filter(r=>r.cmd.includes(h+'/')&&r.pid!==process.pid)
// What the outside says. Written whole, so a request never sees half a file.
const n=()=>Math.floor(Date.now()/1000),far=n()+3*86400;let world={release:[],codex:{usage:{weekly:{pct:20,at:far}},turn:{}},claude:{usage:{weekly:{pct:20,at:far}},turn:{}}}
const tell=(usage,turn,release)=>{if(usage)world[P].usage=usage;if(turn)world[P].turn=turn;if(release)world.release.push(release);fs.writeFileSync(h+'/ctl.tmp',J(world));fs.renameSync(h+'/ctl.tmp',h+'/ctl.json')}
tell()
const asks=()=>lines('requests').filter(r=>r.model===P&&!r.aux),usageAsks=()=>lines('requests').filter(r=>r.usage===P)
const inspPort=()=>{try{return JSON.parse(fs.readFileSync(h+'/insp','utf8')).port}catch{}},cdpPort=()=>{try{return +fs.readFileSync(h+'/data/DevToolsActivePort','utf8').split('\n')[0]}catch{}}
async function attach(port,ok=()=>true,ms=60000){
 const t=await until(async()=>{try{return (await (await fetch(`http://127.0.0.1:${port()}/json/list`,{signal:AbortSignal.timeout(3000)})).json()).find(ok)}catch{}},ms,150,'attach '+port.name)
 const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j})
 let i=0;const w=new Map();ws.onmessage=({data})=>{const m=JSON.parse(data);w.get(m.id)?.(m.result??m.error);w.delete(m.id)}
 const call=(method,params={})=>new Promise((r,j)=>{w.set(++i,r);ws.send(J({id:i,method,params}));setTimeout(()=>j(Error('no answer '+method)),30000).unref()})
 const run=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(String(r.exceptionDetails.exception?.description).slice(0,400));return r.result?.value}
 const frame=()=>new Promise(r=>ws.addEventListener('message',m=>{const x=JSON.parse(m.data);if(x.method==='Page.screencastFrame')r(x.params.data)}))
 return {call,run,frame,close:()=>new Promise(r=>{ws.onclose=r;ws.close();setTimeout(r,500)})}}
let app,page,run,launches=0,proofs=0
let started=0
async function launch(){for(const f of ['insp','data/DevToolsActivePort'])fs.rmSync(h+'/'+f,{force:true});launches++
 const exe=mac?fs.realpathSync(co+'/node_modules/electron/dist')+'/Electron.app/Contents/MacOS/Electron':co+'/node_modules/electron/dist/electron'
 const a=['--remote-debugging-port=0','-r',h+'/guard.cjs',...(mac?['--use-mock-keychain','--password-store=basic']:['--password-store=gnome-libsecret']),'--disable-background-networking','--ignore-certificate-errors','--proxy-server='+proxy,'--proxy-bypass-list=localhost,127.0.0.1',...(mac?[co,'-ApplePersistenceIgnoreState','YES']:['--ozone-platform=x11','--no-sandbox','--disable-gpu',co])]
 const out=fs.openSync(h+'/app.log','a');started=Date.now();const c=spawn(exe,a,{env,cwd:co,detached:true,stdio:['ignore',out,out]}),me={pid:c.pid};c.on('exit',(code,sig)=>{me.gone=Date.now();me.exit=code??sig});app=me
 const t0=Date.now(),early=until(()=>me.gone,95000,200).then(()=>{throw Error('app exited early '+me.exit)});early.catch(()=>{})
 await Promise.race([early,(async()=>{const main=await attach(inspPort);const e=`process.getBuiltinModule('module').createRequire(${J(co+'/x.js')})('electron')`
 page=await attach(cdpPort,x=>x.type==='page'&&/index\.html/.test(x.url));run=page.run
 await until(()=>run('!!window.__store&&!!window.api?.codexAccounts&&!!window.api?.runtime?.call&&!!document.querySelector("button")').catch(()=>false),45000)
 let proof;await until(async()=>{proof=await main.run(`(()=>{const {app,BrowserWindow}=${e},f=process.getBuiltinModule('fs'),first=c=>process.env.PATH.split(':').map(d=>d+'/'+c).find(x=>f.existsSync(x))
return {guard:globalThis.__qaGuard===true,data:app.getPath('userData')===${J(h+'/data')},home:app.getPath('home')===${J(h)},hidden:BrowserWindow.getAllWindows().every(w=>!w.isVisible()),stand_ins:f.readFileSync(${J(h+'/agents')},'utf8').trim().split(/\\s+/).every(c=>first(c)===${J(bin+'/')}+c),background:process.env.ORCA_BACKGROUND_LAUNCH==='1',group:process.getgid()===${process.getgid()}}})()`);return Object.values(proof).every(v=>v)},20000,250).catch(()=>{})
 if(!Object.values(proof).every(v=>v)){log({proof});throw Error('isolation not proven')}
 await main.close();proofs++;await page.call('Emulation.setDeviceMetricsOverride',{width:1280,height:840,deviceScaleFactor:1,mobile:false});await page.call('Emulation.setFocusEmulationEnabled',{enabled:true})
 log({ready:launches,proofOk:true,version:build==='new'?'PR':'v1.4.329',ms:Date.now()-t0})})()]);await sleep(2500)}
async function quit(){const me=app;app=null;const t=Date.now();run('window.api.app.quit()').catch(()=>{});const ok=await until(()=>me.gone,20000,50).catch(()=>0);if(!ok){try{process.kill(me.pid,'SIGKILL')}catch{};await sleep(500)}log({quit:true,ms:Date.now()-t,exit:me.exit,forced:!ok});await sleep(800)}
const rpc=async(method,params={},orch)=>{const r=await run(`window.api.runtime.call(${J({method,params,...(orch?{orchestration:{contractVersion:1,requestId:randomUUID()}}:{})})})`);if(!r||r.ok===false)throw Error(method+' '+J(r?.error??r).slice(0,300));return r.result??r}
// A person's hands: real pointer and key events inside the page, never the desktop's.
const at=async js=>run(`(()=>{const e=${js};if(!e)return null;e.scrollIntoView?.({block:'nearest'});const r=e.getBoundingClientRect();return r.width?[r.x+r.width/2,r.y+r.height/2]:null})()`)
async function click(js,what,ms=12000){const [x,y]=await until(()=>at(js),ms,150,'to click: '+what);for(const type of ['mouseMoved','mousePressed','mouseReleased'])await page.call('Input.dispatchMouseEvent',{type,x,y,button:type==='mouseMoved'?'none':'left',clickCount:type==='mouseMoved'?0:1});await sleep(350)}
const shown=`(e=>e.checkVisibility()&&e.getBoundingClientRect().width>0)`
const byText=t=>`(()=>{const w=document.createTreeWalker(document.body,4);for(let x;x=w.nextNode();){const e=x.parentElement;if(x.data.trim()===${J(t)}&&e&&(${shown})(e))return e}})()`
const box=`[...document.querySelectorAll('[data-native-chat-composer-scope] [contenteditable=true]')].find(${shown})`
const key=async(k,code)=>{for(const type of ['keyDown','keyUp'])await page.call('Input.dispatchKeyEvent',{type,key:k,code:k,windowsVirtualKeyCode:code,...(k==='Enter'&&type==='keyDown'?{text:'\r'}:{})})}
async function say(text){await click(box,'message box',15000);await page.call('Input.insertText',{text});await sleep(250);await key('Enter',13);await sleep(700);const left=await run(`${box}?.innerText.trim()??''`);if(left.includes(text)){await key('Enter',13);await sleep(500)}}
const open=async name=>{for(let i=0;;i++){try{await click(byText(name),name);await until(()=>at(box),7000,150,'chat of '+name);return}catch(e){log({openAgain:e.message,page:(await run('document.body.innerText')).replace(/\s+/g,' ').slice(0,500)});if(i===2)throw e;if(i===1&&sid)await rpc('agentSession.reveal',{sessionId:sid}).catch(x=>log({reveal:x.message}))}}}
async function shot(name){try{for(const t of ['Later','No thanks']){const xy=await at(byText(t)).catch(()=>null);if(xy)await click(byText(t),t,2000).catch(()=>{})}await sleep(400);const r=await Promise.race([page.call('Page.captureScreenshot',{format:'png',fromSurface:true}),sleep(6000)])??await (async()=>{const got=page.frame();await page.call('Page.startScreencast',{format:'png',maxWidth:1280,maxHeight:840});await run('document.body.style.outline="0px solid";true');const data=await Promise.race([got,sleep(6000)]);await page.call('Page.stopScreencast');return data&&{data}})();if(r?.data)fs.writeFileSync(`${process.env.OUT_DIR}/${build}-${kase}-${name}.png`,Buffer.from(r.data,'base64'));log({shot:name,ok:!!r?.data})}catch(e){log({shot:name,error:e.message})}}
const card=()=>run(`(()=>{const t=s=>{const e=[...document.querySelectorAll(s)].find(${shown});return e?e.innerText.replace(/\\s+/g,' ').trim().slice(0,160):null};return {card:t('[data-native-chat-usage-card]'),clock:[...document.querySelectorAll('[data-native-chat-usage-card] button')].map(b=>b.getAttribute('aria-label')).filter(Boolean),queue:t('[data-native-chat-queue]')}})()`)
// The saved conversation, read from the app's own file.
function saved(sid){for(const f of fs.readdirSync(h+'/data',{recursive:true}).filter(f=>/\.(db|sqlite3?)$/.test(f))){let db;try{db=new DatabaseSync(h+'/data/'+f,{readOnly:true});if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='journal_items'").get())continue
 const rows=db.prepare('SELECT kind,message_role role,lifecycle_state state,payload_json p FROM journal_items WHERE session_id=? AND hidden=0 ORDER BY sequence,sequence_index,ordinal').all(sid),out=[]
 for(const r of rows){const p=JSON.parse(r.p);const s=r.p,m=[...new Set(s.match(/\bQA[A-Z]{4,}\b/g)??[])];const u=/"usageLimit":(\{.*?\}(?:\]\})?)/.exec(s)
  if(r.kind==='turn')out.push('turn:'+(p.outcome??p.body?.outcome??p.state??p.body?.state??r.state));else if(r.role==='user')out.push('user:'+(/Continue where/.test(s)?'continue':m.join('+')||'other '+J(p).replace(/<[^>]*>/g,' ').slice(0,140)));else if(r.kind==='status'&&/usageLimitReached/.test(s))out.push('limit:'+J(p.failure?.usageLimit??p.body?.failure?.usageLimit??u?.[1]??null))}
 const rec=db.prepare('SELECT record_json r FROM agent_session_records WHERE session_id=?').get(sid);const rj=rec?JSON.parse(rec.r):{}
 return {rows:out,cancel:rj.usageLimitContinueCancel?true:undefined,account:rj.launchedAccount?.route??(rj.launchedAccount?'saved':undefined)}}catch(e){if(!/no such/.test(e.message))log({db:f,error:e.message.slice(0,120)})}finally{try{db?.close()}catch{}}}return null}
let sid
// The saved runs, read from the app's own profile file.
const found={},find=(name,re)=>{if(found[name])return found[name];const walk=d=>{let l=[];try{l=fs.readdirSync(d,{withFileTypes:true})}catch{return}for(const e of l)if(!e.isDirectory()&&re.test(e.name))return d+'/'+e.name;for(const e of l)if(e.isDirectory()){const x=walk(d+'/'+e.name);if(x)return x}};return found[name]=walk(h+'/data')}
const profileDb=()=>find('profile',/^profile-state\.db$/)
// What the chat's own file says, and when it changed: turn state and the state of the job's message.
const chatNow=()=>{for(const f of fs.readdirSync(h+'/data').filter(f=>/\.db$/.test(f))){let d;try{d=new DatabaseSync(h+'/data/'+f,{readOnly:true});if(!d.prepare("SELECT 1 FROM sqlite_master WHERE name='journal_items'").get())continue
 const t=d.prepare("SELECT payload_json p FROM journal_items WHERE session_id=? AND hidden=0 AND kind='turn' ORDER BY sequence").all(sid).map(x=>{const p=JSON.parse(x.p);return (p.outcome??p.body?.outcome??p.state??p.body?.state)});const answer=d.prepare("SELECT count(*) n FROM journal_items WHERE session_id=? AND payload_json LIKE '%QAANSWER%'").get(sid).n
 const msg=d.prepare('SELECT dispatch_state x FROM journal_submission_attempts WHERE session_id=? AND current=1').all(sid).map(x=>x.x);return {turns:t,answerSaved:answer>0,message:msg}}catch{}finally{try{d?.close()}catch{}}}}
function withDb(write,f){const p=profileDb();if(!p)return null;const d=new DatabaseSync(p,write?{}:{readOnly:true});try{d.exec('PRAGMA busy_timeout=3000');return f(d)}finally{d.close()}}
const runs=()=>{try{return withDb(false,d=>d.prepare('SELECT payload FROM profile_state_automation_runs ORDER BY ordinal').all().map(r=>JSON.parse(r.payload)))??[]}catch(e){return []}}
const sha=x=>createHash('sha256').update(x).digest('hex')
// "7 hours later": only this run's start fields. createdAt and scheduledFor stay: they name the run and its message.
const FIELDS=['startedAt','dispatchedAt','launchedAt'],H7=7*3600e3
const shift=id=>withDb(true,d=>{const rows=d.prepare('SELECT run_id,payload FROM profile_state_automation_runs ORDER BY ordinal').all(),meta=d.prepare('SELECT presence,content_hash FROM profile_state_automation_runs_meta').get(),agg=l=>sha('['+l.map(x=>x.payload).join(',')+']');if(meta.presence!=='array'||agg(rows)!==meta.content_hash)throw Error('saved runs not in the expected form '+meta.presence)
 const row=rows.find(r=>r.run_id===id),o=JSON.parse(row.payload),changed={};for(const f of FIELDS)if(typeof o[f]==='number'){changed[f]=[o[f],o[f]-H7];o[f]-=H7}
 row.payload=J(o);d.exec('BEGIN IMMEDIATE');d.prepare('UPDATE profile_state_automation_runs SET payload=?,content_hash=? WHERE run_id=?').run(row.payload,sha(row.payload),id);d.prepare('UPDATE profile_state_automation_runs_meta SET content_hash=?').run(agg(rows));d.exec('COMMIT')
 log({movedBack7h:changed,untouched:{createdAt:o.createdAt,scheduledFor:o.scheduledFor},statusThen:o.status});return true})
const FINAL=/^(completed|dispatch_failed|skipped)/,brief=r=>r&&({status:r.status,errorCode:r.errorCode??undefined,error:r.error??undefined,answer:r.outputSnapshot?.content?.trim().slice(0,160)})
const jobs=()=>lines('requests').filter(r=>r.model===P&&r.job),chatState=async()=>(await rpc('agent.show',{id:sid}).catch(e=>({places:[{state:'? '+e.message.slice(0,80)}]})))?.places?.[0]?.state
const agents=()=>mine().filter(r=>r.cmd.includes(h+'/real/')).map(r=>r.cmd.replace(/\s+/g,' ').split(' ').slice(0,3).join(' ').slice(-90))
async function openList(name){await click(byText('Automations'),'Automations');await click(byText(name),name,15000);await sleep(1800)}
const phone=async()=>{for(const p of [{lastSeenSeq:0,includeDesktopSuppressed:true},{lastSeenSeq:0}]){try{return (await rpc('notifications.getMissedSince',p)).notifications}catch(e){phone.why=e.message.slice(0,160)}}return []}
async function account(tag){
 const A=`window.api.${P}Accounts`,c=of('link').length;await run(`window.r=null;${A}.add({runtime:'host'}).then(()=>window.r='ok',e=>window.r='no: '+String(e.message||e).slice(0,200));true`)
 await until(()=>of('link').length>c,25000,40,'sign-in page');await sleep(200);fs.writeFileSync(h+'/approve',tag);const r=await until(()=>run('window.r'),25000)
 const l=await run(`${A}.list().then(x=>({n:x.accounts.length,id:x.accounts.at(-1)?.id,active:x.activeAccountId}))`);if(l.active!==l.id)await run(`${A}.select({accountId:${J(l.id)}}).then(()=>true)`)
 // The saved Codex home must point at the mock like the person's own one does.
 let wrote=0;if(P==='codex'){if(tag==='Bea')fs.writeFileSync(h+'/.codex/config.toml',toml);for(const e of fs.readdirSync(h+'/data/codex-accounts')){const f=`${h}/data/codex-accounts/${e}/home`;if(fs.existsSync(f)&&!(fs.existsSync(f+'/config.toml')&&/"mock"/.test(fs.readFileSync(f+'/config.toml','utf8')))){fs.writeFileSync(f+'/config.toml',toml);wrote++}}}
 log({account:r,...l,active:l.active===l.id?'yes':'picked',configWritten:wrote});await sleep(800)}

// The alerts, as the app asks the system for them, and what it hands to a paired phone.
let took=0,seenPhone=new Set()
const clean1=x=>String(x??'')
async function alerts(){const d=of('notice').slice(took);took+=d.length;const p=[];for(const e of await phone()){const k=String(e.notificationSeq??J(e));if(!seenPhone.has(k)){seenPhone.add(k);p.push(e)}}return {computer:d.map(e=>[e.title,...(e.subtitle?['subtitle: '+e.subtitle]:[]),clean1(e.body)]),phone:p.map(e=>[e.title,clean1(e.body)])}}
const results=[],stateOf=async id=>(await rpc('agent.show',{id}).catch(e=>({places:[{state:'? '+e.message.slice(0,80)}]})))?.places?.[0]?.state
const calm=(id,ms=90000)=>until(async()=>{const s=await stateOf(id);return s&&!/working|running|starting/.test(s)},ms,300,'chat at rest')
const lastTurn=id=>{const x=saved(id)?.rows??[];return x.slice(-3)}
const ruledSoFar=m=>lines('requests').filter(r=>r.ruled&&r.mark===m)
async function record(name,id,mark,wait=4500){await calm(id).catch(e=>log({never:name}));await sleep(wait);const a=await alerts(),x={ALERT:name,...a,ended:saved(id)?.rows.filter(t=>t.startsWith('turn:')).at(-1),requests:ruledSoFar(mark).map(r=>r.act).join(','),rightChat:inChat(id,mark)};results.push(x);log(x);return a}
const DAY=86400,todayAt=()=>{const t=n()+7500,same=new Date(t*1000).toDateString()===new Date().toDateString();return Math.ceil((same?t:n()+1500)/60)*60}
const banner=async f=>{if(mac)return;await sleep(500);const p=spawnSync('/usr/bin/import',['-window','root',`${process.env.OUT_DIR}/${build}-${kase}-${f}.png`],{env:{...env,PATH:'/usr/bin:/bin'},timeout:15000,encoding:'utf8'});if(p.status!==0)log({picture:p.stderr.slice(0,200)})}
async function chat(text,tab){const r=await rpc('agent.launch',{agent:P,target:{kind:'existing',worktree:'path:'+h+'/work'},surface:'chat',prompt:{text,delivery:'submit'},presentation:'focused'});const f=J(r),id=/"sessionId":"([^"]+)"/.exec(f)?.[1];log({launched:f.slice(0,300)});if(!id)throw Error('no chat id');return id}
const tabOf=async id=>{const l=await rpc('session.tabs.list',{worktree:'path:'+h+'/work'});const t=(l.tabs??l.snapshot?.tabs??[]).find(t=>J(t).includes(id));return t&&(t.id??t.tabId)}
const front=async id=>{const there=()=>run(`!!(${box})`);if(!await there()){await click(byText('main'),'workspace',8000);await sleep(1200)}
 if(!await tabOf(id)){await rpc('agentSession.reveal',{sessionId:id}).catch(e=>log({reveal:e.message.slice(0,120)}));await until(()=>tabOf(id),12000,300,'tab back')}
 const t=await tabOf(id);for(const x of [{navigation:'all',intent:'user'},{intent:'user'},{}])try{await rpc('session.tabs.activate',{worktree:'path:'+h+'/work',tabId:t,...x});break}catch(e){log({activate:e.message.slice(0,160)})}
 await sleep(1300);await until(()=>at(box),15000,150,'message box')}
const inChat=(id,mark)=>{for(const f of fs.readdirSync(h+'/data').filter(f=>/\.db$/.test(f))){let d;try{d=new DatabaseSync(h+'/data/'+f,{readOnly:true});if(!d.prepare("SELECT 1 FROM sqlite_master WHERE name='journal_items'").get())continue;return d.prepare("SELECT count(*) n FROM journal_items WHERE session_id=? AND kind='message' AND message_role='user' AND payload_json LIKE ?").get(id,'%'+mark+' %').n>0}catch{}finally{try{d?.close()}catch{}}}}
async function A(){await launch();const SW=W==='switch',R={
  QAOK:{},QALTODAY:{fail:'limit',kind:'session',at:todayAt()},QALDAYS:{fail:'limit',kind:'weekly',at:Math.ceil((n()+3*DAY)/3600)*3600},QALNONE:{fail:'limit',kind:'session',at:null},
  QAOVER:{fail:'overload'},QAAPI:{fail:'api'},QAAUTH:{fail:'auth'},QACTX:{fail:'context'},QAHALFL:{fail:'limit',kind:'session',at:todayAt(),half:true},QAHALFO:{fail:'overload',half:true},
  QASTOP:{never:true},QARETRY:{fail:'api',once:true},QATWOA:{fail:'limit',kind:'weekly',at:Math.ceil((n()+3*DAY)/3600)*3600},QATWOB:{fail:'overload'},QASWITCH:{fail:'limit',kind:'session',at:todayAt(),firstAccount:true}}
 for(const k of ['QALTODAY','QALDAYS','QALNONE','QAOVER','QAOK'])R[k+'X']={...R[k],hold:true}
 world.rules=R;tell()
 log({marks:Object.fromEntries(Object.entries(R).filter(([,x])=>x.at).map(([k,x])=>[k,new Date(x.at*1000).toString()])),clock:new Date().toString()})
 log({settings:await run(`window.api.settings.set({agentDefaultSurface:'chat',nativeChatProviders:{claude:true,codex:true},automaticAccountSwitching:${SW}}).then(()=>window.api.settings.get()).then(s=>({switching:s.automaticAccountSwitching,autoContinue:s.nativeChatAutoContinueAfterUsageLimit,notifications:s.notifications}))`),hook:of('noticeHook').map(e=>e.noticeHook)})
 if(SW){await account('Ada');await account('Bea');await run(`window.api.${P}Accounts.list().then(async x=>{await window.api.${P}Accounts.select({accountId:x.accounts[0].id});return true})`);log({accounts:await run(`window.api.${P}Accounts.list().then(x=>({n:x.accounts.length,active:x.accounts.findIndex(a=>a.id===x.activeAccountId)}))`)});await sleep(1500)}
 await run(`window.api.repos.add({path:${J(h+'/work')},kind:'git'}).then(()=>true)`);await sleep(1500)
 await page.call('Emulation.setFocusEmulationEnabled',{enabled:false});await sleep(500)
 if(W==='bots'){return BOTS()}
 const one=await chat('QAOK plant the first bed');await until(()=>ruledSoFar('QAOK').length,60000,200,'first message at the model');await record('ends well',one,'QAOK');log({windowFocused:await run('document.hasFocus()')})
 const step=async(name,mark,text)=>{await front(one);await page.call('Emulation.setFocusEmulationEnabled',{enabled:true});await say(mark+' '+text);await page.call('Emulation.setFocusEmulationEnabled',{enabled:false});await until(()=>ruledSoFar(mark).length,45000,100,mark+' at the model')}
 const go=async(name,mark,text,o={})=>{try{await step(name,mark,text);if(o.stop){await sleep(1500);await click(`[...document.querySelectorAll('button[aria-label="Stop the agent"]')].find(${shown})`,'Stop',8000)}await sleep(600);if(o.shot){await until(()=>of('notice').length>took,60000,100,'banner').catch(()=>{});await banner(o.shot)}await record(name,one,mark,o.wait)}catch(e){log({stepFailed:name,why:e.message.slice(0,300)})}}
 if(SW){await go('limit, second account goes on','QASWITCH','water the ferns',{wait:20000});log({switchedTo:ruledSoFar('QASWITCH').map(r=>r.acc),last:lastTurn(one)});await shot('switch')}
 else{
  await go('limit today','QALTODAY','water the ferns',{shot:'limit-today'});await go('limit in days','QALDAYS','trim the hedge',{shot:'limit-days'});await go('limit without a time','QALNONE','feed the roses')
  await go('overloaded','QAOVER','sweep the path');await go('API error','QAAPI','rake the leaves');await go('begun, then limit','QAHALFL','count the pots');await go('begun, then overloaded','QAHALFO','check the gate')
  await go('stopped by the person','QASTOP','paint the fence',{stop:true});await go('retry that works','QARETRY','mow the lawn');await go('two in a row: first','QATWOA','wash the tools');await go('two in a row: second','QATWOB','fold the net')
  await go('not signed in','QAAUTH','lock the shed');await shot('chat')
  // An ordinary chat whose tab is closed while it works.
  const two=await chat('QAOK plant the second bed');await sleep(1000);await until(async()=>ruledSoFar('QAOK').length>=2,60000,200);await calm(two);await sleep(3000);await alerts()
  for(const [name,mark] of [['no tab: limit today','QALTODAYX'],['no tab: limit in days','QALDAYSX'],['no tab: limit without a time','QALNONEX'],['no tab: overloaded','QAOVERX'],['no tab: ends well','QAOKX']])try{
   await front(two);await page.call('Emulation.setFocusEmulationEnabled',{enabled:true});await say(mark+' look at the pond');await page.call('Emulation.setFocusEmulationEnabled',{enabled:false});await until(()=>ruledSoFar(mark).length,45000,100,mark);const t=await tabOf(two);if(t)await rpc('session.tabs.close',{worktree:'path:'+h+'/work',tabId:t,reason:'user',force:true}).catch(e=>log({close:e.message.slice(0,200)}));else log({noTabFound:true});await sleep(1500);const gone=!(await tabOf(two)),st=await stateOf(two);log({tabClosed:gone,stateAfterClose:st});tell(null,null,'go:'+mark);await sleep(800);await record(name,two,mark)}catch(e){log({stepFailed:name,why:e.message.slice(0,300)})}
  if(P==='claude'){const three=await chat('QAOK plant the third bed');await until(()=>ruledSoFar('QAOK').length>=3,60000,200);await calm(three);await sleep(3000);await alerts();try{await front(three);await page.call('Emulation.setFocusEmulationEnabled',{enabled:true});await say('QACTX read the whole garden book');await page.call('Emulation.setFocusEmulationEnabled',{enabled:false});await until(()=>ruledSoFar('QACTX').length,45000,100);await sleep(1500);await record('context full',three,'QACTX',9000);log({last:lastTurn(three)})}catch(e){log({stepFailed:'context full',why:e.message.slice(0,300)})}}}
 finish()}
async function BOTS(){const d=new Date(Date.now()+75000),m=d.getUTCMinutes(),L=[['Fern','Water the ferns','QALTODAY','bot: limit today'],['Moss','Trim the hedge','QALDAYS','bot: limit in days'],['Ivy','Feed the roses','QALNONE','bot: limit without a time'],['Reed','Sweep the path','QAOVER','bot: overloaded']],made=[]
 for(const [name] of L){const b=(await rpc('bots.create',{name,agent:P})).bot,home=(await rpc('bots.chat.open',{botId:b.id})).sessionId;made.push(b.id);await calm(home,60000).catch(()=>{})}await sleep(5000);await alerts()
 const d2=new Date(Date.now()+65000),mm=d2.getUTCMinutes();for(let i=0;i<L.length;i++)await rpc('automation.create',{name:L[i][1],prompt:L[i][2]+' '+L[i][1].toLowerCase(),agentId:P,rrule:[mm,(mm+14)%60].sort((x,y)=>x-y).join(',')+' * * * *',dtstart:Date.now()-120000,timezone:'UTC',enabled:true,bot:{botId:made[i],runsIn:'new',resultsTo:'chat'}})
 await until(()=>L.every(x=>ruledSoFar(x[2]).length),220000,200,'all four runs at the model');await until(()=>of('notice').length>took,60000,100,'banner').catch(()=>{});await sleep(700);await banner('bots');await sleep(20000);const a=await alerts()
 for(const [name,,mark,label] of L){const f=x=>x.filter(t=>t[0].startsWith(name)),x={ALERT:label,computer:f(a.computer),phone:f(a.phone),requests:ruledSoFar(mark).map(r=>r.act).join(',')};results.push(x);log(x)}log({allInOrder:a});finish()}
function finish(){log({shown:of('noticeShown').length,refusedBySystem:[...new Set(of('noticeFailed').map(e=>e.why))]});log({RESULT:kase,build:build==='new'?'PR':'v1.4.329',steps:results.length})}
const n_=()=>Date.now()/1000
if(P==='shifttest'){fs.mkdirSync(h+'/data/x',{recursive:true});const d=new DatabaseSync(h+'/data/x/profile-state.db');d.exec('PRAGMA journal_mode=WAL;CREATE TABLE profile_state_automation_runs(run_id TEXT PRIMARY KEY,ordinal INTEGER,payload TEXT,content_hash TEXT);CREATE TABLE profile_state_automation_runs_meta(domain TEXT,presence TEXT,content_hash TEXT)');const rows=['a','b'].map((id,i)=>[id,i,J({id,status:'dispatched',createdAt:1e12,scheduledFor:1e12,startedAt:null,dispatchedAt:1e12+5,launchedAt:1e12+5})]);for(const x of rows)d.prepare('INSERT INTO profile_state_automation_runs VALUES(?,?,?,?)').run(...x,sha(x[2]));d.prepare("INSERT INTO profile_state_automation_runs_meta VALUES('automationRuns','array',?)").run(sha('['+rows.map(x=>x[2]).join(',')+']'));d.close();shift('b');shift('b');log({runs:runs()});process.exit()}
if(P==='iso'){ // before any app: shells, names, network and the guard itself
 const sh=mac?'/bin/zsh':'/bin/bash',bad=AG.filter(a=>spawnSync(sh,['-ilc','command -v '+a],{env,encoding:'utf8'}).stdout.trim().split('\n').at(-1)!==bin+'/'+a)
 const out=await new Promise(r=>net.connect({host:'1.1.1.1',port:443,timeout:4000}).on('error',e=>r(e.code)).on('timeout',()=>r('timeout')).on('connect',()=>r('CONNECTED')))
 fs.mkdirSync(h+'/outside');fs.writeFileSync(h+'/outside/codex',`#!/bin/sh\ntouch ${h}/ESCAPED\n`,{mode:0o755})
 const g=spawnSync(process.execPath,['-r',q+'/guard.cjs','-e',`const c=require('child_process');c.spawnSync('${h}/outside/codex',['--version']);c.spawn('${h}/outside/codex',['--version']).on('exit',()=>{try{c.execFileSync('/usr/bin/security',['list-keychains'])}catch(e){console.log('security',e.status)}})`],{env,encoding:'utf8'})
 const blocked=of('lookup').filter(e=>!e.own).length,ok=!bad.length&&out!=='CONNECTED'&&blocked===3&&!fs.existsSync(h+'/ESCAPED')&&/security 44/.test(g.stdout)
 log({isolationBeforeAnyApp:ok,agentNames:AG.length,namesNotOurs:bad,outside:out,guardSelfTestBlocked:blocked,guardOut:g.stdout.slice(0,200)+g.stderr.slice(0,300),realHomeAgents:['.claude','.codex','.gemini'].filter(x=>fs.existsSync(process.env.HOME+'/'+x))});process.exit(ok?0:1)}
let rc=0
process.on('uncaughtException',e=>{log({driverError:'crash '+e.message.slice(0,300)});for(const r of [...mine(),...kids])try{process.kill(r.pid,'SIGKILL')}catch{};process.exit(5)})
try{
 if(!mac){ // A bus of its own that can start nothing, and a real keyring on it that is empty.
  fs.writeFileSync(h+'/bus.conf',`<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">\n<busconfig><type>session</type><listen>unix:path=${h}/run/bus</listen><auth>EXTERNAL</auth><policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`)
  kids.push(spawn('/usr/bin/dbus-daemon',['--config-file='+h+'/bus.conf','--nofork'],{env,stdio:'ignore'}));await until(()=>fs.existsSync(h+'/run/bus'),8000)
  const k=spawn('/usr/bin/gnome-keyring-daemon',['--unlock','--components=secrets','--foreground'],{env,stdio:['pipe','ignore','ignore']});kids.push(k);k.stdin.end('invented\n');await sleep(700)
  kids.push(spawn('/usr/bin/Xvfb',[env.DISPLAY,'-screen','0','1280x800x24','-nolisten','tcp','-ac'],{stdio:'ignore'}));await sleep(900)
  fs.writeFileSync(h+'/dunstrc','[global]\nfont = DejaVu Sans 11\nwidth = 420\norigin = top-right\noffset = 20x20\nword_wrap = yes\nformat = "<b>%s</b>\\n%b"\nframe_width = 1\n[urgency_normal]\nbackground = "#222222"\nforeground = "#ffffff"\ntimeout = 12\n')
  const du=spawn('/usr/bin/dunst',['-conf',h+'/dunstrc','-print'],{env,stdio:['ignore',fs.openSync(h+'/dunst.log','a'),fs.openSync(h+'/dunst.log','a')]});kids.push(du);await sleep(900);log({ownKeyring:k.exitCode===null,ownNotificationService:du.exitCode===null})}
 kids.push(spawn(process.execPath,[q+'/mock.mjs',String(mport),h],{stdio:'ignore'}));await until(()=>lines('requests').some(r=>r.listening),8000)
 await Promise.race([A(),sleep(1500000).then(()=>{throw Error('case took over 25 minutes')})])
}catch(e){rc=4;log({driverError:e.message.slice(0,500)});try{log({page:(await run('document.body.innerText')).replace(/\s+/g,' ').slice(0,1500)});await shot('error');log({requests:lines('requests').filter(r=>!r.other).slice(-12),saved:sid&&saved(sid)})}catch{}}
if(app)await quit().catch(()=>{})
fs.writeFileSync(`${process.env.OUT_DIR}/${build}-${kase}.requests`,clean(lines('requests').filter(r=>!r.other).map(J).join('\n')))
fs.writeFileSync(`${process.env.OUT_DIR}/${build}-${kase}.app`,clean(fs.existsSync(h+'/app.log')?fs.readFileSync(h+'/app.log','utf8').split('\n').filter(l=>!/dbus\/|gvt1/.test(l)).join('\n').slice(-60000):''))
clearInterval(watch);const c={};for(const e of of('lookup')){const k=`${e.kind}:${e.lookup}:${e.own?'own':'turned away'}`;c[k]=(c[k]??0)+1}
const refusedNet={};for(const r of lines('requests'))if(r.refused)refusedNet[r.refused]=(refusedNet[r.refused]??0)+1
const rest=mine().filter(r=>!kids.some(k=>k.pid===r.pid));log({lookups:c,notOurProgramsSeen:[...foreign.values()],refusedByMock:refusedNet,broken:lines('requests').filter(r=>r.broken).slice(0,3),launches,proofs,seconds:Math.round((Date.now()-T00)/1000),processesToEnd:rest.length})
for(const r of [...rest,...kids])try{process.kill(r.pid,'SIGKILL')}catch{}
if(rc)console.log(clean(fs.existsSync(h+'/app.log')?fs.readFileSync(h+'/app.log','utf8').slice(-5000):''))
process.exit(rc)

// mock.mjs <port> <folder>: the only "outside" there is. Model and usage answers for Codex and Claude, told by <folder>/ctl.json; every request goes to <folder>/requests.
// Plain HTTP for the programs, and CONNECT for the two usage hosts Orca asks itself. Anything else is refused and written down.
import http from 'node:http';import tls from 'node:tls';import fs from 'node:fs';import zlib from 'node:zlib'
const [port,h]=[+process.argv[2],process.argv[3]],J=JSON.stringify
const log=x=>fs.appendFileSync(h+'/requests',J({at:Date.now(),...x})+'\n'),ctl=()=>JSON.parse(fs.readFileSync(h+'/ctl.json','utf8'))
const wire=ev=>ev.map(([e,d])=>`event: ${e}\ndata: ${J(d)}\n\n`).join(''),open200=(res,head={})=>res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-cache',...head})
const sse=(res,ev,head)=>{if(!res.headersSent)open200(res,head);res.end(wire(ev.slice(res.begun??0)))}
// An agent at work has already said something: the first words go out at once, the rest when the driver lets go.
const FIRST='Looking at the ferns. ',begin=(res,ev,n)=>{open200(res);res.write(wire(ev));res.begun=n}
const texts=c=>typeof c==='string'?[c]:Array.isArray(c)?c.filter(b=>typeof b?.text==='string').map(b=>b.text):[]
const wrap=t=>/^\s*<(environment_context|permissions|user_instructions|system-reminder|collaboration_mode|skills|plugins|apps)/.test(t)||t.startsWith('# AGENTS.md')
const last=l=>{for(let i=l.length-1;i>=0;i--){if(l[i]?.role!=='user')continue;const t=texts(l[i].content).filter(x=>x.trim()&&!wrap(x));if(t.length)return t.at(-1).trim()}return ''}
const marks=t=>[...new Set(t.match(/\bQA[A-Z]+[0-9A-Z]*\b/g)??[])]
const who=q=>{const a=String(q.headers.authorization??'')+String(q.headers['chatgpt-account-id']??'')+String(q.headers['x-qa-home']??'');let j='';try{j=Buffer.from(a.split('.')[1]??'','base64url').toString()}catch{};return /saved|codex-accounts/i.test(a+j)?'saved':/system|\.codex/.test(a+j)?'system':'?'}
const iso=s=>new Date(s*1000).toISOString(),n=()=>Math.floor(Date.now()/1000);let seq=0
const lastAll=l=>{for(let i=l.length-1;i>=0;i--)if(l[i]?.role==='user'){const t=texts(l[i].content).join('\n');if(t.trim()&&!/^\s*(<environment_context|# AGENTS.md|<permissions)/.test(t))return t}return ''},job=l=>/QAJOB/.test(lastAll(l)),carried=l=>l.filter(m=>m?.role==='user').flatMap(m=>texts(m.content)).filter(t=>!/^\s*(<system-reminder>|# AGENTS|<environment)/.test(t)).flatMap(marks).filter(m=>/^QA(ONE|TWO|THREE)$/.test(m)),reply=(t,j)=>j?'The ferns are watered and look fine. QAANSWER':marks(t).filter(m=>/^QA(ONE|TWO|THREE)$/.test(m)).map(m=>'Here is ANSWER'+m.slice(2)+'.').join(' ')||'Done.',nameOf=(m,t)=>m.hold==='mark'?'go:'+(marks(t).at(-1)??'none'):m.hold
function answer(q,res,body){
 const u=(q.url??'/').split('?')[0],c=ctl(),acc=who(q)
 if(q.method==='GET'&&/\/usage$/.test(u)){const p=u.includes('/oauth/')?'claude':'codex',z=c[p].usage
  log({usage:p,acc,grants:/cedar/.test(q.url)||undefined,told:z})
  if(z.fail){res.writeHead(z.fail,{'content-type':'application/json'});return res.end('{"error":"mock"}')}
  const w=(x,sec)=>x==null?null:{used_percent:x.pct,limit_window_seconds:sec,reset_at:x.at,reset_after_seconds:Math.max(1,x.at-n())},k=x=>x==null?null:{utilization:x.pct,resets_at:iso(x.at)}
  res.writeHead(200,{'content-type':'application/json'})
  if(p==='claude')return res.end(J({five_hour:k(z.session),seven_day:k(z.weekly)}))
  // A plan with only a weekly limit reports it in the first place, as Codex does.
  const [a,b]=z.session?[w(z.session,18000),w(z.weekly,604800)]:[w(z.weekly,604800),null]
  return res.end(J({plan_type:'plus',rate_limit:{allowed:true,limit_reached:false,primary_window:a,secondary_window:b}}))}
 if(q.method==='POST'&&/count_tokens$/.test(u)){res.writeHead(200,{'content-type':'application/json'});return res.end('{"input_tokens":12}')}
 if(q.method==='POST'&&/\/v1\/messages$/.test(u)){const p=JSON.parse(body),isJob=job(p.messages??[]),t=last(p.messages??[]),aux=!(p.tools?.length>2)||t==='Hi'||t.startsWith('[SUGGESTION MODE')||t.includes('NO_PREDICTION'),m=c.claude.turn,id='msg_'+ ++seq
  const go=()=>{const m=ctl().claude.turn,lim=!aux&&m.limit
   log({model:'claude',acc,aux:aux?(/SUGGESTION MODE|NO_PREDICTION/.test(t)?'next-message guess':true):undefined,status:lim?429:200,job:(isJob&&!aux)||undefined,nobodyListening:res.destroyed||undefined,kind:lim||undefined,marks:marks(t),cont:/(^|\n)Continue where you left off/.test(t)||undefined,last:aux?undefined:t.slice(-160),tools:aux?undefined:p.tools?.length})
   if(lim){const at=String(m.at),x={'anthropic-ratelimit-unified-status':'rejected','anthropic-ratelimit-unified-reset':at,'x-should-retry':'false','anthropic-ratelimit-unified-overage-status':'rejected','anthropic-ratelimit-unified-overage-disabled-reason':'org_level_disabled'}
    if(lim==='session')Object.assign(x,{'anthropic-ratelimit-unified-representative-claim':'five_hour','anthropic-ratelimit-unified-5h-status':'rejected','anthropic-ratelimit-unified-5h-reset':at,'anthropic-ratelimit-unified-5h-utilization':'1.0'})
    if(lim==='weekly')Object.assign(x,{'anthropic-ratelimit-unified-representative-claim':'seven_day','anthropic-ratelimit-unified-7d-status':'rejected','anthropic-ratelimit-unified-7d-reset':at,'anthropic-ratelimit-unified-7d-utilization':'1.0'})
    res.writeHead(429,{'content-type':'application/json',...x});return res.end(J({type:'error',error:{type:'rate_limit_error',message:"This request would exceed your account's rate limit."}}))}
   const text=aux?'Garden notes':reply(t,isJob)
   if(p.stream===false||!p.stream){res.writeHead(200,{'content-type':'application/json'});return res.end(J({id,type:'message',role:'assistant',model:p.model,content:[{type:'text',text}],stop_reason:'end_turn',stop_sequence:null,usage:{input_tokens:12,output_tokens:4}}))}
   sse(res,[['message_start',{type:'message_start',message:{id,type:'message',role:'assistant',model:p.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:12,output_tokens:1}}}],['content_block_start',{type:'content_block_start',index:0,content_block:{type:'text',text:''}}],['content_block_delta',{type:'content_block_delta',index:0,delta:{type:'text_delta',text}}],['content_block_stop',{type:'content_block_stop',index:0}],['message_delta',{type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:4}}],['message_stop',{type:'message_stop'}]])}
  if(!aux)log({arrived:'claude',carried:carried(p.messages??[]),job:isJob||undefined,marks:marks(t)});if(!aux&&m.hold&&m.stream){const u={input_tokens:12,output_tokens:1};begin(res,[['message_start',{type:'message_start',message:{id,type:'message',role:'assistant',model:p.model,content:[],stop_reason:null,stop_sequence:null,usage:u}}],['content_block_start',{type:'content_block_start',index:0,content_block:{type:'text',text:''}}],['content_block_delta',{type:'content_block_delta',index:0,delta:{type:'text_delta',text:FIRST}}]],2)}return void(!aux&&m.hold?hold(nameOf(m,t),go):go())}
 if(q.method==='POST'&&/\/responses$/.test(u)){const p=JSON.parse(body),isJob=job(Array.isArray(p.input)?p.input:[]),t=last(Array.isArray(p.input)?p.input:[{role:'user',content:p.input}]),aux=!(p.tools?.length>1)||t==='Hi'||t.startsWith('[SUGGESTION MODE')||t.includes('NO_PREDICTION'),m=c.codex.turn,id='resp_'+ ++seq,mid='m_'+id
  const go=()=>{const m=ctl().codex.turn,lim=!aux&&m.limit
   log({model:'codex',acc,aux:aux?(/SUGGESTION MODE|NO_PREDICTION/.test(t)?'next-message guess':true):undefined,status:lim?429:200,job:(isJob&&!aux)||undefined,nobodyListening:res.destroyed||undefined,kind:lim||undefined,marks:marks(t),cont:/(^|\n)Continue where you left off/.test(t)||undefined,last:aux?undefined:t.slice(-160),tools:aux?undefined:p.tools?.length})
   if(lim){const x={},pre=(k,min)=>Object.assign(x,{[`x-${k}-primary-used-percent`]:'100',[`x-${k}-primary-window-minutes`]:String(min),[`x-${k}-primary-reset-at`]:String(m.at)})
    if(lim==='session')pre('codex',300);if(lim==='weekly'||lim==='model-weekly')pre('codex',10080)
    if(lim.startsWith('model')){pre('codex-spark',10080);x['x-codex-spark-limit-name']='GPT-5.3-Codex-Spark';x['x-codex-active-limit']='codex_spark'}
    res.writeHead(429,{'content-type':'application/json',...x});return res.end(J({error:{type:'usage_limit_reached',message:'The usage limit has been reached',plan_type:'plus',resets_at:m.at,resets_in_seconds:Math.max(1,m.at-n())}}))}
   const text=aux?'Garden notes':reply(t,isJob),item={id:mid,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:(res.begun?FIRST:'')+text}]}
   sse(res,[['response.created',{type:'response.created',response:{id,status:'in_progress'}}],['response.output_item.added',{type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}}],['response.output_text.delta',{type:'response.output_text.delta',item_id:mid,output_index:0,content_index:0,delta:text}],['response.output_item.done',{type:'response.output_item.done',output_index:0,item}],['response.completed',{type:'response.completed',response:{id,status:'completed',output:[item],usage:{input_tokens:12,input_tokens_details:{cached_tokens:0},output_tokens:4,output_tokens_details:{reasoning_tokens:0},total_tokens:16}}}]],m.week?{'x-codex-primary-used-percent':'100','x-codex-primary-window-minutes':'10080','x-codex-primary-reset-at':String(m.week)}:{})}
  if(!aux)log({arrived:'codex',carried:carried(Array.isArray(p.input)?p.input:[]),job:isJob||undefined,marks:marks(t)});if(!aux&&m.hold&&m.stream){begin(res,[['response.created',{type:'response.created',response:{id,status:'in_progress'}}],['response.output_item.added',{type:'response.output_item.added',output_index:0,item:{id:mid,type:'message',role:'assistant',status:'in_progress',content:[]}}],['response.output_text.delta',{type:'response.output_text.delta',item_id:mid,output_index:0,content_index:0,delta:FIRST}]],2)}return void(!aux&&m.hold?hold(nameOf(m,t),go):go())}
 if(/accounts\/check/.test(u)){const id=q.headers['chatgpt-account-id']||'acct-system',e={account_id:id,id,name:null,structure:'personal',plan_type:'plus',is_deactivated:false,can_access_with_session:true};res.writeHead(200,{'content-type':'application/json'});return res.end(J({accounts:{[id]:{...e,account:e,features:[],entitlement:{}}},account_ordering:[id]}))}
 log({other:q.method+' '+u});res.writeHead(404,{'content-type':'application/json'});res.end('{}')}
// A held answer waits until the driver removes its name: that is how a turn is still running while a person writes more.
const hold=(name,go)=>{const t=setInterval(()=>{if(ctl().release?.includes(name)){clearInterval(t);go()}},60)}
const take=(q,res)=>{const b=[];q.on('data',x=>b.push(x));q.on('end',()=>{let d=Buffer.concat(b);const e=q.headers['content-encoding'];try{if(e==='gzip')d=zlib.gunzipSync(d);if(e==='zstd')d=zlib.zstdDecompressSync(d)}catch{};try{answer(q,res,d.toString())}catch(x){log({broken:x.message,url:q.url});res.writeHead(500);res.end()}})}
const s=http.createServer((q,res)=>/^http/.test(q.url)?(log({refused:q.url.split('?')[0]}),res.writeHead(503),res.end()):take(q,res)),inner=http.createServer(take)
const ctx=tls.createSecureContext({key:fs.readFileSync(h+'/tls.key'),cert:fs.readFileSync(h+'/tls.crt')})
s.on('connect',(q,sock,head)=>{const [host]=q.url.split(':');sock.on('error',()=>{});if(!['chatgpt.com','api.anthropic.com'].includes(host)){log({refused:q.url});return sock.end('HTTP/1.1 503 No\r\nConnection: close\r\n\r\n')}
 sock.write('HTTP/1.1 200 OK\r\n\r\n');if(head?.length)sock.unshift(head);const t=new tls.TLSSocket(sock,{isServer:true,secureContext:ctx});t.on('error',()=>{});inner.emit('connection',t)})
s.listen(port,'127.0.0.1',()=>log({listening:port}))

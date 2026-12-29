import fs from 'node:fs';import path from 'node:path';import http from 'node:http';import https from 'node:https';import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {ENGINE_PROVIDER_ID,openAiRootUrl,openAiChatCompletionsUrl,targetUnavailableMessage} from './model-access.mjs';
const here=path.dirname(fileURLToPath(import.meta.url));
const frameBootstrap=fs.readFileSync(new URL('./public/frame-appearance.js',import.meta.url),'utf8');
const benchmarkSampling=fs.readFileSync(new URL('./public/benchmark-sampling.js',import.meta.url),'utf8');
const jsString=(value)=>JSON.stringify(String(value??'')).replace(/</g,'\\u003c');
const escapeHtml=(value)=>String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const credentialsScript='<script data-sm75-fetch-credentials>(function(){const f=window.fetch;window.fetch=function(input,init){init=init?{...init}:{};try{const u=new URL(input instanceof Request?input.url:String(input),location.href);if(u.origin===location.origin)init.credentials="include";}catch{}return f.call(this,input,init);};})();</script>';
export const speedResetScript=(engineUrl,model='')=>'<script data-sm75-speed-reset>(function(){try{const k="sm75-speed-proxy-v2",u='+jsString(engineUrl)+',m='+jsString(model)+',sig=u+"|"+m;const saved=localStorage.getItem("llmPerfTestApiUrl")||"";let stale=false;if(u&&!/^https?:\\/\\//.test(u)){stale=!!saved&&/^https?:\\/\\/[^/]+:40\\d{3}(\\/|$)/.test(saved);}else{try{const a=new URL(saved),b=new URL(u);stale=!!saved&&!!u&&/^40\\d{3}$/.test(a.port)&&a.port!==b.port;}catch{}}if(localStorage.getItem(k)!==sig||stale){localStorage.removeItem("llmPerfTestApiUrl");localStorage.removeItem("llmPerfTestApiKey");localStorage.removeItem("llmPerfTestModelName");localStorage.setItem(k,sig);}}catch{}})();</script>';
export const sqlResetScript=(engineUrl,model='')=>'<script data-sm75-sql-reset>(function(){try{const key="sql_llm_benchmark_saved_configs",u='+jsString(engineUrl)+',m='+jsString(model)+';const raw=localStorage.getItem(key);if(!raw)return;const c=JSON.parse(raw);if(!c||typeof c!=="object")return;const saved=typeof c.endpoint==="string"?c.endpoint:"";let stale=false;if(u&&!/^https?:\\/\\//.test(u)){stale=!!saved&&/^https?:\\/\\/[^/]+:40\\d{3}(\\/|$)/.test(saved);}else{try{const a=new URL(saved),b=new URL(u);stale=!!saved&&!!u&&/^40\\d{3}$/.test(a.port)&&a.port!==b.port;}catch{}}if(saved&&saved!==u)stale=true;if(stale){delete c.endpoint;delete c.key;delete c.model;localStorage.setItem(key,JSON.stringify(c));}else if(m&&c.model&&c.model!==m){delete c.model;localStorage.setItem(key,JSON.stringify(c));}}catch{}})();</script>';
export const engineParamScript=(prefix,engine)=>'<script data-sm75-engine-fetch>(function(){try{const prefix='+jsString(prefix)+',engine='+jsString(engine)+',f=window.fetch;window.fetch=function(input,init){try{const raw=typeof input===\'string\'?input:(input&&typeof input.url===\'string\'&&!(input instanceof Request)?String(input):\'\');if(raw){const u=new URL(raw,location.href);if(u.origin===location.origin&&(u.pathname===prefix||u.pathname.startsWith(prefix+\'/\'))&&!u.searchParams.has(\'engine\')){u.searchParams.set(\'engine\',engine);input=u.toString();}}}catch{}return f.call(this,input,init);};}catch{}})();</script>';
export const sqlAlignScript=(url,model)=>'<script data-sm75-sql-align>window.addEventListener("load",function(){try{var e=document.getElementById("api-endpoint");if(e)e.value='+jsString(url)+';var m=document.getElementById("api-model"),want='+jsString(model||'')+';if(m&&want&&m.value!==want){m.value=want;m.dispatchEvent(new Event("change",{bubbles:true}));}}catch(e){}});</script>';
export function injectFrameAppearance(html){
 if(html.includes('data-sm75-frame-appearance'))return html;
 const script='<script data-sm75-frame-appearance>'+frameBootstrap.replace(/<\/script/gi,'<\\/script')+'</script>';
 if(/<head\b[^>]*>/i.test(html))return html.replace(/(<head\b[^>]*>)/i,'$1'+script);
 return script+html;
}
function targetBanner(message){
 return '<div data-sm75-target-error role="alert" style="position:sticky;top:0;z-index:2147483647;margin:0;padding:10px 16px;background:#7f1d1d;color:#fff;font:14px/1.5 system-ui,-apple-system,sans-serif;white-space:pre-wrap">'+escapeHtml(message)+'</div>';
}
function injectTargetBanner(html,message){
 if(!message)return html;
 if(/<body\b[^>]*>/i.test(html))return html.replace(/(<body\b[^>]*>)/i,'$1'+targetBanner(message));
 return targetBanner(message)+html;
}
// MODEL-CONSUMERS：当前使用配置（OpenAI 兼容）→ 测试页注入默认值。
// 可用：speedtest 用绝对 chat/completions URL（baseUrl 含 /v1）、model=active.model、apiKey=active.apiKey；
// 不可用/非 OpenAI 协议：清空硬编码默认值并给出可读 error（页面横幅）。
// PANEL-v32 §D/§H：note 来自配置卡片（服务端模板生成）随注入；隐藏 iframe 内手填 API 区（外壳统一选卡）。
export function speedtestTargetDefaults(target,profileModel='',note=''){
 const ok=!!(target&&target.available&&(target.api||'openai-completions')==='openai-completions'&&target.baseUrl);
 if(ok)return{available:true,chatUrl:openAiChatCompletionsUrl(target.baseUrl),model:String(target.model||profileModel||''),apiKey:String(target.apiKey||''),note:String(note||target.note||''),error:''};
 return{available:false,chatUrl:'',model:'',apiKey:'',note:'',error:targetUnavailableMessage(target||{available:false,reason:'unavailable'})};
}
// §H：iframe 只作测试执行区——注入层隐藏页面内手填 API 输入区；正文提示由面板外壳卡片选择提供。
const handfillHideCss='<style data-sm75-hide-handfill>.api-selector,#apiDescription,.form-group:has(#apiUrl),.form-group:has(#modelName),.form-group:has(#apiKey),.input-group:has(#api-endpoint),.input-group:has(#api-key),.input-group:has(#api-model){display:none!important}</style>';
// PANEL-v36（W1 P0-1/P0-2）：测试页 iframe 外壳主题注入（style[data-sm75-theme][data-sm75-bench-shell]）。
// 只影响同源 bench 页；第三方 DOM 改版致选择器失配时静默退化（不改功能/执行区）；dynamic 主题 scan 排除本静态样式。
const benchShellCommonCss='body h1{font-size:calc(18px*var(--ui-fs,1))!important;line-height:1.4!important}body h2{font-size:calc(18px*var(--ui-fs,1))!important;line-height:1.4!important}body h3{font-size:calc(16px*var(--ui-fs,1))!important;line-height:1.4!important}body input,body select,body textarea{border-radius:calc(8px*var(--ui-fs,1))!important;min-height:calc(36px*var(--ui-fs,1))!important;background:var(--field)!important;border:1px solid var(--line)!important;color:var(--ink)!important}body button:not(.primary):not(.btn-primary):not([class*=primary]){border-radius:calc(8px*var(--ui-fs,1))!important;min-height:calc(36px*var(--ui-fs,1))!important;background:var(--field)!important;border:1px solid var(--line)!important;color:var(--ink)!important}body button.primary,body button.btn-primary{border-radius:calc(8px*var(--ui-fs,1))!important;min-height:calc(36px*var(--ui-fs,1))!important}';
const benchShellSpeedCss='<style data-sm75-theme data-sm75-bench-shell>'+benchShellCommonCss+'body:has(#backendUrl) #langToggle,body:has(#backendUrl) .container>div[style*="fffbf0"],body:has(#backendUrl) .container>div[data-sm75-benchmark-notice],body:has(#backendUrl) a[href*="Leaderboard"]{display:none!important}body:has(#backendUrl) .container{max-width:100%!important;padding:calc(12px*var(--ui-fs,1))!important}body:has(#backendUrl) .container>h2{margin:calc(8px*var(--ui-fs,1)) 0!important}</style>';
const benchShellSqlCss='<style data-sm75-theme data-sm75-bench-shell>'+benchShellCommonCss+'body:has(#api-endpoint)>header{padding:calc(4px*var(--ui-fs,1)) 0!important;margin:0 0 calc(8px*var(--ui-fs,1))!important}body:has(#api-endpoint)>header .header-title h1{display:none!important}body:has(#api-endpoint)>header .header-title p{font-size:calc(12px*var(--ui-fs,1))!important;color:var(--muted)!important;margin:0!important}body:has(#api-endpoint) section.config-card:has(>h3 strong){border-left:0!important;background:var(--card)!important;padding:calc(8px*var(--ui-fs,1)) calc(12px*var(--ui-fs,1))!important}body:has(#api-endpoint) section.config-card:has(>h3 strong) h3{font-size:calc(12px*var(--ui-fs,1))!important;margin:0!important;color:var(--muted)!important}body:has(#api-endpoint) section.config-card:has(>h3 strong) ol{font-size:calc(11px*var(--ui-fs,1))!important;color:var(--muted)!important;line-height:1.5!important}</style>';
function injectBenchShellTheme(html,css){
 if(!css||html.includes('data-sm75-bench-shell'))return html;
 if(/<head\b[^>]*>/i.test(html))return html.replace(/(<head\b[^>]*>)/i,'$1'+css);
 return css+html;
}
const testNoteScript=(note)=>'<script data-sm75-test-note>window.SM75_TEST_NOTE='+jsString(note||'')+';window.__sm75RecordName=function(time,model,extra){return [time,window.SM75_TEST_NOTE||model,extra].filter(Boolean).join(" · ");};</script>';
function injectHandfillHide(html,note){
 if(!html.includes('data-sm75-hide-handfill')){
  if(/<head\b[^>]*>/i.test(html))html=html.replace(/(<head\b[^>]*>)/i,'$1'+handfillHideCss+testNoteScript(note));
  else html=handfillHideCss+testNoteScript(note)+html;
 }
 return html;
}
export function applySpeedtestPage(html,defaults,{prefix,engine}={}){
 const d=defaults||speedtestTargetDefaults(null);
 html=injectBenchShellTheme(html,benchShellSpeedCss);
 html=injectHandfillHide(html,d.note);
 if(!html.includes('data-sm75-speed-reset'))html=html.replace(/<head\b[^>]*>/i,m=>m+speedResetScript(d.chatUrl,d.model));
 html=html.replace('</body>','<script>'+benchmarkSampling+'</script></body>');
 html=html.replace('const savedMinLength =',"try{if(!localStorage.getItem('sm75-speed-defaults-v2')){for(const [k,v]of Object.entries({MinLength:512,MaxLength:131072,Step:128,StepMultiplier:2,OutputLength:512}))localStorage.setItem('llmPerfTest'+k,String(v));localStorage.setItem('sm75-speed-defaults-v2','1');}}catch{}const savedMinLength =");
 for(const [name,value]of Object.entries({minLength:512,maxLength:131072,step:128,stepMultiplier:2,outputLength:512,timeout:30000,temperature:1,top_p:0.1,presence_penalty:0,frequency_penalty:0}))html=html.replace(new RegExp('let d_'+name+' = [^;]+;'),'let d_'+name+' = '+value+';');
 html=html.replace('backendUrlInput.value = `ws://${host}:${port}`;','backendUrlInput.value = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}'+prefix+'`;');
 html=html.replace(/let d_openai_apiUrl = '[^']*'/,'let d_openai_apiUrl = '+jsString(d.chatUrl)).replace(/let d_openai_modelName = '[^']*'/,'let d_openai_modelName = '+jsString(d.model)).replace(/let d_api_key = '[^']*';/,'let d_api_key = '+jsString(d.apiKey)+';');
 // v3.5 share/user APIs use site-root /api/*; the panel serves this page under
 // the /bench-app/<type> prefix, so route them through that prefix instead.
 html=html.replace("const BACKEND_BASE = '';","const BACKEND_BASE = "+JSON.stringify(prefix)+";");
 if(d.error)html=injectTargetBanner(html,d.error);
 if(engine&&prefix&&!html.includes('data-sm75-engine-fetch'))html=html.replace('</body>',engineParamScript(prefix,engine)+'</body>');
 return html;
}
export function applySqlPage(html,defaults,{prefix,engine}={}){
 const d=defaults||speedtestTargetDefaults(null);
 html=injectBenchShellTheme(html,benchShellSqlCss);
 html=injectHandfillHide(html,d.note);
 const sqlOpenaiUrl=prefix+'/model/v1/chat/completions';
 html=html.replaceAll('https://api.openai.com/v1/chat/completions',sqlOpenaiUrl);
 html=html.replaceAll("fetch('/save_trace'","fetch('"+prefix+"/save_trace'").replaceAll("fetch('/save_summary'","fetch('"+prefix+"/save_summary'").replaceAll("fetch('/download_zip'","fetch('"+prefix+"/download_zip'");
 if(!html.includes('data-sm75-sql-align'))html=html.replace('</body>',sqlAlignScript(sqlOpenaiUrl,d.model)+'</body>');
 if(!html.includes('data-sm75-sql-reset'))html=html.replace(/<head\b[^>]*>/i,m=>m+sqlResetScript(sqlOpenaiUrl,d.model));
 if(d.error)html=injectTargetBanner(html,d.error);
 if(engine&&prefix&&!html.includes('data-sm75-engine-fetch'))html=html.replace('</body>',engineParamScript(prefix,engine)+'</body>');
 return html;
}
// external 模式下测速页的 apiUrl 是面板同源相对路径（/bench-app/<type>/model/v1/chat/completions）。
// speedtest 页面「获取模型」把 apiUrl 原样 POST 到后端 /api/models，后端
// resolve_model_catalog_endpoint 推导出相对 .../v1/models 后 httpx.get 无协议 → 502。
// 这里仅对指向面板代理路径的 api_url 改写成引擎绝对地址，并用引擎 Key 鉴权
// （页面 api_key 在 external 模式下为空，代理路径本身也不需要浏览器持钥匙）。
export function rewriteModelCatalogPayload(payload,{prefix,engineUrl,apiKey}={}){
 if(!payload||typeof payload!=='object'||Array.isArray(payload))return null;
 const base=(prefix||'')+'/model';
 const apiUrl=typeof payload.api_url==='string'?payload.api_url.trim():'';
 if(!engineUrl||!apiUrl.startsWith(base+'/'))return null;
 const rest=apiUrl.slice(base.length);
 if(!/^\/v1\/(?:models|chat\/completions)$/.test(rest))return null;
 return {...payload,api_url:String(engineUrl).replace(/\/+$/,'')+rest,api_key:String(apiKey||'')};
}
function readRequestBody(req,limit){
 return new Promise((resolve,reject)=>{
  const chunks=[];let size=0;
  req.on('data',chunk=>{size+=chunk.length;if(size>limit){reject(Error('请求体过大'));req.resume();return;}chunks.push(chunk);});
  req.on('end',()=>resolve(Buffer.concat(chunks)));
  req.on('error',reject);
 });
}
const profileModelOf=(profile)=>{const args=profile?.args||[];const i=args.indexOf('--served-model-name');return i>=0?args[i+1]:args[0];};
export class OriginalTests{
 constructor(root,store,key,options={}){this.root=root;this.store=store;this.key=key;this.keyFn=typeof key==='function'?key:()=>key;this.processes=new Map();this.starting=new Map();
  this.engineUrl=String(options.engineUrl||'').replace(/\/+$/,'');
  this.external=!!options.external;
  this.activeTarget=typeof options.activeTarget==='function'?options.activeTarget:null;
  // MULTI-ENGINE：按请求引擎解析 active target（引擎选择器切换后测试页目标随之变化）；
  // 未注入 activeTargetFor 时回退旧 activeTarget()，保持既有单引擎行为。
  this.activeTargetFor=typeof options.activeTargetFor==='function'?options.activeTargetFor:null;
  try{this.engine=new URL(this.engineUrl);}catch{this.engine=null;}}
 resolveTarget(engineId,cardId){
  if(this.activeTargetFor)return this.activeTargetFor(engineId||'',cardId||'');
  if(this.activeTarget)return this.activeTarget();
  return null;
 }
 port(type){return type==='sql'?18002:18001;}
 ready(type){try{return JSON.parse(fs.readFileSync(path.join(this.root,'extensions',type,'manifest.json'))).original_ui===1;}catch{return false;}}
 async start(type,ip){if(this.processes.has(type))return;if(this.starting.has(type))return this.starting.get(type);const task=(async()=>{const dir=path.join(this.root,'extensions',type),fd=fs.openSync(path.join(dir,'original-server.log'),'a');const c=spawn('python3',[path.join(here,'original-test-server.py'),type,dir],{env:{...process.env,SM75_ENGINE_KEY:this.keyFn(),SM75_ENGINE_KEY_FILE:path.join(this.root,'engine-key.current'),SM75_CONTAINER_IP:ip,SM75_SQL_TRACE_DIR:path.join(this.root,'sql-trace-log')},stdio:['ignore',fd,fd]});fs.closeSync(fd);let error;c.on('error',e=>error=e);c.once('exit',()=>this.processes.delete(type));this.processes.set(type,c);for(let i=0;i<80;i++){if(error||c.exitCode!==null)throw Error('原项目启动失败，请查看扩展日志');try{await fetch('http://127.0.0.1:'+this.port(type)+'/');return;}catch{await new Promise(r=>setTimeout(r,100));}}throw Error('原项目启动超时');})().finally(()=>this.starting.delete(type));this.starting.set(type,task);return task;}
 stop(type){const p=this.processes.get(type);p?.kill('SIGTERM');this.processes.delete(type);}
 close(){for(const type of this.processes.keys())this.stop(type);}
 // 当前使用配置的 OpenAI 兼容 target（PANEL-v32：cardId 选卡，缺省默认卡）；旧无 resolver 时回退 this.engine 兼容旧行为。
 currentTarget(profile,engineId,cardId){
  const target=this.resolveTarget(engineId,cardId);
  if(target)return target;
  if(!this.engine)return null;
  const base=this.engineUrl+(/\/v1$/.test(this.engineUrl)?'':'/v1');
  return{available:true,api:'openai-completions',baseUrl:base,model:String(profileModelOf(profile)||''),provider:ENGINE_PROVIDER_ID,name:'GPUStack 引擎',apiKey:this.keyFn()||'',hasKey:!!this.keyFn()};
 }
 // /bench-app/<type>/model/v1/* 转发上游：配置卡片 target（或旧 resolver）用其 baseUrl＋apiKey。
 modelUpstream(engineId,cardId){
  const target=this.resolveTarget(engineId,cardId);
  if(target){
   if(target.available&&(target.api||'openai-completions')==='openai-completions'&&target.baseUrl)
    return{ok:true,root:openAiRootUrl(target.baseUrl),key:String(target.apiKey||(target.provider===ENGINE_PROVIDER_ID?this.keyFn():'')||'')};
   return{ok:false,status:target.reason==='test-requires-openai'?400:503,error:targetUnavailableMessage(target)};
  }
  if(this.engine)return{ok:true,root:this.engineUrl,key:String(this.keyFn()||'')};
  return{ok:false,status:503,error:'未配置模型地址（SM75_ENGINE_URL），无法转发模型接口'};
 }
 async handle(req,res,{type,suffix,profile,ip,engineId,cardId}){
  if(!this.store.get('extension',type)?.enabled||!this.ready(type)){res.writeHead(409);res.end('请先启用并部署测试组件');return;}
  await this.start(type,ip);
  // MULTI-ENGINE：测试页每个请求带 ?engine=<id>（兼容）；PANEL-v32：选卡带 ?card=<id>（统一解析源）。解析后剥离再转发后端。
  const rawSuffix=String(suffix||'');
  let eng=String(engineId||''),card=String(cardId||'');
  if(!eng||!card){try{const q=new URL(rawSuffix,'http://local');if(!eng)eng=q.searchParams.get('engine')||'';if(!card)card=q.searchParams.get('card')||'';}catch{}}
  let fwdSuffix=rawSuffix;
  if(eng||card){try{const q=new URL(rawSuffix,'http://local');let changed=false;if(q.searchParams.has('engine')){q.searchParams.delete('engine');changed=true;}if(q.searchParams.has('card')){q.searchParams.delete('card');changed=true;}if(changed)fwdSuffix=q.pathname+(q.search||'');}catch{}}
  const apiPath=rawSuffix.split('?')[0].match(/^\/model\/(v1\/(?:models|chat\/completions))$/);
  if(apiPath){
   const up=this.modelUpstream(eng,card);
   if(!up.ok){const body=Buffer.from(JSON.stringify({error:up.error}),'utf8');res.writeHead(up.status||503,{'Content-Type':'application/json; charset=utf-8','Content-Length':String(body.length),'Cache-Control':'no-store'});res.end(body);return;}
   let rootUrl;try{rootUrl=new URL(up.root);}catch{rootUrl=null;}
   if(!rootUrl){res.writeHead(503,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({error:'模型地址无效'}));return;}
   const basePath=rootUrl.pathname.replace(/\/+$/,'');
   const client=rootUrl.protocol==='https:'?https:http;
   const headers={'Content-Type':'application/json'};
   if(up.key)headers.Authorization='Bearer '+up.key;
   const upstream=client.request({host:rootUrl.hostname,port:rootUrl.port||(rootUrl.protocol==='https:'?443:80),path:basePath+'/'+apiPath[1],method:req.method,headers},r=>{res.writeHead(r.statusCode,{'Content-Type':r.headers['content-type']||'application/json','Cache-Control':'no-store'});r.pipe(res);});
   upstream.on('error',()=>{if(!res.headersSent)res.writeHead(503);res.end('模型尚未就绪');});req.pipe(upstream);res.on('close',()=>upstream.destroy());return;
  }
  const prefix='/bench-app/'+type;
  let forward;
  if(type==='speedtest'&&req.method==='POST'&&suffix.split('?')[0]==='/api/models'&&this.engine){
   try{
    const raw=await readRequestBody(req,65536);
    let payload=null;try{payload=JSON.parse(raw.toString('utf8'));}catch{}
    const t=this.resolveTarget(eng,card),useActive=!!(t&&t.available&&(t.api||'openai-completions')==='openai-completions'&&t.baseUrl);
    let rewritten=useActive?rewriteModelCatalogPayload(payload,{prefix,engineUrl:openAiRootUrl(t.baseUrl),apiKey:t.apiKey||(t.provider===ENGINE_PROVIDER_ID?this.keyFn():'')}):null;
    if(!rewritten)rewritten=rewriteModelCatalogPayload(payload,{prefix,engineUrl:this.engineUrl,apiKey:this.keyFn()});
    forward=rewritten?Buffer.from(JSON.stringify(rewritten),'utf8'):raw;
   }catch{res.writeHead(413);res.end('请求体过大');return;}
  }else if(type==='speedtest'&&req.method==='POST'&&suffix.split('?')[0]==='/api/models'){
   try{
    const raw=await readRequestBody(req,65536);
    let payload=null;try{payload=JSON.parse(raw.toString('utf8'));}catch{}
    const t=this.resolveTarget(eng,card);
    const rewritten=t&&t.available&&(t.api||'openai-completions')==='openai-completions'&&t.baseUrl?rewriteModelCatalogPayload(payload,{prefix,engineUrl:openAiRootUrl(t.baseUrl),apiKey:t.apiKey||''}):null;
    forward=rewritten?Buffer.from(JSON.stringify(rewritten),'utf8'):raw;
   }catch{res.writeHead(413);res.end('请求体过大');return;}
  }
  const upHeaders={...req.headers,host:'127.0.0.1:'+this.port(type),'accept-encoding':'identity'};
  if(forward){upHeaders['content-length']=String(forward.length);delete upHeaders['transfer-encoding'];}
  const up=http.request({host:'127.0.0.1',port:this.port(type),path:fwdSuffix,method:req.method,headers:upHeaders},r=>{
   const headers={...r.headers,'Cache-Control':'no-store'};delete headers['set-cookie'];
   if((r.headers['content-type']||'').includes('text/html')){const chunks=[];r.on('data',c=>chunks.push(c));r.on('end',()=>{
    let html=injectFrameAppearance(Buffer.concat(chunks).toString('utf8'));
    if(!html.includes('data-sm75-fetch-credentials'))html=html.replace(/<head\b[^>]*>/i,m=>m+credentialsScript);
    const tgt=this.currentTarget(profile,eng,card);
    const defaults=speedtestTargetDefaults(tgt,profileModelOf(profile),tgt?.note||'');
    if(type==='speedtest')html=applySpeedtestPage(html,defaults,{prefix,engine:eng});
    else html=applySqlPage(html,defaults,{prefix,engine:eng});
    delete headers['content-length'];delete headers['content-encoding'];res.writeHead(r.statusCode,headers);res.end(html);
   });}else{res.writeHead(r.statusCode,headers);r.pipe(res);}
  });up.on('error',()=>{if(!res.headersSent)res.writeHead(503);res.end('测试组件尚未就绪');});if(forward)up.end(forward);else req.pipe(up);res.on('close',()=>up.destroy());
 }
 upgrade(req,socket,head,type,suffix){if(!this.store.get('extension',type)?.enabled||!this.processes.has(type)){socket.destroy();return;}const up=http.request({host:'127.0.0.1',port:this.port(type),path:suffix,headers:{...req.headers,host:'127.0.0.1:'+this.port(type)}});up.on('upgrade',(r,s,h)=>{socket.write('HTTP/1.1 101 Switching Protocols\r\n'+Object.entries(r.headers).map(([k,v])=>k+': '+v).join('\r\n')+'\r\n\r\n');if(h.length)socket.write(h);if(head.length)s.write(head);s.pipe(socket);socket.pipe(s);s.on('error',()=>socket.destroy());socket.on('error',()=>s.destroy());socket.on('close',()=>s.destroy());});up.on('error',()=>socket.destroy());up.on('response',r=>{r.resume();socket.destroy();});up.end();}
}

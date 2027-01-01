'use strict';
const $=s=>document.querySelector(s);
const cards=$('#cards'),statusEl=$('#stream'),notice=$('#notice');
const lanes=['ct','cu','cm','bd','node_1','node_2','node_3','node_4'];
const names=['电信','联通','移动','BGP','Node 1','Node 2','Node 3','Node 4'];
const colors=['#6bb9ff','#ffb16c','#c093ff','#68d4cd','#83ccc0','#9aaee6','#dcb7b7','#eac978'];
const servers=new Map(),selected=new Map();
let cfg,flags={},detail='',socket,retryTimer,timeoutTimer,attempts=0,paused=false,epoch=0,proof='',configPromise;
const enabled=v=>v===true||v==='true'||v===1||v==='1';
const num=v=>(typeof v==='number'||typeof v==='string'&&v.trim())&&Number.isFinite(+v)&&+v>=0?+v:NaN;
const valid=v=>Number.isFinite(num(v));
const sample=v=>v===null||v===-1||v==='-1'?null:valid(v)?+v:undefined;
const fmt=(v,d=1)=>valid(v)?String(+num(v).toFixed(d)):'—';
const escape=v=>String(v??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const label=k=>cfg['custom_'+k+'_name']||cfg[k+'_name']||names[lanes.indexOf(k)];
const stamp=t=>valid(t)?(+t<1e11?+t*1000:+t):0;
const time=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const reading=(v,u)=>v===null?'超时':valid(v)?num(v).toFixed(1)+u:'—';
function speed(v){
 if(!valid(v))return '—';
 let i=0;while(v>=1024&&i<4){v/=1024;i++}
 return fmt(v)+' '+['B','KB','MB','GB','TB'][i]+'/s';
}
function price(s){
 if(!enabled(flags.show_price)||!String(s.price??'').trim())return '';
 if(+s.price===0||+s.price===-1)return '免费';
 const unit={week:'周',month:'月',quarter:'季',year:'年',half_year:'半年',thirty_days:'30 天',two_years:'2 年',three_years:'3 年',four_years:'4 年',five_years:'5 年'}[s.billing_cycle];
 return (s.currency||'')+s.price+(unit?'/'+unit:'');
}
function metric(key,value,desc,pct){
 return '<div><div class="metric">'+key+'<b>'+escape(value)+'</b></div>'+
 (key==='网速'?'<div class="bar speed" title="下行与上行速率占比"><span style="flex:'+ (num(pct)||0) +'"></span><span style="flex:'+ (valid(pct)?100-pct:0) +'"></span></div>':'<div class="bar"><span style="width:'+Math.min(100,num(pct)||0)+'%"></span></div>')+
 '<p>'+escape(desc)+'</p></div>';
}
function storage(name,used,total){
 const pct=num(used)/num(total)*100;
 return metric(name,valid(pct)?fmt(pct)+'%':'—',fmt(num(used)/1024,2)+' / '+fmt(num(total)/1024,2)+' GB',pct);
}
function graph(canvas,points){
 const ctx=canvas.getContext('2d'),w=canvas.clientWidth,h=canvas.clientHeight,ratio=Math.min(devicePixelRatio,3);
 canvas.width=w*ratio;canvas.height=h*ratio;ctx.scale(ratio,ratio);
 const values=points.map(p=>p.v).filter(valid);
 canvas.nextElementSibling.hidden=!!values.length;
 if(!values.length||!w)return;
 const lo=Math.min(...values),hi=Math.max(...values),span=Math.max(12,hi-lo),mid=(hi+lo)/2;
 const gradient=ctx.createLinearGradient(0,0,0,h);
 gradient.addColorStop(0,'rgba(71,214,135,.25)');gradient.addColorStop(1,'rgba(71,214,135,0)');
 const start=points[0].t,end=points.at(-1).t;
 const x=p=>5+(end===start?1:(p.t-start)/(end-start))*(w-10);
 const y=p=>h*.49-(p.v-mid)/span*h*.67;
 ctx.lineJoin='round';ctx.lineCap='round';
 let part=[];
 function flush(){
  if(!part.length)return;
  const a=part[0],z=part.at(-1);
  ctx.beginPath();ctx.moveTo(x(a),y(a));
  for(const p of part)ctx.lineTo(x(p),y(p));
  ctx.strokeStyle='#59db8d';ctx.lineWidth=2.2;ctx.stroke();
  ctx.lineTo(x(z),h);ctx.lineTo(x(a),h);ctx.closePath();ctx.fillStyle=gradient;ctx.fill();
  if(part.length===1||z===points.at(-1)){
   ctx.beginPath();ctx.arc(x(z),y(z),3.2,0,2*Math.PI);ctx.fillStyle='#6be89f';ctx.fill();
  }
  part=[];
 }
 for(const p of points){if(valid(p.v))part.push(p);else flush()}flush();
 canvas.onpointermove=e=>{
  const px=e.clientX-canvas.getBoundingClientRect().left;
  const nearest=points.reduce((a,b)=>Math.abs(x(a)-px)<Math.abs(x(b)-px)?a:b);
  canvas.title=time(nearest.t)+' · '+reading(nearest.v,' ms');
 };
}
function tone(n,kind){
 const loss=kind==='loss';
 return n===undefined?'':n===null||n>=(loss?5:300)?'bad':n>(loss?0:200)?'warn':'good';
}
function makePanel(o,kind,keys){
 const loss=kind==='loss',points=o[kind],unit=loss?'%':' ms',what=loss?'丢包':'延迟';
 const rows=keys.map(k=>{
  const i=lanes.indexOf(k),v=sample(o.s[kind+'_'+k]);
  const tiles=points.map(p=>{
   const chosen=o.pick?.k===k&&o.pick.t===p.t;
   return '<i class="'+tone(p[k],kind)+(chosen?' picked':'')+'" data-time="'+p.t+'"></i>';
  }).join('');
  const strip=tiles?'<button type="button" class="tiles" data-lane="'+k+'" data-kind="'+kind+'" aria-label="'+escape(label(k))+what+'历史采样，左右方向键切换">'+tiles+'</button>':'';
  return '<div class="route '+(k===o.key?'selected':'')+'"><button class="net" data-key="'+k+'" aria-pressed="'+(k===o.key)+'"><i class="led" style="--c:'+colors[i]+'"></i><span class="label">'+escape(label(k))+'</span><b class="'+(v===null||loss&&v>0?'bad':'')+'">'+reading(v,unit)+'</b></button>'+strip+'</div>';
 }).join('');
 return '<section class="panel '+kind+'"><div class="row cap">三网回程'+what+'<small>'+(points.length?points.length+' 采样':'当前')+'</small></div>'+rows+'</section>';
}
// Keep a snapshot while inspecting, so incoming reports never shift the chosen time.
function inspect(o,kind,k,index){
 const series=o[kind],p=series[index];
 if(!p)return;
 const dataset={ping:new Map(o.ping.map(r=>[r.t,r[k]])),loss:new Map(o.loss.map(r=>[r.t,r[k]]))};
 o.pick={kind,k,index,t:p.t,times:series.map(r=>r.t),dataset};
 showPick(o,true);
}
function showPick(o,reveal=false){
 const box=o.el.querySelector('.inspector'),pick=o.pick;
 if(!box)return;
 for(const strip of o.el.querySelectorAll('.tiles')){
  for(const tile of strip.children)tile.classList.toggle('picked',!!pick&&strip.dataset.lane===pick.k&&+tile.dataset.time===pick.t);
 }
 box.hidden=!pick;
 if(!pick){box.replaceChildren();return}
 const {k,t,times,index,dataset}=pick,prev=times[index-1];
 const date=n=>new Date(n).toLocaleDateString('zh-CN',{month:'2-digit',day:'2-digit'});
 const range=prev?'采样间隔 '+(date(prev)!==date(t)?date(prev)+' ':'')+time(prev)+' – '+time(t):'首个采样点';
 const value=(kind,name,unit)=>{
  const n=dataset[kind].get(t);
  return '<div><span>'+name+'</span><b class="'+tone(n,kind)+'">'+(n===undefined?'未采样':reading(n,unit))+'</b></div>';
 };
 const focused=box.contains(document.activeElement)?document.activeElement.dataset.step:null;
 box.innerHTML='<div class="inspect-top"><b>'+escape(label(k))+'</b><time>'+date(t)+' '+time(t)+'</time><button data-step="0" aria-label="关闭采样详情">×</button></div>'+
 '<div class="inspect-values">'+value('ping','延迟',' ms')+value('loss','丢包','%')+'</div>'+
 '<div class="inspect-nav"><button data-step="-1" aria-label="上一个采样点" '+(index===0?'disabled':'')+'>‹</button><span>'+range+'</span><button data-step="1" aria-label="下一个采样点" '+(index===times.length-1?'disabled':'')+'>›</button></div>';
 if(focused)box.querySelector('[data-step="'+focused+'"]')?.focus({preventScroll:true});
 if(reveal)box.scrollIntoView({block:'nearest',inline:'nearest'});
}
function stepPick(o,step){
 const p=o.pick;if(!p)return;
 if(!step)o.pick=null;
 else {p.index=Math.max(0,Math.min(p.times.length-1,p.index+step));p.t=p.times[p.index]}
 showPick(o);
}
function render(o){
 const {s,el}=o,ts=stamp(s.last_updated||s.timestamp),boot=stamp(s.boot_time);
 const live=ts?Date.now()-ts<300000:enabled(s.is_online);
 const up=live?(boot&&boot<Date.now()?'在线 '+((Date.now()-boot)/36e5).toFixed(1)+' h':'在线'):'离线';
 const keys=lanes.filter(k=>['ping','loss'].some(a=>sample(s[a+'_'+k])!==undefined||o[a].some(p=>sample(p[k])!==undefined)));
 const k=o.key=keys.includes(selected.get(s.id))?selected.get(s.id):keys.find(k=>sample(s['ping_'+k])!==undefined)||keys[0];
 const v=sample(s['ping_'+k]),loss=sample(s['loss_'+k]);
 const points=o.ping.map(p=>({t:p.t,v:sample(p[k])}));
 const vals=points.map(p=>p.v).filter(valid);
 const heroText=[vals.length?'峰值 '+fmt(Math.max(...vals)):'',loss!==undefined?'丢包 '+reading(loss,'%'):''].filter(Boolean).join(' · ');
 const meta=[s.region,s.server_group,s.tags,price(s)].filter(Boolean).join(' · ');
 const title=escape(s.name||s.id);
 const info=[['系统',s.os],['架构',s.arch],['处理器',s.cpu_info],['TCP / UDP',fmt(s.tcp_conn)+' / '+fmt(s.udp_conn)],['最近上报',ts?new Date(ts).toLocaleString('zh-CN'):'—']].filter(r=>r[1]);
 const focus=el.contains(document.activeElement)?[...el.querySelectorAll('button,a')].indexOf(document.activeElement):-1;
 el.classList.toggle('off',!live);
 el.innerHTML='<div class="top"><i class="dot"></i><div class="identity"><h2>'+(detail?title:'<a href="#/server/'+escape(encodeURIComponent(s.id))+'">'+title+'</a>')+'</h2><p class="sub">'+escape(meta||s.os||'')+'</p></div><span class="uptime">'+up+'</span></div>'+
 '<div class="hero"><div><span class="label">'+escape((live?'':'最后上报 · ')+(k?label(k)+'回程延迟':'回程延迟'))+'</span><div class="reading"><strong class="'+(v===null||v>=1000?'small':'')+'">'+(v===null?'超时':fmt(v,0))+'</strong>'+(valid(v)?'ms':'')+'</div><p>'+heroText+'</p></div><div class="plot"><canvas aria-label="延迟趋势"></canvas><div class="empty">暂无延迟曲线</div></div></div>'+
 '<div class="stats">'+metric('CPU',valid(s.cpu)?fmt(s.cpu)+'%':'—',fmt(s.cpu_cores)+' 核 · 负载 '+fmt(String(s.load_avg??'').split(/[ ,]/)[0],2),s.cpu)+storage('内存',s.ram_used,s.ram_total)+storage('硬盘',s.disk_used,s.disk_total)+metric('网速','↓ '+speed(s.net_in_speed),'↑ '+speed(s.net_out_speed),100*num(s.net_in_speed)/(num(s.net_in_speed)+num(s.net_out_speed)))+'</div>'+
 (keys.length?'<div class="panels">'+makePanel(o,'ping',keys)+makePanel(o,'loss',keys)+'</div><section class="inspector" aria-live="polite" hidden></section>':'')+
 (detail?'<div class="details">'+info.map(([a,b])=>'<div><span>'+a+'</span><span>'+escape(b)+'</span></div>').join('')+'</div>':'');
 if(o.pick)showPick(o);
 if(focus>=0)el.querySelectorAll('button,a')[focus]?.focus({preventScroll:true});
 graph(el.querySelector('canvas'),points);
 o.redraw=()=>graph(el.querySelector('canvas'),points);
 o.dirty=false;o.live=live;
}
function windowRows(rows,kind,history){
 const result=[];
 for(const p of rows||[]){
  const t=stamp(p.ts||p.timestamp);
  if(!t)continue;
  const row={t};
  for(const k of lanes)row[k]=sample(p[history?kind+'_'+k:k]);
  if(lanes.some(k=>row[k]!==undefined))result.push(row);
 }
 return result.sort((a,b)=>a.t-b.t).slice(-120);
}
function mount(s,history){
 const el=document.createElement('article'),o={s,el};
 for(const a of ['ping','loss'])o[a]=windowRows(detail?history:enabled(flags.show_three_net_details)?s[a]:[],a,!!detail);
 el.onpointerdown=()=>{o.touchUntil=Date.now()+750};
 el.onkeydown=e=>{
  const strip=e.target.closest('.tiles');
  if(e.key==='Escape'&&o.pick){stepPick(o,0);return}
  if(!strip||!['ArrowLeft','ArrowRight'].includes(e.key))return;
  e.preventDefault();
  const {kind,lane}=strip.dataset;
  if(o.pick?.k!==lane||o.pick.kind!==kind)inspect(o,kind,lane,o[kind].length-1);
  else stepPick(o,e.key==='ArrowLeft'?-1:1);
 };
 el.onclick=e=>{
  const nav=e.target.closest('[data-step]');
  if(nav){stepPick(o,+nav.dataset.step);return}
  const strip=e.target.closest('.tiles');
  if(strip){
   const {kind,lane}=strip.dataset;
   // Include the gaps in the hit area and select the nearest tile center.
   let index=strip.children.length-1,best=Infinity;
   if(e.detail)Array.from(strip.children).forEach((tile,i)=>{
    const r=tile.getBoundingClientRect(),d=Math.abs(e.clientX-r.left-r.width/2);
    if(d<best){best=d;index=i}
   });
   inspect(o,kind,lane,index);return;
  }
  const b=e.target.closest('[data-key]');if(!b)return;
  o.pick=null;selected.set(s.id,b.dataset.key);render(o);
 };
 servers.set(s.id,o);cards.append(el);render(o);
}
function merge(o,point){
 const d=point.data||point.payload||point.metrics;
 if(!d)return;
 const t=stamp(point.ts||d.last_updated||d.timestamp)||Date.now();
 if(t<stamp(o.s.last_updated))return;
 Object.assign(o.s,d,{last_updated:t,id:o.s.id});o.dirty=true;
 for(const a of ['ping','loss']){
  const next=windowRows([{...d,ts:t}],a,true)[0];
  if(!next||(!detail&&(!enabled(flags.show_three_net_details)||!o[a].length)))continue;
  const last=o[a].at(-1);
  if(last&&next.t<=last.t)continue;
  o[a].push(next);
  if(o[a].length>(detail?120:20))o[a].shift();
 }
}
function state(t,ok=false){statusEl.textContent=t;statusEl.classList.toggle('ok',ok)}
function stop(){
 clearTimeout(retryTimer);clearTimeout(timeoutTimer);
 if(socket){const old=socket;socket=null;old.onclose=null;old.close()}
}
function pause(reason){
 paused=true;stop();state(reason);$('#resume').hidden=false;
}
function connect(){
 if(paused||document.hidden||!servers.size)return;
 stop();state(attempts?'重新连接中':'连接中');
 const url=new URL('/api/ws',location.origin);
 url.protocol=location.protocol==='https:'?'wss:':'ws:';
 url.searchParams.set('subscribe',detail||'all');
 const ws=socket=new WebSocket(url);
 ws.onopen=()=>{
  if(socket!==ws)return;
  if(!detail)ws.send(JSON.stringify({type:'subscribe',scope:'all',ids:[...servers.keys()]}));
  state('实时连接',true);
  if(+cfg.frontend_ws_timeout_minutes>0)timeoutTimer=setTimeout(()=>pause('已暂停'),+cfg.frontend_ws_timeout_minutes*60000);
 };
 ws.onmessage=e=>{
  if(ws!==socket)return;
  let msg;try{msg=JSON.parse(e.data)}catch{return}
  if(msg.type==='ping')ws.send(JSON.stringify({type:'pong',ts:msg.ts}));
  if(msg.type!=='batchUpdate')return;
  attempts=0;
  for(const u of msg.updates||[]){
   const o=servers.get(u.serverId);
   if(o)for(const p of u.samples||[])merge(o,p);
  }
 };
 ws.onclose=()=>{
  if(socket!==ws)return;
  clearTimeout(timeoutTimer);socket=null;
  if(++attempts>6)return pause('连接中断');
  state('等待重连');retryTimer=setTimeout(connect,Math.min(30000,1000*2**attempts));
 };
}
async function request(path,extra={}){
 const headers={...extra};
 try{const token=localStorage.getItem('jwt_token');if(token)headers.Authorization='Bearer '+token}catch{}
 if(proof)headers['X-Turnstile-Verified']=proof;
 const r=await fetch(path,{headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(18000)});
 if(!r.ok)throw Object.assign(new Error('HTTP '+r.status),{code:r.status});
 return r.json();
}
async function verify(){
 proof='';
 const node=$('#verify');node.replaceChildren();
 if(!window.turnstile)await new Promise((resolve,reject)=>{
  const tag=document.createElement('script');
  tag.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  tag.onload=resolve;tag.onerror=reject;document.head.append(tag);
 });
 const token=await new Promise((resolve,reject)=>window.turnstile.render(node,{
  sitekey:cfg.turnstile_site_key,theme:'dark',callback:resolve,'error-callback':reject
 }));
 const data=await request('/api/config',{'X-Turnstile-Token':token});
 if(!data.turnstile_verified)throw Error('验证失败');
 proof=data.turnstile_verified;node.replaceChildren();
}
async function load(){
 const id=++epoch;stop();attempts=0;
 detail=location.hash.replace(/%3A/ig,':').match(/^#\/server\/([a-z0-9_.:-]{1,64})$/i)?.[1]||'';
 $('#back').hidden=!detail;
 state('连接中');
 try{
  cfg=await (configPromise??=request('/api/config'));
  if(id!==epoch)return;
  if(cfg.site_title)document.title=$('h1').textContent=cfg.site_title;
  $('footer a').title=cfg.version||'';
  if(enabled(cfg.turnstile_enabled)&&!proof&&!enabled(cfg.verified))await verify();
  const suffix='?id='+encodeURIComponent(detail);
  const query=()=>detail?Promise.all([request('/api/server'+suffix),request('/api/history/all'+suffix+'&hours=0.167').catch(e=>{if([401,403].includes(e.code))throw e;return []})]):Promise.all([request('/api/servers')]);
  let result;
  try{result=await query()}catch(e){
   if(e.code!==403||!cfg.turnstile_site_key)throw e;
   await verify();result=await query();
  }
  if(id!==epoch)return;
  const [data,history]=result,list=detail?[data]:data.servers;
  if(!Array.isArray(list))throw Error('数据格式异常');
  flags=data.sysConfig||{};servers.clear();cards.replaceChildren();
  cards.classList.toggle('single',list.length===1);
  notice.hidden=!!list.length;notice.textContent='没有可显示的服务器';
  for(const s of list)mount(s,history);
  if(list.length)connect();else state('');
 }catch(e){
  if(epoch!==id)return;
  notice.hidden=false;cards.replaceChildren();servers.clear();state('未连接');
  notice.textContent=e.code===401?'请先点击右上角「管理」登录，再返回此页。':e.code===403?'访问验证未通过，请刷新重试。':'暂时无法读取监控数据，请刷新重试。';
 }
}
setInterval(()=>{
 if(document.hidden||paused)return;
 for(const o of servers.values()){
  const t=stamp(o.s.last_updated||o.s.timestamp);
  if(o.touchUntil>Date.now())continue;
  if(o.dirty||(o.live&&t&&Date.now()-t>=300000))render(o);
 }
},1000);
addEventListener('resize',()=>{for(const o of servers.values())o.redraw()});
addEventListener('hashchange',()=>{cards.replaceChildren();servers.clear();load()});
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){stop();state('已暂停')}
 else if(!paused)load();
});
$('#resume').onclick=()=>{paused=false;$('#resume').hidden=true;load()};
load();

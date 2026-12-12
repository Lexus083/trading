(() => {
"use strict";
const TFS=[["5m",300000],["15m",900000],["30m",1800000],["1h",3600000],["2h",7200000],["4h",14400000]];
const LIMIT=1500, BASE=300000, history=new Map(), signals=[], lastRun=new Map(), emitted=new Map(), sockets=[];
const quoteVolumes=new Map();
let symbols=[], started=false, seeding=false, generation=0, volumeRefreshBusy=false;
const $=id=>document.getElementById(id), wait=ms=>new Promise(r=>setTimeout(r,ms));
const price=v=>Number(v).toLocaleString("ru-RU",{maximumFractionDigits:v>=1000?2:v>=1?5:8});
const volume=v=>Number(v||0).toLocaleString("ru-RU",{notation:"compact",maximumFractionDigits:2});
function status(s){if($("formationsStatus"))$("formationsStatus").textContent=s;}
async function refresh24hVolumes(){
 if(volumeRefreshBusy)return;
 volumeRefreshBusy=true;
 const path="/fapi/v1/ticker/24hr";
 let error;
 try{
  for(const host of ["https://fapi.binance.com","https://fapi1.binance.com","https://fapi2.binance.com","https://fapi3.binance.com"]){
   try{
    const r=await fetch(host+path,{cache:"no-store"});
    if(!r.ok)throw Error("HTTP "+r.status);
    const rows=await r.json();
    for(const item of rows){
     const value=Number(item.quoteVolume);
     if(item.symbol&&Number.isFinite(value))quoteVolumes.set(item.symbol,value);
    }
    render();
    return;
   }catch(e){error=e;}
  }
  console.warn("24h quote volume update failed:",error);
 }finally{volumeRefreshBusy=false;}
}
async function getHistory(symbol){
 const path="/fapi/v1/klines?symbol="+encodeURIComponent(symbol)+"&interval=5m&limit="+LIMIT;
 let error;
 for(const host of ["https://fapi.binance.com","https://fapi1.binance.com","https://fapi2.binance.com","https://fapi3.binance.com"]){
  try{const r=await fetch(host+path,{cache:"no-store"});if(!r.ok)throw Error("HTTP "+r.status);return await r.json();}catch(e){error=e;}
 }
 throw error||Error("Binance unavailable");
}
function merge(symbol,c){
 let a=history.get(symbol)||[],i=a.findIndex(x=>x.t===c.t);
 if(i>=0)a[i]=c;else{a.push(c);a.sort((x,y)=>x.t-y.t);}
 if(a.length>LIMIT)a=a.slice(-LIMIT);
 history.set(symbol,a);
}
function aggregate(a,ms){
 const m=new Map();
 for(const c of a){const t=Math.floor(c.t/ms)*ms;let x=m.get(t);
  if(!x){x={t,o:c.o,h:c.h,l:c.l,c:c.c,v:0};m.set(t,x);}
  x.h=Math.max(x.h,c.h);x.l=Math.min(x.l,c.l);x.c=c.c;x.v+=c.v;
 }
 return [...m.values()].sort((a,b)=>a.t-b.t);
}
function pivots(a,key,high,from){
 const p=[];for(let i=Math.max(2,from);i<a.length-2;i++){let ok=true;
  for(let j=i-2;j<=i+2;j++){if(i===j)continue;if(high?a[j][key]>a[i][key]:a[j][key]<a[i][key]){ok=false;break;}}
  if(ok)p.push({i,v:a[i][key]});
 }return p;
}
function levelCluster(p,priceNow){
 let best=null;for(const x of p){const g=p.filter(y=>Math.abs(y.v-x.v)/x.v<.0035);if(g.length<2)continue;
  const v=g.reduce((s,y)=>s+y.v,0)/g.length,d=Math.abs(priceNow-v)/v;
  if(!best||g.length>best.n||(g.length===best.n&&d<best.d))best={v,n:g.length,d};
 }return best;
}
function detect(a){
 if(a.length<24)return[];
 const n=a.length,c=a[n-1],prev=a.slice(Math.max(0,n-25),n-1),hi=Math.max(...prev.map(x=>x.h)),lo=Math.min(...prev.map(x=>x.l));
 const avg=prev.slice(-20).reduce((s,x)=>s+x.v,0)/Math.max(1,Math.min(20,prev.length));
 const hs=pivots(a,"h",true,n-50),ls=pivots(a,"l",false,n-50),out=[];
 const rh=levelCluster(hs,c.c),rl=levelCluster(ls,c.c);
 if(rh&&rh.d<.025)out.push({type:"Повторный тест уровня",dir:c.c>=rh.v?"Вверх":"Вниз",level:rh.v,touches:rh.n,v:c.v,volumeRatio:avg?c.v/avg:1});
 if(rl&&rl.d<.025)out.push({type:"Повторный тест уровня",dir:c.c>=rl.v?"Вверх":"Вниз",level:rl.v,touches:rl.n,v:c.v,volumeRatio:avg?c.v/avg:1});
 const width=(hi-lo)/c.c,th=prev.filter(x=>Math.abs(x.h-hi)/hi<.006).length,tl=prev.filter(x=>Math.abs(x.l-lo)/lo<.006).length;
 if(width<.08&&th>=2&&tl>=2)out.push({type:"Боковой диапазон",dir:"Нейтрально",low:lo,high:hi,touches:th+tl,contraction:Math.max(0,1-width/.08),v:c.v,volumeRatio:avg?c.v/avg:1});
 if(n>=30){const old=a.slice(-25,-13),cur=a.slice(-13,-1),ow=Math.max(...old.map(x=>x.h))-Math.min(...old.map(x=>x.l)),cw=Math.max(...cur.map(x=>x.h))-Math.min(...cur.map(x=>x.l));
  const nearH=Math.abs(c.c-hi)/hi<.015,nearL=Math.abs(c.c-lo)/lo<.015;
  if(ow>0&&cw/ow<.72&&(nearH||nearL))out.push({type:"Сжатие у уровня",dir:nearH?"Вверх":"Вниз",level:nearH?hi:lo,touches:2,contraction:1-cw/ow,v:c.v,volumeRatio:avg?c.v/avg:1});
 }
 if(c.c>hi*1.0015&&c.v>avg*1.4)out.push({type:"Пробой консолидации",dir:"Вверх",level:hi,touches:2,v:c.v,volumeRatio:avg?c.v/avg:1});
 if(c.c<lo*.9985&&c.v>avg*1.4)out.push({type:"Пробой консолидации",dir:"Вниз",level:lo,touches:2,v:c.v,volumeRatio:avg?c.v/avg:1});
 return out;
}
function scoreSignal(p,tf,bars){
 const base={"Пробой консолидации":55,"Повторный тест уровня":38,"Боковой диапазон":35,"Сжатие у уровня":43}[p.type]||30;
 const touchBonus=Math.min(20,Math.max(0,(p.touches||0)-2)*5);
 const contractionBonus=Math.min(15,Math.max(0,p.contraction||0)*25);
 const volumeBonus=Math.min(15,Math.max(0,((p.volumeRatio||1)-1)*10));
 const durationBonus=Math.min(10,Math.max(0,bars.length-24)*.25);
 return Math.min(100,Math.round(base+touchBonus+contractionBonus+volumeBonus+durationBonus));
}
function stageOf(p){
 if(p.type==="Пробой консолидации")return "Пробой подтверждён";
 if(p.type==="Сжатие у уровня")return "Готова к пробою";
 return "Формируется";
}
function groupedSignals(){
 const groups=[];
 for(const s of signals){
  const mid=s.level!=null?s.level:(s.low+s.high)/2;
  let g=groups.find(x=>x.symbol===s.symbol&&x.type===s.type&&x.dir===s.dir&&((x.mid&&mid&&Math.abs(x.mid-mid)/mid<.006)||(!x.mid&&!mid)));
  if(!g){g={...s,mid,tfs:new Set([s.tf]),bestTf:s.tf,score:s.score,stage:s.stage};groups.push(g);}
  else{
   g.tfs.add(s.tf);
   if(s.score>g.score)g.score=s.score;
   if(TFS.findIndex(x=>x[0]===s.tf)>TFS.findIndex(x=>x[0]===g.bestTf)){
    const keepScore=Math.max(g.score,s.score);
    Object.assign(g,s);
    g.mid=mid;g.score=keepScore;g.bestTf=s.tf;
   }
  }
 }
 return groups.map(g=>({...g,tf:g.bestTf||g.tf,tfs:[...g.tfs].sort((a,b)=>TFS.findIndex(x=>x[0]===b)-TFS.findIndex(x=>x[0]===a)).join(", ")})).sort((a,b)=>b.score-a.score||b.time-a.time);
}
function render(){
 const body=$("formationsBody");if(!body)return;
 const all=groupedSignals(),min=Number($("formationMinScore")?.value||60),type=$("formationTypeFilter")?.value||"all",tf=$("formationTfFilter")?.value||"all",stage=$("formationStageFilter")?.value||"all",minVolume=Number($("formationVolumeFilter")?.value||0),symbolQuery=($("formationSymbolSearch")?.value||"").trim().toUpperCase();
 const shown=all.filter(s=>{
  const qv=quoteVolumes.get(s.symbol)||0;
  return (!symbolQuery||s.symbol.toUpperCase().includes(symbolQuery))&&s.score>=min&&(type==="all"||s.type===type)&&(tf==="all"||s.tfs.split(", ").includes(tf))&&(stage==="all"||s.stage===stage)&&(!minVolume||qv>=minVolume);
 });
 if(minVolume)shown.sort((a,b)=>(quoteVolumes.get(b.symbol)||0)-(quoteVolumes.get(a.symbol)||0)||b.score-a.score);
 if($("formationsCount"))$("formationsCount").textContent="Показано: "+shown.length+" · Всего групп: "+all.length+" · Скрыто слабых: "+all.filter(s=>s.score<min).length;
 if($("formationsUpdated"))$("formationsUpdated").textContent="Обновлено: "+new Date().toLocaleTimeString("ru-RU");
 body.innerHTML="";
 if(!shown.length){body.innerHTML='<tr><td colspan="10" class="volume-empty">Подходящих формаций нет. Можно снизить минимальный балл или изменить фильтры.</td></tr>';return;}
 for(const s of shown){const tr=document.createElement("tr"),vals=[new Date(s.time).toLocaleTimeString("ru-RU"),s.symbol,s.tfs,s.type,s.dir,s.stage,s.level!=null?price(s.level):(s.low!=null?price(s.low)+" — "+price(s.high):"—"),String(s.score),volume(s.v),volume(quoteVolumes.get(s.symbol)||0)];
  vals.forEach((v,i)=>{const td=document.createElement("td");td.textContent=v;if(i===3)td.className="formation-type";if(i===4)td.className=s.dir==="Вверх"?"formation-up":s.dir==="Вниз"?"formation-down":"";if(i===7)td.className=s.score>=80?"formation-score-high":"formation-score-medium";if(i===9)td.title="24h Quote Volume, USDT";tr.appendChild(td);});
  tr.title="Открыть график "+s.symbol;tr.addEventListener("click",()=>{if(window.openFormationOnChart)window.openFormationOnChart(s);});body.appendChild(tr);
 }
}
function analyze(symbol){
 const now=Date.now();if(now-(lastRun.get(symbol)||0)<12000)return;lastRun.set(symbol,now);
 const base=history.get(symbol);if(!base||base.length<30)return;
 for(const [tf,ms] of TFS){const bars=aggregate(base,ms);for(const p of detect(bars)){
  p.startTime=Math.floor(bars[Math.max(0,bars.length-45)].t/1000);p.endTime=Math.floor(bars[bars.length-1].t/1000);p.markerTime=p.endTime;
  const edge=p.level!=null?Number(p.level.toPrecision(5)):String(Number((p.low||0).toPrecision(5)))+"-"+String(Number((p.high||0).toPrecision(5)));
  const key=[symbol,tf,p.type,p.dir,edge].join("|");
  if(Date.now()-(emitted.get(key)||0)<1800000)continue;emitted.set(key,Date.now());
  const score=scoreSignal(p,tf,bars);if(score<60)continue;
  signals.unshift({time:Date.now(),symbol,tf,...p,score,stage:stageOf(p)});if(signals.length>1500)signals.length=1500;render();
 }}
}
function connect(){
 generation++;const gen=generation;sockets.forEach(s=>{try{s.close();}catch(_){}});sockets.length=0;
 for(let i=0;i<symbols.length;i+=150){const group=symbols.slice(i,i+150),streams=group.map(s=>s.toLowerCase()+"@kline_5m").join("/");
  const ws=new WebSocket("wss://fstream.binance.com/stream?streams="+streams);sockets.push(ws);
  ws.onopen=()=>{if(gen===generation)status("WebSocket подключён · "+symbols.length+" пар · 6 таймфреймов");};
  ws.onmessage=e=>{try{const k=JSON.parse(e.data).data.k;if(!k)return;merge(k.s,{t:+k.t,o:+k.o,h:+k.h,l:+k.l,c:+k.c,v:+k.q,closed:!!k.x});analyze(k.s);}catch(err){console.warn("Formation stream:",err);}};
  ws.onerror=()=>status("Ошибка WebSocket, выполняется переподключение...");
  ws.onclose=()=>{if(gen===generation)setTimeout(()=>{if(gen===generation)connect();},5000);};
 }
}
async function seed(){
 if(seeding)return;seeding=true;let done=0,failed=0;
 status("Загрузка истории 5m: 0 / "+symbols.length+" · первичный запуск может занять несколько минут.");
 for(const symbol of symbols){
  try{const rows=await getHistory(symbol),map=new Map(rows.map(r=>[+r[0],{t:+r[0],o:+r[1],h:+r[2],l:+r[3],c:+r[4],v:+r[7],closed:+r[6]<Date.now()}]));
   (history.get(symbol)||[]).forEach(c=>map.set(c.t,c));history.set(symbol,[...map.values()].sort((a,b)=>a.t-b.t).slice(-LIMIT));
  }catch(e){failed++;console.warn("Formation seed failed:",symbol,e);}
  done++;if(done%10===0||done===symbols.length)status("История: "+done+" / "+symbols.length+(failed?" · ошибок "+failed:"")+" · поток уже работает");
  analyze(symbol);await wait(310);
 }
 seeding=false;status("Сканирование активно · "+(symbols.length-failed)+" пар · 5m / 15m / 30m / 1h / 2h / 4h · WebSocket");
}
function start(list){if(started||!Array.isArray(list)||!list.length)return;started=true;symbols=[...new Set(list)];connect();refresh24hVolumes();setInterval(refresh24hVolumes,60000);seed();}
window.addEventListener("cryptochart:symbols-ready",e=>start(e.detail?.symbols||[]));
for(const id of ["formationMinScore","formationTypeFilter","formationTfFilter","formationStageFilter","formationVolumeFilter"])$(id)?.addEventListener("change",render);
$("formationSymbolSearch")?.addEventListener("input",render);
$("refreshFormations")?.addEventListener("click",()=>{if(symbols.length){connect();status("WebSocket переподключён, история сохранена.");}});
})();
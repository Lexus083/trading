(() => {
"use strict";
const TFS=[["5m",300000],["15m",900000],["30m",1800000],["1h",3600000],["2h",7200000],["4h",14400000]];
const LIMIT=1500, BASE=300000, history=new Map(), signals=[], lastRun=new Map(), emitted=new Map(), sockets=[];
const quoteVolumes=new Map();
let symbols=[], started=false, seeding=false, generation=0, volumeRefreshBusy=false, entryRenderTimer=null, entryRefreshBusy=false, formationRenderTimer=null;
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
 let a=history.get(symbol)||[];
 const last=a[a.length-1];
 if(last&&last.t===c.t)a[a.length-1]=c;
 else if(!last||c.t>last.t)a.push(c);
 else{
  let lo=0,hi=a.length;
  while(lo<hi){const mid=(lo+hi)>>1;if(a[mid].t<c.t)lo=mid+1;else hi=mid;}
  if(a[lo]?.t===c.t)a[lo]=c;else a.splice(lo,0,c);
 }
 if(a.length>LIMIT)a.splice(0,a.length-LIMIT);
 history.set(symbol,a);
}
function aggregate(a,ms){
 const m=new Map();
 for(const c of a){
  const t=Math.floor(c.t/ms)*ms;
  let x=m.get(t);
  if(!x){x={t,o:c.o,h:c.h,l:c.l,c:c.c,v:0,closed:true,count:0};m.set(t,x);}
  x.h=Math.max(x.h,c.h);x.l=Math.min(x.l,c.l);x.c=c.c;x.v+=c.v;
  x.closed=x.closed&&!!c.closed;
  x.count++;
 }
 return [...m.values()].map(x=>({...x,closed:x.closed&&x.count>=ms/BASE}));
}
function pivots(a,key,high,from){
 const p=[];for(let i=Math.max(2,from);i<a.length-2;i++){let ok=true;
  for(let j=i-2;j<=i+2;j++){if(i===j)continue;if(high?a[j][key]>a[i][key]:a[j][key]<a[i][key]){ok=false;break;}}
  if(ok)p.push({i,v:a[i][key]});
 }return p;
}
function levelCluster(p,priceNow){
 if(!p.length)return null;
 const values=p.map(x=>x.v).filter(v=>Number.isFinite(v)&&v>0).sort((a,b)=>a-b);
 const prefix=new Array(values.length+1).fill(0);
 for(let i=0;i<values.length;i++)prefix[i+1]=prefix[i]+values[i];
 const upperBound=value=>{let lo=0,hi=values.length;while(lo<hi){const mid=(lo+hi)>>1;if(values[mid]<=value)lo=mid+1;else hi=mid;}return lo;};
 const lowerBound=value=>{let lo=0,hi=values.length;while(lo<hi){const mid=(lo+hi)>>1;if(values[mid]<value)lo=mid+1;else hi=mid;}return lo;};
 let best=null;
 for(const x of p){
  if(!Number.isFinite(x.v)||x.v<=0)continue;
  const left=upperBound(x.v*(1-.0035)),right=lowerBound(x.v*(1+.0035)),n=right-left;
  if(n<2)continue;
  const v=(prefix[right]-prefix[left])/n,d=Math.abs(priceNow-v)/v;
  if(!best||n>best.n||(n===best.n&&d<best.d))best={v,n,d};
 }
 return best;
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

function regressionLine(values){
 const n=values.length;if(n<2)return null;
 const mx=(n-1)/2,my=values.reduce((s,v)=>s+v,0)/n;
 let num=0,den=0;for(let i=0;i<n;i++){num+=(i-mx)*(values[i]-my);den+=(i-mx)*(i-mx);}
 const slope=den?num/den:0,intercept=my-slope*mx;
 const predicted=values.map((_,i)=>intercept+slope*i);
 const ssTot=values.reduce((s,v)=>s+(v-my)**2,0);
 const ssRes=values.reduce((s,v,i)=>s+(v-predicted[i])**2,0);
 return {slope,intercept,r2:ssTot?Math.max(0,1-ssRes/ssTot):1,predicted};
}
function formationTimes(windowBars){
 const first=windowBars[0],last=windowBars[windowBars.length-1];
 return {startTime:Math.floor(first.t/1000),endTime:Math.floor((last.t+900000)/1000),markerTime:Math.floor((last.t+900000)/1000),time:last.t+900000};
}
function detectStaircaseTrend(source){
 const bars=source.filter(x=>x.closed);if(bars.length<6)return[];
 let best=null;
 const maxLen=Math.min(24,bars.length);
 for(let len=6;len<=maxLen;len++){
  const w=bars.slice(-len);
  if(w.some(x=>x.c<=x.o||x.c<=0||x.o<=0))continue;
  let orderly=true;
  for(let i=1;i<w.length;i++){
   if(w[i].c<=w[i-1].c||w[i].l<w[i-1].l*.9985||w[i].h<w[i-1].h*.997){orderly=false;break;}
  }
  if(!orderly)continue;
  const bodies=w.map(x=>Math.abs(x.c-x.o)/x.o),avgBody=bodies.reduce((s,v)=>s+v,0)/len;
  if(avgBody<=0)continue;
  const variance=bodies.reduce((s,v)=>s+(v-avgBody)**2,0)/len;
  const cv=Math.sqrt(variance)/avgBody;
  if(cv>.65||Math.max(...bodies)/Math.max(.00000001,Math.min(...bodies))>2.8)continue;
  const fit=regressionLine(w.map(x=>x.c));
  const move=(w[len-1].c-w[0].o)/w[0].o;
  if(!fit||fit.r2<.88||move<.0025)continue;
  best={type:"Лестничный тренд",dir:"Вверх",level:fit.predicted[len-1],lineStartValue:fit.predicted[0],lineEndValue:fit.predicted[len-1],candles:len,bodyConsistency:cv,trendFit:fit.r2,movePercent:move*100,deviationPercent:Math.max(...w.map((x,i)=>Math.abs(x.c-fit.predicted[i])/fit.predicted[i]))*100,v:w[len-1].v,...formationTimes(w)};
 }
 return best?[best]:[];
}
function detectSustainedSlopedTrend(source){
 const bars=source.filter(x=>x.closed);if(bars.length<7)return[];
 let best=null;
 const maxLen=Math.min(36,bars.length);
 for(let len=7;len<=maxLen;len++){
  const w=bars.slice(-len),start=w[0],end=w[len-1];
  const move=(end.c-start.c)/start.c;
  if(Math.abs(move)<.0025)continue;
  const up=move>0,values=w.map(x=>up?x.l:x.h),fit=regressionLine(values);
  if(!fit||(up?fit.slope<=0:fit.slope>=0)||fit.r2<.70)continue;
  const distances=w.map((x,i)=>Math.abs((up?x.l:x.h)-fit.predicted[i])/fit.predicted[i]);
  const touches=distances.filter(d=>d<=.0025).length;
  const maxDeviation=Math.max(...distances);
  if(touches<3||maxDeviation>.006)continue;
  best={type:"Устойчивый тренд вдоль линии",dir:up?"Вверх":"Вниз",level:fit.predicted[len-1],lineStartValue:fit.predicted[0],lineEndValue:fit.predicted[len-1],candles:len,touches,deviationPercent:maxDeviation*100,trendFit:fit.r2,movePercent:Math.abs(move)*100,v:end.v,...formationTimes(w)};
 }
 return best?[best]:[];
}


const entrySetups=new Map();
function evaluateEntrySetup(symbol,base){
 const closed=base.filter(x=>x.closed);
 if(closed.length<120)return null;
 const hourly=aggregate(closed,3600000).filter(x=>x.closed);
 const quarter=aggregate(closed,900000).filter(x=>x.closed);
 if(hourly.length<40||quarter.length<20)return null;
 const h=hourly.slice(-100),q=quarter.slice(-24),last=q[q.length-1],prior=q.slice(-9,-1);
 const trendBars=h.slice(-24),fit=regressionLine(trendBars.map(x=>x.c));
 const trendMove=(trendBars[trendBars.length-1].c-trendBars[0].c)/trendBars[0].c;
 const trend=trendMove>.004?"Вверх":trendMove<-.004?"Вниз":"Нейтрально";
 const highs=pivots(h,"h",true,Math.max(2,h.length-90));
 const lows=pivots(h,"l",false,Math.max(2,h.length-90));
 // Сопротивление должно быть выше цены, поддержка — ниже.
 // Кластеры по другую сторону цены не могут подтверждать направление сделки.
 const resistance=levelCluster(highs.filter(x=>x.v>last.c),last.c);
 const support=levelCluster(lows.filter(x=>x.v<last.c),last.c);
 const avgVol=q.slice(-21,-1).reduce((s,x)=>s+x.v,0)/Math.max(1,q.slice(-21,-1).length);
 const volumeRatio=avgVol>0?last.v/avgVol:1;
 const localHigh=Math.max(...prior.map(x=>x.h)),localLow=Math.min(...prior.map(x=>x.l));
 const nearSupport=support&&Math.abs(last.c-support.v)/support.v<=.012;
 const nearResistance=resistance&&Math.abs(last.c-resistance.v)/resistance.v<=.012;
 const longBreak=last.c>localHigh*1.0005&&last.c>last.o;
 const shortBreak=last.c<localLow*.9995&&last.c<last.o;
 const longBounce=nearSupport&&last.c>last.o&&last.c>q[q.length-2].h;
 const shortReject=nearResistance&&last.c<last.o&&last.c<q[q.length-2].l;
 const candidates=[];
 for(const side of ["LONG","SHORT"]){
  const isLong=side==="LONG",level=isLong?support:resistance,near=isLong?nearSupport:nearResistance;
  const lastTwoClosed=q.slice(-2);
  const closeConfirmed=!!level&&lastTwoClosed.length===2&&lastTwoClosed.every(x=>isLong?x.c>level.v:x.c<level.v);
  const rawTrigger=isLong?(longBreak||longBounce):(shortBreak||shortReject);
  // Прокол тенью не считается закреплением: нужны два последовательных закрытия 15m за уровнем.
  const trigger=rawTrigger&&closeConfirmed;
  const trendPoints=trend===(isLong?"Вверх":"Вниз")?25:trend==="Нейтрально"?10:0;
  const levelDistance=level?Math.abs(last.c-level.v)/level.v:1;
  const levelPoints=near?Math.round(25*Math.max(0,1-levelDistance/.012)):0;
  const triggerPoints=trigger?20:(near?8:0);
  const volumePoints=Math.round(15*Math.min(1,Math.max(0,(volumeRatio-.8)/.8)));
  const swing= q.slice(-7,-1);
  const stop=isLong?Math.min(...swing.map(x=>x.l))*.9985:Math.max(...swing.map(x=>x.h))*1.0015;
  const entry=last.c,risk=Math.abs(entry-stop);
  if(!Number.isFinite(risk)||risk<=0||(isLong&&stop>=entry)||(!isLong&&stop<=entry))continue;
  const opposite=isLong?resistance:support;
  const projected=entry+(isLong?1:-1)*risk*2.2;
  const target=opposite?(isLong&&opposite.v>entry?Math.min(projected,opposite.v):!isLong&&opposite.v<entry?Math.max(projected,opposite.v):projected):projected;
  const reward=isLong?target-entry:entry-target;
  const rr=reward/risk;
  const rrPoints=rr>=3?15:rr>=2?12:rr>=1.5?7:0;
  const score=Math.min(100,trendPoints+levelPoints+triggerPoints+volumePoints+rrPoints);
  let stage="Наблюдение";
  if(near&&(levelPoints>=10||trendPoints>=10))stage="Подготовка";
  if(near&&trigger&&score>=65&&rr>=2)stage="Вход подтверждён";
  if(!near&&!trigger)continue;
  if(stage==="Наблюдение"&&score<25)continue;
  candidates.push({
   symbol,side,stage,entry,stop,target,rr,score,trend,volumeRatio,
   level:level?.v||null,levelTouches:level?.n||0,trigger,closeConfirmed,
   reason:[level?(isLong?"Поддержка":"Сопротивление")+" "+price(level.v)+" ("+level.n+" кас.)":"Нет подтверждённой часовой зоны", "Тренд 1H: "+trend, !closeConfirmed?"Нет двух закрытий 15m за уровнем":trigger?(longBreak||shortBreak?"Закрытие 15m за локальным экстремумом":"Отбой от часовой зоны"):"Триггер 15m ещё не подтверждён", "Объём "+volumeRatio.toFixed(2)+"× среднего"].join(" · "),
   time:last.t+900000
  });
 }
 candidates.sort((a,b)=>b.score-a.score);
 return candidates[0]||null;
}
function renderEntrySetups(){
 const body=$("entriesBody");if(!body)return;
 const rows=[...entrySetups.values()].filter(x=>Date.now()-x.time<6*3600000).sort((a,b)=>(b.stage==="Вход подтверждён")-(a.stage==="Вход подтверждён")||b.score-a.score||b.time-a.time);
 $("entriesCount").textContent="Кандидатов: "+rows.length+" · подтверждено: "+rows.filter(x=>x.stage==="Вход подтверждён").length;
 $("entriesStatus").textContent="Пересчёт по закрытым свечам · "+new Date().toLocaleTimeString("ru-RU");
 body.innerHTML="";
 if(!rows.length){body.innerHTML='<tr><td colspan="9" class="volume-empty">Сейчас нет подходящих условий. Сканер продолжает наблюдение.</td></tr>';return;}
 for(const s of rows){
  const tr=document.createElement("tr");
  const vals=[s.symbol,s.side,s.stage,price(s.entry),price(s.stop),price(s.target),Number.isFinite(s.rr)?("1:"+s.rr.toFixed(2)):"—",s.score+"/100",s.reason];
  vals.forEach((v,i)=>{const td=document.createElement("td");td.textContent=v;if(i===1)td.className=s.side==="LONG"?"entry-long":"entry-short";if(i===2)td.className=s.stage==="Вход подтверждён"?"entry-stage-confirmed":s.stage==="Подготовка"?"entry-stage-prep":"entry-stage-watch";if(i===7&&s.score>=75)td.className="entry-score-high";tr.appendChild(td);});
  tr.title="Открыть график "+s.symbol;
  tr.addEventListener("click",()=>{if(window.openFormationOnChart)window.openFormationOnChart({symbol:s.symbol,tf:"15m",startTime:Math.floor((s.time-24*3600000)/1000),endTime:Math.floor(s.time/1000),entryPrice:s.entry,level:s.level,levelType:s.side==="SHORT"?"СОПРОТИВЛЕНИЕ":"ПОДДЕРЖКА",side:s.side});});
  body.appendChild(tr);
 }
}

function detectTrendBreakLevels(source){
 const bars=source.filter(x=>x.closed),out=[];
 if(bars.length<12)return out;
 const last=bars.length-1,current=bars[last].c,candidates={resistance:[],support:[]};
 // Минимальный разворот — 5%; последние 6 закрытых часов не используем.
 for(let i=2;i<=last-6;i++){
  const p=bars[i],hi=p.h,lo=p.l;
  const isHigh=hi>bars[i-1].h&&hi>=bars[i-2].h&&hi>=bars[i+1].h&&hi>bars[i+2].h;
  const isLow=lo<bars[i-1].l&&lo<=bars[i-2].l&&lo<=bars[i+1].l&&lo<bars[i+2].l;
  if(isHigh&&hi>current){
   let minAfter=Infinity,broken=false;
   for(let j=i+1;j<=last;j++){minAfter=Math.min(minAfter,bars[j].l);if(bars[j].c>hi*1.0015){broken=true;break;}}
   const reversal=(hi-minAfter)/hi;
   if(!broken&&reversal>=.05)candidates.resistance.push({type:"Излом тренда",dir:"Вниз",level:hi,v:p.v,reversalPercent:reversal*100,pivotTime:p.t,startTime:Math.floor(p.t/1000),endTime:Math.floor((bars[last].t+3600000)/1000),markerTime:Math.floor(p.t/1000),time:p.t});
  }
  if(isLow&&lo<current){
   let maxAfter=-Infinity,broken=false;
   for(let j=i+1;j<=last;j++){maxAfter=Math.max(maxAfter,bars[j].h);if(bars[j].c<lo*.9985){broken=true;break;}}
   const reversal=(maxAfter-lo)/lo;
   if(!broken&&reversal>=.05)candidates.support.push({type:"Излом тренда",dir:"Вверх",level:lo,v:p.v,reversalPercent:reversal*100,pivotTime:p.t,startTime:Math.floor(p.t/1000),endTime:Math.floor((bars[last].t+3600000)/1000),markerTime:Math.floor(p.t/1000),time:p.t});
  }
 }
 const nearest=(items,side)=>{
  items.sort((a,b)=>side==="resistance"?a.level-b.level:b.level-a.level);
  const picked=[];
  for(const x of items){if(picked.some(y=>Math.abs(y.level-x.level)/x.level<.0035))continue;picked.push(x);if(picked.length===3)break;}
  return picked;
 };
 return [...nearest(candidates.resistance,"resistance"),...nearest(candidates.support,"support")];
}
function detectImpulseTail(bars){
 const out=[];
 if(bars.length<21)return out;
 const qualifies=i=>{
  const c=bars[i];
  if(!c||!c.closed)return null;
  const prev=bars.slice(i-20,i);
  if(prev.length!==20||prev.some(x=>!x.closed))return null;
  const avgRange=prev.reduce((s,x)=>s+(x.h-x.l),0)/20;
  const avgVolume=prev.reduce((s,x)=>s+x.v,0)/20;
  const range=c.h-c.l;
  if(avgRange<=0||avgVolume<=0)return null;
  const rangeRatio=range/avgRange,volumeRatio=c.v/avgVolume;
  if(rangeRatio<3||volumeRatio<1.2)return null;
  const dir=c.c>=c.o?"Вверх":"Вниз";
  return {
   type:"Импульсный хвост",dir,
   level:dir==="Вверх"?c.h:c.l,
   v:c.v,rangeRatio,volumeRatio,impulseRange:range,
   impulseOpen:c.o,impulseClose:c.c,
   impulseHigh:c.h,impulseLow:c.l,impulseTime:c.t
  };
 };
 for(let i=20;i<bars.length;i++){
  const current=qualifies(i);
  if(!current)continue;
  if(qualifies(i+1))continue;
  current.startTime=Math.floor(bars[i].t/1000);
  current.endTime=Math.floor((bars[i].t+3600000)/1000);
  current.markerTime=current.endTime;
  current.time=bars[i].t+3600000;
  out.push(current);
 }
 return out;
}
function scoreSignal(p,tf,bars){
 const base=(p.type==="Лестничный тренд"||p.type==="Устойчивый тренд вдоль линии")?60:(p.type==="Импульсный хвост"?60:(p.type==="Излом тренда"?65:({"Пробой консолидации":55,"Повторный тест уровня":38,"Боковой диапазон":35,"Сжатие у уровня":43}[p.type]||30)));
 const touchBonus=Math.min(20,Math.max(0,(p.touches||0)-2)*5);
 const contractionBonus=Math.min(15,Math.max(0,p.contraction||0)*25);
 const volumeBonus=p.type==="Импульсный хвост"?Math.min(15,Math.max(0,((p.volumeRatio||1)-1)*8)):Math.min(15,Math.max(0,((p.volumeRatio||1)-1)*10));
 const rangeBonus=p.type==="Импульсный хвост"?Math.min(25,Math.max(0,((p.rangeRatio||3)-3)*8)):(p.type==="Излом тренда"?Math.min(20,Math.max(0,((p.reversalPercent||5)-5)*1.5)):0);
 const durationBonus=Math.min(10,Math.max(0,bars.length-24)*.25);
 return Math.min(100,Math.round(base+touchBonus+contractionBonus+volumeBonus+durationBonus+rangeBonus));
}
function stageOf(p){
 if(p.type==="Лестничный тренд"||p.type==="Устойчивый тренд вдоль линии")return "Тренд формируется";
 if(p.type==="Импульсный хвост")return "Импульс обнаружен";
 if(p.type==="Излом тренда")return "Уровень найден";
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
 for(const s of shown){
  const tr=document.createElement("tr");
  const scoreLabel=(s.type==="Лестничный тренд"||s.type==="Устойчивый тренд вдоль линии")
   ?String(s.score)+" · свечей "+s.candles+(s.touches?" · касаний "+s.touches:"")+" · ход "+s.movePercent.toFixed(2)+"%"
   :s.type==="Импульсный хвост"
   ?String(s.score)+" · диапазон "+s.rangeRatio.toFixed(1)+"× · объём "+s.volumeRatio.toFixed(1)+"×"
   :s.type==="Излом тренда"?String(s.score)+" · разворот "+s.reversalPercent.toFixed(1)+"%":String(s.score);
  const vals=[new Date(s.time).toLocaleTimeString("ru-RU"),s.symbol,s.tfs,s.type,s.dir,s.stage,s.level!=null?price(s.level):(s.low!=null?price(s.low)+" — "+price(s.high):"—"),scoreLabel,volume(s.v),volume(quoteVolumes.get(s.symbol)||0)];
  vals.forEach((v,i)=>{const td=document.createElement("td");td.textContent=v;if(i===3)td.className="formation-type";if(i===4)td.className=s.dir==="Вверх"?"formation-up":s.dir==="Вниз"?"formation-down":"";if(i===7){td.className=s.score>=80?"formation-score-high":"formation-score-medium";if(s.type==="Импульсный хвост")td.title="Диапазон свечи: "+s.rangeRatio.toFixed(2)+" от среднего. Объём: "+s.volumeRatio.toFixed(2)+" от среднего.";}if(i===9)td.title="24h Quote Volume, USDT";tr.appendChild(td);});
  tr.title="Открыть график "+s.symbol;tr.addEventListener("click",()=>{if(window.openFormationOnChart)window.openFormationOnChart(s);});body.appendChild(tr);
 }
}
function scheduleEntrySetupsRender(){
 if(entryRenderTimer)return;
 entryRenderTimer=setTimeout(()=>{entryRenderTimer=null;renderEntrySetups();},750);
}
function scheduleFormationRender(){
 if(formationRenderTimer)return;
 formationRenderTimer=setTimeout(()=>{formationRenderTimer=null;render();},600);
}
function analyze(symbol,force=false){
 const base=history.get(symbol);if(!base||base.length<30)return;
 const now=Date.now();if(!force&&now-(lastRun.get(symbol)||0)<12000)return;lastRun.set(symbol,now);
 const setup=evaluateEntrySetup(symbol,base);
 if(setup)entrySetups.set(symbol,setup);else entrySetups.delete(symbol);
 scheduleEntrySetupsRender();
 for(const [tf,ms] of TFS){
  const bars=aggregate(base,ms);
  const found=tf==="1h"?[...detectTrendBreakLevels(bars)]:tf==="15m"?[...detectStaircaseTrend(bars),...detectSustainedSlopedTrend(bars)]:[];
  for(const p of [...detect(bars),...found]){
   if(p.type!=="Импульсный хвост"&&p.type!=="Излом тренда"&&p.type!=="Лестничный тренд"&&p.type!=="Устойчивый тренд вдоль линии"){
    p.startTime=Math.floor(bars[Math.max(0,bars.length-45)].t/1000);
    p.endTime=Math.floor(bars[bars.length-1].t/1000);
    p.markerTime=p.endTime;
   }
   const edge=p.level!=null?Number(p.level.toPrecision(5)):String(Number((p.low||0).toPrecision(5)))+"-"+String(Number((p.high||0).toPrecision(5)));
   const key=(p.type==="Лестничный тренд"||p.type==="Устойчивый тренд вдоль линии")
    ?[symbol,tf,p.type,p.dir,p.startTime].join("|")
    :p.type==="Импульсный хвост"
    ?[symbol,tf,p.type,p.dir,edge,p.impulseTime].join("|")
    : (p.type==="Излом тренда"?[symbol,tf,p.type,p.dir,edge,p.pivotTime].join("|"):[symbol,tf,p.type,p.dir,edge].join("|"));
   if(Date.now()-(emitted.get(key)||0)<1800000)continue;
   const score=scoreSignal(p,tf,bars);if(score<60)continue;
   emitted.set(key,Date.now());
   signals.unshift({time:p.time||Date.now(),symbol,tf,...p,score,stage:stageOf(p)});
   if(signals.length>1500)signals.length=1500;
   scheduleFormationRender();
  }
 }
}
function connect(){
 generation++;const gen=generation;sockets.forEach(s=>{try{s.close();}catch(_){}});sockets.length=0;
 for(let i=0;i<symbols.length;i+=150){const group=symbols.slice(i,i+150),streams=group.map(s=>s.toLowerCase()+"@kline_5m").join("/");
  const ws=new WebSocket("wss://fstream.binance.com/stream?streams="+streams);sockets.push(ws);
  ws.onopen=()=>{if(gen===generation)status("WebSocket подключён · "+symbols.length+" пар · 6 таймфреймов");};
  ws.onmessage=e=>{try{const k=JSON.parse(e.data).data.k;if(!k||!k.x)return;merge(k.s,{t:+k.t,o:+k.o,h:+k.h,l:+k.l,c:+k.c,v:+k.q,closed:true});analyze(k.s);}catch(err){console.warn("Formation stream:",err);}};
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
  analyze(symbol,true);await wait(310);
 }
 seeding=false;renderEntrySetups();status("Сканирование активно · "+(symbols.length-failed)+" пар · 5m / 15m / 30m / 1h / 2h / 4h · WebSocket");
}
function start(list){if(started||!Array.isArray(list)||!list.length)return;started=true;symbols=[...new Set(list)];connect();refresh24hVolumes();setInterval(refresh24hVolumes,60000);seed();}
window.addEventListener("cryptochart:symbols-ready",e=>start(e.detail?.symbols||[]));
for(const id of ["formationMinScore","formationTypeFilter","formationTfFilter","formationStageFilter","formationVolumeFilter"])$(id)?.addEventListener("change",render);
$("formationSymbolSearch")?.addEventListener("input",render);
$("refreshFormations")?.addEventListener("click",()=>{if(symbols.length){connect();status("WebSocket переподключён, история сохранена.");}});
$("refreshEntries")?.addEventListener("click",()=>{if(entryRefreshBusy||!symbols.length)return;entryRefreshBusy=true;let index=0;status("Обновление точек входа: 0 / "+symbols.length);const runChunk=()=>{const end=Math.min(index+12,symbols.length);for(;index<end;index++)analyze(symbols[index],true);if(index<symbols.length){status("Обновление точек входа: "+index+" / "+symbols.length);setTimeout(runChunk,0);}else{entryRefreshBusy=false;renderEntrySetups();status("Сканирование активно · обновление точек входа завершено.");}};runChunk();});
})();
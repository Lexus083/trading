(() => {
"use strict";
const TFS=[["5m",300000],["15m",900000],["30m",1800000],["1h",3600000],["2h",7200000],["4h",14400000]];
const LIMIT=1000, BASE=300000, history=new Map(), signals=[], lastRun=new Map(), emitted=new Map(), sockets=[];
const quoteVolumes=new Map(), dailyHistory=new Map(), livePrices=new Map();
const expandedEntryDetails=new Set();
let livePriceRefreshBusy=false, livePriceTimer=null,restPausedUntil=0;
let binanceQueue=Promise.resolve(),lastBinanceRequestAt=0;
let symbols=[], started=false, seeding=false, generation=0, reconnectTimer=null, volumeRefreshBusy=false, entryRenderTimer=null, entryRefreshBusy=false, formationRenderTimer=null, restPaused=false, streamHealthTimer=null, streamRecoveryBusy=false, lastStreamRecoveryAt=0;
const $=id=>document.getElementById(id), wait=ms=>new Promise(r=>setTimeout(r,ms));
const price=v=>Number(v).toLocaleString("ru-RU",{maximumFractionDigits:v>=1000?2:v>=1?5:8});
const volume=v=>Number(v||0).toLocaleString("ru-RU",{notation:"compact",maximumFractionDigits:2});
function status(s){if($("formationsStatus"))$("formationsStatus").textContent=s;}
function requestBinance(path){
 const task=binanceQueue.then(async()=>{
  if(restPaused&&Date.now()<restPausedUntil){
   const seconds=Math.ceil((restPausedUntil-Date.now())/1000);
   throw new Error("Binance REST на паузе после ограничения; автоматическая повторная попытка через "+seconds+" сек.");
  }
  if(restPaused){
   restPaused=false;
   restPausedUntil=0;
   status("Повторная проверка Binance REST после паузы ограничения.");
   console.info("Binance REST cooldown elapsed; retrying automatically.");
  }
  const url=(location.hostname==="localhost"||location.hostname==="127.0.0.1")
   ?"/api/binance"+path
   :"https://fapi.binance.com"+path;
  for(let attempt=0;attempt<3;attempt++){
   const waitForSlot=Math.max(0,1200-(Date.now()-lastBinanceRequestAt));
   if(waitForSlot)await wait(waitForSlot);
   lastBinanceRequestAt=Date.now();
   let response,body;
   try{
    response=await fetch(url,{cache:"no-store"});
    body=await response.text();
   }catch(fetchError){
    if(attempt<2){await wait(3000*(attempt+1));continue;}
    throw fetchError;
   }
   if(response.ok){
    if(!body.trim())throw new Error("Binance proxy вернул пустой ответ (HTTP "+response.status+"). Проверьте доступ локального сервера к Binance.");
    try{return JSON.parse(body);}catch(parseError){
     throw new Error("Binance proxy вернул некорректный JSON: "+parseError.message);
    }
   }
   let detail="";
   try{const payload=body?JSON.parse(body):null;detail=payload?.msg||payload?.detail||payload?.error||"";}catch(_){detail=body.slice(0,240);}
   if(response.status===429){
    const delay=30000*(attempt+1);
    console.warn("Binance rate limit; retrying after",delay/1000,"seconds.");
    await wait(delay);
    continue;
   }
   if(response.status===418){
    restPaused=true;
    restPausedUntil=Date.now()+5*60*1000;
    const error=new Error("Binance HTTP 418; REST автоматически повторит запрос через 5 минут"+(detail?": "+detail:""));
    error.rateLimited=true;
    throw error;
   }
   if([500,502,503,504].includes(response.status)&&attempt<2){
    await wait(3000*(attempt+1));
    continue;
   }
   throw new Error("Binance HTTP "+response.status+(detail?": "+detail:""));
  }
  restPaused=true;
  restPausedUntil=Date.now()+2*60*1000;
  const error=new Error("Binance HTTP 429: лимит запросов. REST автоматически повторит запрос через 2 минуты.");
  error.rateLimited=true;
  throw error;
 });
 binanceQueue=task.catch(()=>{});
 return task;
}
async function refreshLivePrices(){
 if(livePriceRefreshBusy||!symbols.length||restPaused)return;
 livePriceRefreshBusy=true;
 try{
  const rows=await requestBinance("/fapi/v1/ticker/price");
  const now=Date.now();
  for(const item of rows){
   const value=Number(item.price);
   if(item.symbol&&Number.isFinite(value)&&value>0)livePrices.set(item.symbol,{price:value,time:now});
  }
  let changed=false;
  for(const [symbol,setup] of entrySetups){
   const quote=livePrices.get(symbol);
   if(!quote)continue;
   setup.currentPrice=quote.price;
   setup.priceUpdatedAt=quote.time;
   setup.entryDeviationPercent=Math.abs(quote.price-setup.entryPrice)/setup.entryPrice*100;
   setup.adverseMovePercent=setup.side==="LONG"
    ?Math.max(0,(setup.entryPrice-quote.price)/setup.entryPrice*100)
    :Math.max(0,(quote.price-setup.entryPrice)/setup.entryPrice*100);
   const freshness=assessEntryFreshness(setup,quote.price);
   setup.entryStatus=setup.invalidated?"invalidated":freshness.status;
   setup.entryStatusLabel=setup.invalidated?"Сценарий нарушен по уровню":freshness.label;
   setup.passedObstacleCount=freshness.passed.length;
   changed=true;
  }
  if(changed)scheduleEntrySetupsRender();
 }catch(error){console.warn("Live entry prices update failed:",error);}
 finally{livePriceRefreshBusy=false;}
}
async function refresh24hVolumes(){
 if(volumeRefreshBusy||restPaused)return;
 volumeRefreshBusy=true;
 const path="/fapi/v1/ticker/24hr";
 let error;
 try{
  try{
    const rows=await requestBinance(path);
    for(const item of rows){
     const value=Number(item.quoteVolume);
     if(item.symbol&&Number.isFinite(value))quoteVolumes.set(item.symbol,value);
    }
    render();
  }catch(e){
   error=e;
   console.warn("24h quote volume update failed:",error);
  }
 }finally{volumeRefreshBusy=false;}
}
async function getDailyHistory(symbol){
 const path="/fapi/v1/klines?symbol="+encodeURIComponent(symbol)+"&interval=1d&limit=240";
 const rows=await requestBinance(path);
 return rows.map(x=>({t:+x[0],o:+x[1],h:+x[2],l:+x[3],c:+x[4],v:+x[7],closed:+x[6]<Date.now()})).filter(x=>x.closed);
}
async function getHistory(symbol){
 const path="/fapi/v1/klines?symbol="+encodeURIComponent(symbol)+"&interval=5m&limit="+LIMIT;
 return requestBinance(path);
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
  const touchIndexes=distances.map((d,i)=>d<=.0025?i:-1).filter(i=>i>=0);
  // Соседние свечи возле линии — один подход, а не отдельные касания.
  const touchEpisodes=[];
  for(const index of touchIndexes){
   const previous=touchEpisodes[touchEpisodes.length-1];
   if(previous!==undefined&&index-previous<=2)touchEpisodes[touchEpisodes.length-1]=index;
   else touchEpisodes.push(index);
  }
  const touches=touchEpisodes.length;
  const maxDeviation=Math.max(...distances);
  if(touches<3||maxDeviation>.006)continue;
  best={type:"Устойчивый тренд вдоль линии",dir:up?"Вверх":"Вниз",level:fit.predicted[len-1],lineStartValue:fit.predicted[0],lineEndValue:fit.predicted[len-1],candles:len,touches,touchBars:touchIndexes.length,deviationPercent:maxDeviation*100,trendFit:fit.r2,movePercent:Math.abs(move)*100,v:end.v,...formationTimes(w)};
 }
 return best?[best]:[];
}

function detectCombatTrend(source){
 const bars=(source||[]).filter(x=>x.closed);
 if(bars.length<12)return[];
 const maxLen=Math.min(48,bars.length),found=[];
 for(const up of [true,false]){
  let best=null;
  for(let len=12;len<=maxLen;len++){
   const w=bars.slice(-len),start=w[0],end=w[len-1];
   const move=(end.c-start.c)/start.c;
   if((up&&move<=.0025)||(!up&&move>=-.0025))continue;
   const values=w.map(x=>up?x.l:x.h),fit=regressionLine(values);
   if(!fit||(up?fit.slope<=0:fit.slope>=0)||fit.r2<.70)continue;
   let returnCount=0,maxAwayPercent=0,maxPiercePercent=0,invalid=false;
   for(let i=0;i<w.length;i++){
    const candle=w[i],line=fit.predicted[i];
    if(!Number.isFinite(line)||line<=0){invalid=true;break;}
    const approach=up?candle.l:candle.h;
    const favorable=up?candle.h:candle.l;
    const adverse=up?candle.l:candle.h;
    if(![approach,favorable,adverse,candle.c].every(Number.isFinite)){invalid=true;break;}
    const away=Math.max(0,(up?favorable-line:line-favorable)/line*100);
    const pierce=Math.max(0,(up?line-adverse:adverse-line)/line*100);
    const returnDistance=Math.max(0,(up?approach-line:line-approach)/line*100);
    maxAwayPercent=Math.max(maxAwayPercent,away);
    maxPiercePercent=Math.max(maxPiercePercent,pierce);
    if(returnDistance<=.15)returnCount++;
    // Любое закрытие за линией или отход/прокол свыше 1% окончательно
    // исключает эту линию из кандидатов боевого тренда.
    if((up&&candle.c<line)||(!up&&candle.c>line)||away>1||pierce>1){
     invalid=true;break;
    }
   }
   if(invalid||returnCount<3)continue;
   const candidate={
    type:"Боевой тренд",dir:up?"Вверх":"Вниз",
    level:fit.predicted[len-1],lineStartValue:fit.predicted[0],
    lineEndValue:fit.predicted[len-1],candles:len,returns:returnCount,
    maxDistancePercent:maxAwayPercent,maxPiercePercent,
    trendFit:fit.r2,movePercent:Math.abs(move)*100,
    deviationPercent:maxAwayPercent,v:end.v,...formationTimes(w)
   };
   if(!best||candidate.candles>best.candles||
      (candidate.candles===best.candles&&candidate.returns>best.returns)||
      (candidate.candles===best.candles&&candidate.returns===best.returns&&candidate.maxDistancePercent<best.maxDistancePercent)){
    best=candidate;
   }
  }
  if(best)found.push(best);
 }
 return found;
}


const entrySetups=new Map();
const publishedEntrySignals=new Set();
let entryUserId=null;
let entryRestorePromise=null;
async function publishEntrySignal(setup){
 const signalType=setup.stage==="Вход подтверждён"?"confirmed":
  setup.formation==="Импульсный пробой без проторговки"?"early_impulse":null;
 if(!signalType)return;
 const client=window.cryptoChartSupabase;
 if(!client)return;
 const signalTime=new Date(setup.time).toISOString();
 const dedupeKey=[setup.symbol,setup.side,setup.formation,signalTime].join("|");
 if(publishedEntrySignals.has(dedupeKey))return;
 publishedEntrySignals.add(dedupeKey);
 try{
  const {data:{user},error:userError}=await client.auth.getUser();
  if(userError)throw userError;
  if(!user)return;
  entryUserId=user.id;
  const {error}=await client.from("entry_signal_events").upsert({
   user_id:user.id,
   symbol:setup.symbol,
   side:setup.side,
   signal_type:signalType,
   formation:setup.formation,
   entry_price:setup.entryPrice,
   score:Math.round(setup.score),
   daily_direction:setup.dailyDirection||null,
   hourly_direction:setup.hourlyDirection||null,
   reason:setup.reason||"",
   signal_time:signalTime,
   level:setup.level??null,
   level_lower:setup.levelLower??null,
   level_upper:setup.levelUpper??null,
   invalidation_level:setup.invalidationLevel??setup.validityLevel??null,
   room_min_percent:setup.roomMinPercent??null,
   protection_risk_percent:setup.protectionRiskPercent??null,
   tracking_status:"active",
   scenario_status:"active",
   entry_snapshot:JSON.parse(JSON.stringify(setup))
  },{onConflict:"user_id,symbol,side,formation,signal_time"});
  if(error)throw error;
 }catch(error){
  publishedEntrySignals.delete(dedupeKey);
  console.warn("Entry Telegram queue insert failed:",setup.symbol,error);
 }
}
async function restoreActiveEntrySetups(){
 if(entryRestorePromise)return entryRestorePromise;
 entryRestorePromise=(async()=>{
  const client=window.cryptoChartSupabase;
  if(!client)return;
  try{
   const {data:{user},error:userError}=await client.auth.getUser();
   if(userError)throw userError;
   if(!user)return;
   entryUserId=user.id;
      const {data,error}=await client.from("entry_signal_events")
    .select("symbol,side,signal_type,formation,entry_price,score,daily_direction,hourly_direction,reason,signal_time,level,level_lower,level_upper,invalidation_level,room_min_percent,protection_risk_percent,scenario_status,entry_snapshot")
    .eq("user_id",user.id)
    .eq("scenario_status","active")
        .order("signal_time",{ascending:false})
    .limit(500);
   if(error)throw error;
   let restored=0;
   for(const row of data||[]){
    if(!row.symbol||entrySetups.has(row.symbol))continue;
    const time=Date.parse(row.signal_time);
    if(!Number.isFinite(time))continue;
    const snapshot=row.entry_snapshot&&typeof row.entry_snapshot==="object"?row.entry_snapshot:{};
    const setup={
     ...snapshot,
     symbol:row.symbol,
     side:row.side,
     formation:row.formation,
     stage:snapshot.stage||(row.signal_type==="confirmed"?"Вход подтверждён":"Ранний сигнал"),
     time,
     entryPrice:Number(row.entry_price),
     score:Number(row.score)||0,
     dailyDirection:row.daily_direction||snapshot.dailyDirection||"Нет данных",
     hourlyDirection:row.hourly_direction||snapshot.hourlyDirection||"Нет данных",
     reason:row.reason||snapshot.reason||"",
     level:row.level==null?snapshot.level:Number(row.level),
     levelLower:row.level_lower==null?snapshot.levelLower:Number(row.level_lower),
     levelUpper:row.level_upper==null?snapshot.levelUpper:Number(row.level_upper),
     invalidationLevel:row.invalidation_level==null?snapshot.invalidationLevel:Number(row.invalidation_level),
     roomMinPercent:row.room_min_percent==null?snapshot.roomMinPercent:Number(row.room_min_percent),
     protectionRiskPercent:row.protection_risk_percent==null?snapshot.protectionRiskPercent:Number(row.protection_risk_percent),
     protection:snapshot.protection||null,
     protectionDistanceStatus:snapshot.protectionDistanceStatus||"Пересчитывается по актуальным зонам",
     invalidated:false,
     entryStatus:"active",
     obstaclePrices:Array.isArray(snapshot.obstaclePrices)?snapshot.obstaclePrices:[],
     levelStrength:snapshot.levelStrength||"Не определена",
     levelStrengthSource:snapshot.levelStrengthSource||"—"
    };
    if(!Number.isFinite(setup.entryPrice)||setup.entryPrice<=0)continue;
    entrySetups.set(row.symbol,setup);
    if(row.symbol==="BANKUSDT"){
     const sourceBars=history.get(row.symbol)||[];
     const hourlyBars=aggregate(sourceBars,3600000).filter(x=>x.closed);
     const latestHourly=hourlyBars.at(-1)||null;
     const reversalCheck=detectHourlyTrendReversal(setup,hourlyBars);
     console.warn("[CryptoChart][BANKUSDT RESTORE CHECK]",{
      side:setup.side,signalTime:setup.time,entryPrice:setup.entryPrice,
      level:setup.invalidationLevel,validityLevel:setup.validityLevel,
      sourceBars:sourceBars.length,hourlyBars:hourlyBars.length,
      latestClosed1h:latestHourly?{time:latestHourly.t,close:latestHourly.c}:null,
      reversalDetected:!!reversalCheck,reversal:reversalCheck
     });
    }
    const key=[row.symbol,row.side,row.formation,new Date(time).toISOString()].join("|");
    publishedEntrySignals.add(key);
    restored++;
   }
   renderEntrySetups();
   console.info("Restored active entry setups from Supabase:",restored);
  }catch(error){
   console.warn("Active entry setup restore failed:",error);
  }
 })();
 return entryRestorePromise;
}
function detectHourlyTrendReversal(setup,hourlyBars){
 // Только полные UTC-часовые свечи, собранные ровно из 12 закрытых 5m-свечей.
 const bars=(hourlyBars||[]).filter(x=>
  x.closed&&Number.isFinite(x.c)&&Number.isFinite(x.t)&&
  x.t%3600000===0&&x.count===12
 );
 // Для подтверждённого пробоя с проторговкой контрольная линия — исходная зелёная линия входа.
 // Потеря пробоя фиксируется только закрытием 1H обратно за эту линию.
 const confirmedBreakout=setup?.stage==="Вход подтверждён"&&setup?.formation==="Пробой с проторговкой";
 const level=Number(confirmedBreakout?setup.entryPrice:(setup?.invalidationLevel??setup?.validityLevel));
 // Адресная диагностика структуры свечей FETUSDT и BANKUSDT.
 if(setup?.symbol==="FETUSDT"||setup?.symbol==="BANKUSDT"){
  const latest=bars.at(-1)||null,firstIndex=bars.findIndex(bar=>bar.t+3600000>setup.time);
  const entry=Number(setup.entryPrice);
  const diag={
   symbol:setup.symbol,side:setup.side,signalTime:setup.time,
   entryPrice:Number.isFinite(entry)?entry:null,
   invalidationLevel:Number.isFinite(level)?level:null,
   validityLevel:setup.validityLevel??null,
   hourlyBarsCount:bars.length,firstIndex,
   latestClosed1h:latest?{time:latest.t,iso:new Date(latest.t).toISOString(),close:latest.c,count:latest.count,aligned:latest.t%3600000===0}:null,
   recentHourlyBars:bars.slice(-5).map(bar=>({
    time:bar.t,iso:new Date(bar.t).toISOString(),end:new Date(bar.t+3600000).toISOString(),
    open:bar.o,high:bar.h,low:bar.l,close:bar.c,count:bar.count,closed:bar.closed
   })),
   latestIsBelowInvalidation:Number.isFinite(level)&&latest?latest.c<level:null,
   expectedLongInvalidation:setup.side==="LONG"&&Number.isFinite(entry)&&Number.isFinite(level)&&latest
    ?{entryAtOrAboveLevel:entry>=level,closeBelowLevel:latest.c<level}:null
  };
  const signature=JSON.stringify(diag);
  if(setup._invalidationDiagSignature!==signature){
   setup._invalidationDiagSignature=signature;
   console.warn("[CryptoChart][ENTRY INVALIDATION DIAGNOSTIC]",diag);
  }
 }
 if(!setup||!Number.isFinite(setup.time)||!Number.isFinite(level)||level<=0||bars.length<2)return null;
 // Отмена привязана к исходной зелёной линии invalidationLevel,
 // а не к динамически пересчитываемой зоне защиты.
 // Если сигнал старше доступной истории (например, сигналу 101 час,
 // а в памяти только последние 1000 свечей 5m = около 83 часов),
 // переходную свечу после сигнала уже невозможно восстановить.
 // В таком случае используем исходную сторону входа и последнюю закрытую 1H:
 // LONG был выше уровня, SHORT — ниже. Закрытие по другую сторону означает,
 // что уровень отмены уже пройден, даже если сама свеча пересечения вне истории.
 // Без предыдущей закрытой 1H-свечи факт пересечения после сигнала
 // доказать нельзя. Не отменяем сценарий только по текущему положению цены.
 const firstIndex=bars.findIndex(bar=>bar.t+3600000>setup.time);
 if(firstIndex<=0)return null;
 for(let i=firstIndex;i<bars.length;i++){
  const previous=bars[i-1],bar=bars[i];
  if(setup.side==="LONG"&&previous.c>=level&&bar.c<level){
   return {reason:"Смена тренда: полная UTC-часовая свеча закрылась ниже уровня отмены",direction:"Вниз",bar,level,previous,sourceCount:bar.count};
  }
  if(setup.side==="SHORT"&&previous.c<=level&&bar.c>level){
   return {reason:"Смена тренда: полная UTC-часовая свеча закрылась выше уровня отмены",direction:"Вверх",bar,level,previous,sourceCount:bar.count};
  }
 }
 return null;
}
async function persistEntryProtectionUpdate(setup){
 const client=window.cryptoChartSupabase;
 if(!client||!setup||!entryUserId)return;
 const protection=setup.protection||null;
 const signature=JSON.stringify({
  price:protection?.price??null,source:protection?.source??null,
  risk:setup.protectionRiskPercent??null,room:setup.roomMinPercent??null,
  quality:protection?.quality??null,approaches:protection?.approaches??0,
  rejections:protection?.rejections??0,lastApproachHoursAgo:protection?.lastApproachHoursAgo??null,
  obstacles:(setup.obstaclePrices||[]).map(x=>[x.zoneLower,x.zoneUpper,x.source,x.touches,x.approaches,x.rejections])
 });
 if(setup._protectionPersistKey===signature)return;
 setup._protectionPersistKey=signature;
 try{
  const snapshot=JSON.parse(JSON.stringify(setup));
  const {error}=await client.from("entry_signal_events").update({
   invalidation_level:setup.invalidationLevel??setup.validityLevel??null,
   protection_risk_percent:setup.protectionRiskPercent??null,
   room_min_percent:setup.roomMinPercent??null,
   entry_snapshot:snapshot
  }).eq("user_id",entryUserId)
   .eq("symbol",setup.symbol)
   .eq("side",setup.side)
   .eq("formation",setup.formation)
   .eq("signal_time",new Date(setup.time).toISOString())
   .eq("scenario_status","active");
  if(error)throw error;
 }catch(error){
  setup._protectionPersistKey=null;
  console.warn("Entry protection update failed:",setup.symbol,error);
 }
}
async function persistEntryScenarioInvalidation(setup,candle){
 const client=window.cryptoChartSupabase;
 if(!client||!setup||!candle){
  console.error("[CryptoChart] Entry invalidation persistence was not started:",{
   symbol:setup?.symbol||null,clientReady:!!client,setupReady:!!setup,candleReady:!!candle
  });
  return false;
 }
 console.info("[CryptoChart] Entry invalidation persistence started:",{
  symbol:setup.symbol,side:setup.side,formation:setup.formation,
  signalTime:setup.time,level:setup.invalidationLevel??setup.validityLevel??null,
  close:candle.c
 });
 try{
  if(!entryUserId){
   const {data:{user},error}=await client.auth.getUser();
   if(error)throw error;
   if(!user)return;
   entryUserId=user.id;
  }
  const entry=Number(setup.entryPrice),priceNow=Number(candle.c);
  const resultPercent=entry>0?(setup.side==="LONG"?(priceNow-entry)/entry:(entry-priceNow)/entry)*100:null;
  const completionReason=setup.completionReason||"Смена тренда по часовому графику";
  const snapshot={...(setup.entrySnapshot||{}),...setup,completionReason};
  const signalTime=new Date(setup.time).toISOString();
  const {data,error}=await client.from("entry_signal_events").update({
   scenario_status:"invalidated",
   scenario_invalidated_at:new Date(candle.t+3600000).toISOString(),
   scenario_invalidation_price:priceNow,
   scenario_result_percent:resultPercent,
   reason:(setup.reason||"")+" · Завершение: "+completionReason,
   entry_snapshot:snapshot
  }).eq("user_id",entryUserId)
    .eq("symbol",setup.symbol)
    .eq("side",setup.side)
    .eq("formation",setup.formation)
    .eq("signal_time",signalTime)
    .eq("scenario_status","active")
    .select("symbol,side,formation,signal_time,scenario_status")
    .maybeSingle();
  if(error)throw error;
  if(!data){
   // Повторный параллельный вызов может обнаружить, что первая операция
   // уже перевела ту же запись в invalidated. Считаем это штатным случаем.
   const {data:existing,error:lookupError}=await client.from("entry_signal_events")
    .select("symbol,side,formation,signal_time,scenario_status,scenario_invalidated_at,scenario_invalidation_price")
    .eq("user_id",entryUserId)
    .eq("symbol",setup.symbol)
    .eq("side",setup.side)
    .eq("formation",setup.formation)
    .eq("signal_time",signalTime)
    .maybeSingle();
   if(lookupError)throw lookupError;
   if(existing?.scenario_status==="invalidated"){
    console.info("[CryptoChart] Entry scenario was already invalidated; duplicate save skipped:",{
     symbol:existing.symbol,side:existing.side,formation:existing.formation,
     signalTime:existing.signal_time,invalidatedAt:existing.scenario_invalidated_at,
     invalidationPrice:existing.scenario_invalidation_price
    });
    return true;
   }
   if(!existing){
    // Кандидат мог быть отменён до публикации в БД. Не создаём запись автоматически.
    console.warn("[CryptoChart] Entry invalidation not persisted: no matching Supabase row exists.",{
     symbol:setup.symbol,side:setup.side,formation:setup.formation,signalTime
    });
    return false;
   }
   console.warn("[CryptoChart] Entry invalidation skipped: matching row is not active.",{
    symbol:existing.symbol,side:existing.side,formation:existing.formation,
    signalTime:existing.signal_time,status:existing.scenario_status
   });
   return false;
  }
  console.info("[CryptoChart] Entry scenario invalidation saved:",{
   symbol:data.symbol,side:data.side,formation:data.formation,
   signalTime:data.signal_time,status:data.scenario_status,
   invalidationPrice:priceNow,resultPercent
  });
  return true;
 }catch(error){
  console.error("[CryptoChart] Entry scenario status save failed:",setup.symbol,error);
  return false;
 }
}
function detectLectureLevels(hourly,currentPrice){
 const bars=hourly.filter(x=>x.closed),supports=[],resistances=[];
 if(bars.length<12)return {supports,resistances};
 for(let i=2;i<bars.length-2;i++){
  const p=bars[i];
  const isHigh=p.h>bars[i-1].h&&p.h>=bars[i-2].h&&p.h>=bars[i+1].h&&p.h>bars[i+2].h;
  const isLow=p.l<bars[i-1].l&&p.l<=bars[i-2].l&&p.l<=bars[i+1].l&&p.l<bars[i+2].l;
  if(isHigh){
   const later=bars.slice(i+1),minAfter=Math.min(...later.map(x=>x.l));
   const broken=later.some(x=>x.c>p.h*1.0015);
   const reversal=(p.h-minAfter)/p.h;
   if(!broken&&reversal>=.05&&p.h>currentPrice)resistances.push({price:p.h,index:i,reversal});
  }
  if(isLow){
   const later=bars.slice(i+1),maxAfter=Math.max(...later.map(x=>x.h));
   const broken=later.some(x=>x.c<p.l*.9985);
   const reversal=(maxAfter-p.l)/p.l;
   if(!broken&&reversal>=.05&&p.l<currentPrice)supports.push({price:p.l,index:i,reversal});
  }
 }
 const build=(items,kind)=>{
  const result=[];
  items.sort((a,b)=>Math.abs(a.price-currentPrice)-Math.abs(b.price-currentPrice));
  for(const p of items){
   if(result.some(x=>Math.abs(x.price-p.price)/p.price<.0025))continue;
   // Узкая рабочая область вокруг экстремума; касания считаются по зоне, а не по одной цене.
   const halfWidth=p.price*.0012,zoneLower=p.price-halfWidth,zoneUpper=p.price+halfWidth;
   const touchIndexes=[];
   for(let i=Math.max(0,p.index-120);i<bars.length;i++){
    const c=bars[i];
    if(c.h>=zoneLower&&c.l<=zoneUpper)touchIndexes.push(i);
   }
   // Соседние свечи одного подхода объединяем. Новый подход фиксируем после выхода из зоны.
   const episodes=[];
   for(const index of touchIndexes){
    const last=episodes[episodes.length-1];
    if(last&&index-last.end<=2){last.end=index;last.bars++;}
    else episodes.push({start:index,end:index,bars:1});
   }
   let approaches=0,rejections=0;
   const approachDetails=[];
   for(const episode of episodes){
    const before=bars[episode.start-1];
    if(!before)continue;
    const approachedFromExpectedSide=kind==="Поддержка"?before.c>zoneUpper:before.c<zoneLower;
    if(!approachedFromExpectedSide)continue;
    const after=bars.slice(episode.end+1,Math.min(bars.length,episode.end+7));
    const reactionBar=after.find(x=>kind==="Поддержка"?x.c>zoneUpper:x.c<zoneLower)||null;
    const rejected=!!reactionBar;
    const favorableMove=after.length
     ?kind==="Поддержка"
      ?Math.max(...after.map(x=>x.h))-zoneUpper
      :zoneLower-Math.min(...after.map(x=>x.l))
     :0;
    const reactionPercent=Math.max(0,favorableMove)/p.price*100;
    approaches++;
    if(rejected)rejections++;
    const episodeBars=bars.slice(episode.start,episode.end+1);
    const contactOffset=kind==="Поддержка"
     ?episodeBars.reduce((best,x,i)=>x.l<episodeBars[best].l?i:best,0)
     :episodeBars.reduce((best,x,i)=>x.h>episodeBars[best].h?i:best,0);
    const contactBar=episodeBars[contactOffset];
    approachDetails.push({
     startTime:Math.floor(bars[episode.start].t/1000),
     contactTime:Math.floor(contactBar.t/1000),
     endTime:Math.floor((bars[episode.end].t+3600000)/1000),
     reaction:rejected,
     reactionTime:reactionBar?Math.floor(reactionBar.t/1000):null,
     reactionPercent,
     approachDistancePercent:Math.abs(before.c-p.price)/p.price*100,
     contactBars:episode.bars
    });
   }
   const recentStart=Math.max(0,bars.length-24);
   const recentTouches=touchIndexes.filter(i=>i>=recentStart);
   const recentEpisodes=episodes.filter(x=>x.end>=recentStart);
   const closesHeld=bars.slice(recentStart).filter(x=>kind==="Поддержка"?x.c>zoneUpper:x.c<zoneLower).length;
   const holdRatio=closesHeld/Math.max(1,bars.length-recentStart);
   // Проторговка — несколько отдельных касаний зоны с удержанием цены на рабочей стороне.
   const consolidation=recentTouches.length>=3&&recentEpisodes.length>=2&&holdRatio>=.65;
   const consolidationStartTime=consolidation?Math.floor(bars[recentEpisodes[0].start].t/1000):null;
   const consolidationEndTime=consolidation?Math.floor((bars[recentEpisodes[recentEpisodes.length-1].end].t+3600000)/1000):null;
   const roundStep=p.price>=1000?100:p.price>=100?10:p.price>=10?1:p.price>=1?.1:.01;
   const roundDistance=Math.abs(p.price/roundStep-Math.round(p.price/roundStep))*roundStep/p.price;
   const roundLevel=roundDistance<=.0015;
   result.push({
    ...p,kind,zoneLower,zoneUpper,halfWidthPercent:.12,
    touches:touchIndexes.length,approaches,rejections,approachDetails,
    consolidation,consolidationTouches:recentTouches.length,
    consolidationStartTime,consolidationEndTime,
    holdRatio,roundLevel,roundDistancePercent:roundDistance*100
   });
   if(result.length>=3)break;
  }
  return result;
 };
 return {supports:build(supports,"Поддержка"),resistances:build(resistances,"Сопротивление")};
}
function detectMultipleApproach1H(source){
 const bars=(source||[]).filter(x=>x.closed&&[x.o,x.h,x.l,x.c].every(Number.isFinite));
 if(bars.length<40)return [];
 const w=bars.slice(-Math.min(240,bars.length));
 const candidates=[];
 // Сначала ищем видимые горизонтальные группы swing-экстремумов.
 // Уровень задаётся медианой экстремумов, а не средним всех свечей.
 for(const side of ["Сопротивление","Поддержка"]){
  const field=side==="Сопротивление"?"h":"l";
  const pivotsFound=[];
  for(let i=2;i<w.length-2;i++){
   const b=w[i],v=b[field];
   const pivot=side==="Сопротивление"
    ?v>w[i-1].h&&v>=w[i-2].h&&v>=w[i+1].h&&v>w[i+2].h
    :v<w[i-1].l&&v<=w[i-2].l&&v<=w[i+1].l&&v<w[i+2].l;
   if(pivot)pivotsFound.push({index:i,price:v});
  }
  // Объединяем близкие по цене swing-точки в одну визуальную область.
  const groups=[];
  for(const pivot of pivotsFound){
   let group=groups.find(g=>Math.abs(g.level-pivot.price)/g.level<=.016);
   if(!group){group={items:[pivot],level:pivot.price};groups.push(group);}
   else{
    group.items.push(pivot);
    const sorted=group.items.map(x=>x.price).sort((a,b)=>a-b);
    group.level=sorted[Math.floor(sorted.length/2)];
   }
  }
  for(const group of groups){
   // Новый подход отделяется от предыдущего не процентом и не фиксированным
   // числом свечей, а самостоятельной структурой движения от уровня и возврата.
   // Для сопротивления ищем локальный минимум вдали от уровня; для поддержки —
   // локальный максимум. Две контактные swing-точки без такой структуры
   // остаются одним подходом, даже если между ними прошло много свечей.
   const ordered=group.items.sort((a,b)=>a.index-b.index);
   const awayPivots=[];
   for(let i=2;i<w.length-2;i++){
    const b=w[i];
    const awayPivot=side==="Сопротивление"
     ?b.l<w[i-1].l&&b.l<=w[i-2].l&&b.l<=w[i+1].l&&b.l<w[i+2].l&&b.c<group.level
     :b.h>w[i-1].h&&b.h>=w[i-2].h&&b.h>=w[i+1].h&&b.h>w[i+2].h&&b.c>group.level;
    if(awayPivot)awayPivots.push({index:i,price:side==="Сопротивление"?b.l:b.h});
   }
   const touches=[];
   for(const p of ordered){
    const last=touches[touches.length-1];
    const hasIndependentMove=!!last&&awayPivots.some(q=>q.index>last.end&&q.index<p.index);
    if(last&&!hasIndependentMove){
     last.end=p.index;last.items.push(p);
     const vals=last.items.map(x=>x.price).sort((a,b)=>a-b);
     last.price=vals[Math.floor(vals.length/2)];
    }else touches.push({start:p.index,end:p.index,price:p.price,items:[p]});
   }
   if(touches.length<3)continue;
   // Для каждого касания проверяем, что цена пришла к области с ожидаемой стороны.
   const valid=[];
   for(const touch of touches){
    const before=w.slice(Math.max(0,touch.start-8),touch.start);
    if(!before.length)continue;
    const approached=side==="Сопротивление"
     ?before.some(x=>x.c<group.level)&&w[touch.start].h>=group.level*.985
     :before.some(x=>x.c>group.level)&&w[touch.start].l<=group.level*1.015;
    if(!approached)continue;
    const after=w.slice(touch.end+1,Math.min(w.length,touch.end+9));
    const reaction=after.some(x=>side==="Сопротивление"?x.c<group.level:x.c>group.level);
    const contactBars=w.slice(touch.start,touch.end+1);
    const extreme=side==="Сопротивление"?Math.max(...contactBars.map(x=>x.h)):Math.min(...contactBars.map(x=>x.l));
    const penetration=Math.max(0,side==="Сопротивление"?(extreme-group.level)/group.level*100:(group.level-extreme)/group.level*100);
    const follow=w.slice(touch.end+1,Math.min(w.length,touch.end+13));
    const closedBeyond=contactBars.some(x=>side==="Сопротивление"?x.c>group.level:x.c<group.level);
    const returned=closedBeyond&&follow.some(x=>side==="Сопротивление"?x.c<group.level:x.c>group.level);
    valid.push({
     startTime:Math.floor(w[touch.start].t/1000),
     endTime:Math.floor((w[touch.end].t+3600000)/1000),
     contactBars:touch.items.length,reaction,
     maxPenetrationPercent:penetration,falseBreakout:returned
    });
   }
   if(valid.length<3)continue;
   // Проторговка усиливает один подход, но не увеличивает их число.
   const consolidation=touches.some(x=>x.items.length>=3);
   const latest=w[w.length-1];
   candidates.push({
    type:"Многократный подход",
    dir:"Нейтрально",
    level:group.level,levelKind:side,
    levelLower:group.level*(1-.016),levelUpper:group.level*(1+.016),
    approaches:valid.length,levelEpisodes:valid,
    rejections:valid.filter(x=>x.reaction).length,
    falseBreakouts:valid.filter(x=>x.falseBreakout).length,
    consolidation,
    consolidationTouches:consolidation?Math.max(...touches.map(x=>x.items.length)):0,
    roundLevel:false,roundDistancePercent:null,
    time:latest.t+3600000,startTime:valid[0].startTime,
    endTime:Math.floor((latest.t+3600000)/1000),
    markerTime:Math.floor((latest.t+3600000)/1000),v:latest.v
   });
  }
 }
 // Выбираем наиболее убедительные горизонтальные структуры, а не ближайшее круглое число.
 candidates.sort((a,b)=>
  (b.approaches-a.approaches)||
  (b.rejections-a.rejections)||
  (b.falseBreakouts-a.falseBreakouts)||
  (Number(b.consolidation)-Number(a.consolidation))||
  (Math.abs(a.level-w.at(-1).c)-Math.abs(b.level-w.at(-1).c))
 );
 const selected=[];
 for(const item of candidates){
  if(selected.some(x=>x.levelKind===item.levelKind&&Math.abs(x.level-item.level)/item.level<=.008))continue;
  selected.push(item);
  if(selected.length>=4)break;
 }
 return selected;
}
function classifyDailyStructure(bars,highs,lows){
 const direction=(source)=>{
  const hs=pivots(source,"h",true,Math.max(2,source.length-180)),ls=pivots(source,"l",false,Math.max(2,source.length-180));
  if(hs.length<2||ls.length<2)return "Не определён";
  const h1=hs[hs.length-2].v,h2=hs[hs.length-1].v,l1=ls[ls.length-2].v,l2=ls[ls.length-1].v;
  return h2>h1&&l2>l1?"Восходящий":h2<h1&&l2<l1?"Нисходящий":"Боковой / переходный";
 };
 const primaryBars=bars.slice(0,Math.max(0,bars.length-45)),localBars=bars.slice(-60);
 const primaryDirection=direction(primaryBars),localDirection=direction(localBars);
 if(primaryDirection==="Восходящий"||primaryDirection==="Нисходящий"){
  if(localDirection===primaryDirection)return {state:primaryDirection==="Восходящий"?"uptrend":"downtrend",label:"Основная дневная структура: "+primaryDirection.toLowerCase(),direction:primaryDirection,primaryDirection,localDirection,detail:"Основное и локальное направления D совпадают ("+primaryDirection.toLowerCase()+")."};
  if(localDirection==="Восходящий"||localDirection==="Нисходящий")return {state:"countertrend_move",label:localDirection==="Восходящий"?"Восстановление внутри основной нисходящей структуры":"Коррекция внутри основной восходящей структуры",direction:primaryDirection,primaryDirection,localDirection,detail:"Основная структура D: "+primaryDirection.toLowerCase()+". Локальная структура D: "+localDirection.toLowerCase()+". Смена основного направления не подтверждена."};
  return {state:"primary_trend_pause",label:"Пауза внутри основной "+(primaryDirection==="Восходящий"?"восходящей":"нисходящей")+" структуры",direction:primaryDirection,primaryDirection,localDirection,detail:"Основное направление D: "+primaryDirection.toLowerCase()+". Локальные swing-точки пока не подтверждают продолжение или разворот."};
 }
 if(localDirection==="Восходящий"||localDirection==="Нисходящий")return {state:"local_only",label:"Локальное движение "+localDirection.toLowerCase()+"; основная структура не определена",direction:"Боковой / переходный",primaryDirection,localDirection,detail:"Локальная структура D: "+localDirection.toLowerCase()+". Для определения основного направления недостаточно swing-подтверждений."};
 return {state:"range",label:"Дневная структура не определена",direction:"Боковой / переходный",primaryDirection,localDirection,detail:"Недостаточно подтверждённых swing-точек для определения основной и локальной структуры."};
}
function detectDailyMarketState(source){
 const bars=(source||[]).filter(x=>x.closed).slice(-240);
 if(bars.length<60)return {label:"Недостаточно данных D",detail:"Для оценки дневной структуры нужно не менее 60 закрытых дневных свечей.",rangeLow:null,rangeHigh:null,state:"unknown",upperState:"Недостаточно данных",lowerState:"Недостаточно данных"};
 const structural=bars.slice(-180),n=structural.length,last=structural[n-1];
 const primaryLocal=classifyDailyStructure(structural,[],[]);
 const quantile=(values,q)=>{
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(!sorted.length)return null;
  return sorted[Math.max(0,Math.min(sorted.length-1,Math.round((sorted.length-1)*q)))];
 };
 const rangeOf=a=>({low:Math.min(...a.map(x=>x.l)),high:Math.max(...a.map(x=>x.h))});
 const boundaryEpisodes=(base,level,side)=>{
  const near=side==="upper"?x=>x.h>=level*.975&&x.h<=level*1.04:x=>x.l<=level*1.025&&x.l>=level*.96;
  const episodes=[];
  for(let i=0;i<base.length;i++){
   if(!near(base[i]))continue;
   const prev=episodes[episodes.length-1];
   if(prev&&i-prev.end<=2){prev.end=i;prev.bars++;}
   else episodes.push({start:i,end:i,bars:1});
  }
  let reactions=0;
  for(const e of episodes){
   const later=base.slice(e.end+1,Math.min(base.length,e.end+7));
   if(!later.length)continue;
   const reaction=side==="upper"
    ?Math.min(...later.map(x=>x.c))<=level*.975&&later.some(x=>x.c<level*.99)
    :Math.max(...later.map(x=>x.c))>=level*1.025&&later.some(x=>x.c>level*1.01);
   if(reaction)e.reaction=true,reactions++;
  }
  return {episodes,reactions};
 };
 const boundaryStatus=(base,level,side)=>{
  if(!level)return "Не определена";
  const latest=base[base.length-1],recent=base.slice(-6);
  if(side==="upper"&&latest.c>level*1.015)return "Пробой верхней границы";
  if(side==="lower"&&latest.c<level*.985)return "Пробой нижней границы";
  const approach=recent.some(x=>side==="upper"?x.h>=level*.975:x.l<=level*1.025);
  if(!approach)return "Ожидание подхода";
  const touchedIndex=recent.map((x,i)=>({x,i})).filter(z=>side==="upper"?z.x.h>=level*.975:z.x.l<=level*1.025).at(-1)?.i;
  if(touchedIndex==null)return "Ожидание подхода";
  const after=recent.slice(touchedIndex+1);
  if(after.length>=2){
   const retreated=side==="upper"
    ?after.every(x=>x.c<level*.99)&&Math.min(...after.map(x=>x.c))<=level*.975
    :after.every(x=>x.c>level*1.01)&&Math.max(...after.map(x=>x.c))>=level*1.025;
   if(retreated)return "Подтверждённый отбой от "+(side==="upper"?"верхней":"нижней")+" границы";
  }
  const touched=recent[recent.length-1];
  const rejected=side==="upper"?touched.h>=level*.975&&touched.c<level*.99:touched.l<=level*1.025&&touched.c>level*1.01;
  if(rejected)return "Возможный отбой от "+(side==="upper"?"верхней":"нижней")+" границы";
  return "Подход к "+(side==="upper"?"верхней":"нижней")+" границе";
 };
 // Ищем постимпульсную область. До 120 свечей рассматриваются как кандидатная база.
 let bestBase=null,formingBase=null;
 for(let start=Math.max(20,n-120);start<=n-20;start++){
  const base=structural.slice(start),length=base.length;
  if(length<20||length>120)continue;
  const pre=structural.slice(Math.max(0,start-40),start);
  if(pre.length<10)continue;
  const preHigh=Math.max(...pre.map(x=>x.h)),baseStart=base[0].o;
  const drop=(preHigh-baseStart)/preHigh;
  if(drop<.15)continue;
  // Границы строятся по кластерам тел свечей; фитили учитываются как вторичные реакции.
  const buildBoundary=(side)=>{
   const candidates=[];
   for(let index=2;index<base.length-2;index++){
    const bar=base[index],value=side==="upper"?bar.h:bar.l;
    const isPivot=side==="upper"?value>=base[index-1].h&&value>=base[index-2].h&&value>=base[index+1].h&&value>=base[index+2].h:value<=base[index-1].l&&value<=base[index-2].l&&value<=base[index+1].l&&value<=base[index+2].l;
    if(!isPivot)continue;
    const body=side==="upper"?Math.max(bar.o,bar.c):Math.min(bar.o,bar.c);
    candidates.push({price:body,index,kind:"body"},{price:value,index,kind:"wick"});
   }
   if(!candidates.length){
    const extremes=base.map((bar,index)=>({bar,index,value:side==="upper"?bar.h:bar.l})).sort((a,b)=>side==="upper"?b.value-a.value:a.value-b.value).slice(0,12);
    extremes.forEach(({bar,index,value})=>candidates.push({price:side==="upper"?Math.max(bar.o,bar.c):Math.min(bar.o,bar.c),index,kind:"body"},{price:value,index,kind:"wick"}));
   }
   candidates.sort((a,b)=>a.price-b.price);
   const compactCandidates=candidates.filter((x,i)=>i===0||Math.abs(x.price-candidates[i-1].price)/x.price>.002);
   const seeds=compactCandidates.length>40?compactCandidates.filter((x,i)=>i%Math.ceil(compactCandidates.length/40)===0):compactCandidates;
   let best=null;
   for(const seed of seeds){
    const level=seed.price,observations=[];
    for(let i=0;i<base.length;i++){
     const bar=base[i],body=side==="upper"?Math.max(bar.o,bar.c):Math.min(bar.o,bar.c),wick=side==="upper"?bar.h:bar.l;
     const bodyNear=Math.abs(body-level)/level<=.004,wickNear=Math.abs(wick-level)/level<=.004;
     if(bodyNear||wickNear)observations.push({index:i,weight:bodyNear?2:.8,bodyNear,wickNear,bodyPrice:body,wickPrice:wick});
    }
    const indexes=[...new Set(observations.map(x=>x.index))],episodes=[];
    for(const index of indexes){const prev=episodes[episodes.length-1];if(prev&&index-prev.end<=2){prev.end=index;prev.bars++;}else episodes.push({start:index,end:index,bars:1});}
    let reactions=0,impulseTouches=0;
    for(const episode of episodes){
     const later=base.slice(episode.end+1,Math.min(base.length,episode.end+7));
     if(later.length){
      const reacted=side==="upper"?later.some(x=>x.c<level*.99)&&Math.min(...later.map(x=>x.c))<=level*.975:later.some(x=>x.c>level*1.01)&&Math.max(...later.map(x=>x.c))>=level*1.025;
      if(reacted)episode.reaction=true,reactions++;
     }
     const touch=base[episode.start],prev=base.slice(Math.max(0,episode.start-20),episode.start);
     if(touch&&prev.length>=10){
      const avgRange=prev.reduce((s,x)=>s+x.h-x.l,0)/prev.length,avgVolume=prev.reduce((s,x)=>s+(x.v||0),0)/prev.length;
      const range=touch.h-touch.l,relevantTail=side==="upper"?touch.h-Math.max(touch.o,touch.c):Math.min(touch.o,touch.c)-touch.l;
      if(avgRange>0&&avgVolume>0&&range>=avgRange*3&&(touch.v||0)>=avgVolume*1.2&&relevantTail>=range*.35)impulseTouches++;
     }
    }
    if(episodes.length<2)continue;
    const weightTotal=observations.reduce((s,x)=>s+x.weight,0);
    const weightedLevel=observations.reduce((s,x)=>s+(x.bodyNear?x.bodyPrice:x.wickPrice)*x.weight,0)/Math.max(weightTotal,1e-9);
    const score=episodes.length*2.5+reactions*4+impulseTouches*2+weightTotal*.25;
    if(!best||score>best.score)best={level:weightedLevel,episodes,reactions,score,impulseTouches,bodyTouches:observations.filter(x=>x.bodyNear).length};
   }
   return best;
  };
  const upperZone=buildBoundary("upper"),lowerZone=buildBoundary("lower");
  if(!upperZone||!lowerZone)continue;
  const robustLow=lowerZone.level,robustHigh=upperZone.level;
  if(!(robustLow>0&&robustHigh>robustLow))continue;
  const width=(robustHigh-robustLow)/robustLow;
  if(width>.75||width>drop*3.2)continue;
  const closesInside=base.filter(x=>x.c>=robustLow*.97&&x.c<=robustHigh*1.03).length/length;
  if(closesInside<.80)continue;
  const upper={episodes:upperZone.episodes,reactions:upperZone.reactions},lower={episodes:lowerZone.episodes,reactions:lowerZone.reactions};
  const candidate={start,base,preHigh,drop,low:robustLow,high:robustHigh,width,upper,lower,closesInside,upperZone,lowerZone};
  const score=Math.min(length,120)*.2+Math.min(drop,.60)*35+(upper.reactions+lower.reactions)*5-width*10+(upperZone.impulseTouches+lowerZone.impulseTouches)*1.5;
  candidate.score=score;
  if(length>=30&&upper.episodes.length>=3&&lower.episodes.length>=3&&upper.reactions>=3&&lower.reactions>=3){
   if(!bestBase||score>bestBase.score)bestBase=candidate;
  }else if(!formingBase||score>formingBase.score)formingBase=candidate;
 }
 const chosen=bestBase||formingBase;
 if(chosen){
  const {base,preHigh,drop,low,high,upper,lower}=chosen;
  const upperState=boundaryStatus(base,high,"upper"),lowerState=boundaryStatus(base,low,"lower");
  const confirmed=chosen===bestBase;
  const label=confirmed?"Дневная проторговка после снижения":"Формируется дневная база";
  const detail="После снижения примерно на "+(drop*100).toFixed(1)+"% от области "+price(preHigh)+" сформирована область "+price(low)+" — "+price(high)+". Границы выбраны по кластерам тел свечей с учётом хвостов импульсов. База: "+base.length+" дневных свечей. Верх: "+upper.episodes.length+" подхода / "+upper.reactions+" реакции; низ: "+lower.episodes.length+" подхода / "+lower.reactions+" реакции. Для готовой проторговки требуется минимум 30 свечей и по 3 подтверждённых реакции с каждой стороны.";
  return {...primaryLocal,label,detail:detail+" Основная структура D: "+(primaryLocal.primaryDirection||"не определена")+". Локальная структура D: "+(primaryLocal.localDirection||"не определена")+".",rangeLow:low,rangeHigh:high,state:confirmed?"consolidation":"forming_base",baseStartTime:base[0].t,dropPercent:drop*100,upperTouches:upper.episodes.length,upperReactions:upper.reactions,upperBodyTouches:chosen.upperZone.bodyTouches,upperImpulseTouches:chosen.upperZone.impulseTouches,lowerTouches:lower.episodes.length,lowerReactions:lower.reactions,lowerBodyTouches:chosen.lowerZone.bodyTouches,lowerImpulseTouches:chosen.lowerZone.impulseTouches,upperState,lowerState,localRangeLow:quantile(base.map(x=>x.l),.20),localRangeHigh:quantile(base.map(x=>x.h),.80),state:confirmed?"consolidation":"forming_base"};
 }
 const recent=structural.slice(-90);
 const rangeQuantile=(values,q)=>{const a=values.filter(Number.isFinite).sort((x,y)=>x-y);return a.length?a[Math.round((a.length-1)*q)]:null;};
 const rangeLow=rangeQuantile(recent.map(x=>x.l),.10),rangeHigh=rangeQuantile(recent.map(x=>x.h),.90);
 if(recent.length>=60&&rangeLow>0&&rangeHigh>rangeLow&&(rangeHigh-rangeLow)/rangeLow<=1.50){
  const inside=recent.filter(x=>x.c>=rangeLow*.97&&x.c<=rangeHigh*1.03).length/recent.length;
  const countEpisodes=(side,level)=>{
   const episodes=[];
   recent.forEach((bar,i)=>{
    const hit=side==="upper"?bar.h>=level*.96&&bar.h<=level*1.06:bar.l<=level*1.04&&bar.l>=level*.94;
    if(!hit)return;
    const prev=episodes[episodes.length-1];
    if(prev&&i-prev.end<=4)prev.end=i;else episodes.push({start:i,end:i});
   });
   let reactions=0;
   for(const e of episodes){const later=recent.slice(e.end+1,e.end+10);if(later.some(x=>side==="upper"?x.c<=level*.95:x.c>=level*1.05))reactions++;}
   return {touches:episodes.length,reactions};
  };
  const upper=countEpisodes("upper",rangeHigh),lower=countEpisodes("lower",rangeLow);
  if(inside>=.70&&upper.touches>=2&&lower.touches>=2&&(upper.reactions+lower.reactions)>=2){
   const prior=structural.slice(Math.max(0,structural.length-120),Math.max(0,structural.length-90));
   const priorHigh=prior.length?Math.max(...prior.map(x=>x.h)):null,afterDrop=priorHigh&&((priorHigh-rangeHigh)/priorHigh)>=.15;
   return {state:afterDrop?"daily_range_after_decline":"daily_range",label:afterDrop?"Дневной боковик после снижения":"Дневной боковик",direction:"Боковой / переходный",primaryDirection:"Боковой / переходный",localDirection:primaryLocal.localDirection,detail:"Цена удерживается внутри диапазона "+price(rangeLow)+" — "+price(rangeHigh)+". Повторные подходы: верх "+upper.touches+" (реакций "+upper.reactions+"), низ "+lower.touches+" (реакций "+lower.reactions+"). Локальное движение: "+(primaryLocal.localDirection||"не определено").toLowerCase()+". Выход из диапазона пока не подтверждён.",rangeLow,rangeHigh,upperState:"Боковая граница",lowerState:"Боковая граница",upperApproaches:upper.touches,upperReactions:upper.reactions,lowerApproaches:lower.touches,lowerReactions:lower.reactions};
  }
 }
 const highs=pivots(structural,"h",true,Math.max(2,n-90)),lows=pivots(structural,"l",false,Math.max(2,n-90));
 const structure=classifyDailyStructure(structural,highs,lows);
 return {...structure,rangeLow:null,rangeHigh:null,upperState:"—",lowerState:"—"};
}
function detectLocalHourlyRange(source){
 const bars=(source||[]).filter(x=>x.closed).slice(-48);
 if(bars.length<12)return {low:null,high:null,label:"Недостаточно данных 1H"};
 const low=Math.min(...bars.map(x=>x.l)),high=Math.max(...bars.map(x=>x.h));
 const width=(high-low)/Math.max(low,1e-12);
 if(width>.25)return {low:null,high:null,label:"Чёткого локального диапазона нет"};
 return {low,high,label:"Локальный диапазон 1H"};
}
function detectDailyDirection(source){
 const bars=(source||[]).filter(x=>x.closed);
 if(bars.length<5)return "Недостаточно истории D";
 const hi=pivots(bars,"h",true,Math.max(2,bars.length-80));
 const lo=pivots(bars,"l",false,Math.max(2,bars.length-80));
 if(hi.length<2||lo.length<2)return "Не определён";
 return classifyDailyStructure(bars,hi,lo).direction;
}
function detectHourlyImpulseContext(hourly){
 const bars=hourly.filter(x=>x.closed),out=[];
 for(let i=Math.max(20,bars.length-48);i<bars.length-1;i++){
  const c=bars[i],prev=bars.slice(i-20,i);
  const avgRange=prev.reduce((s,x)=>s+x.h-x.l,0)/prev.length;
  const avgVol=prev.reduce((s,x)=>s+x.v,0)/prev.length;
  if(!avgRange||!avgVol||(c.h-c.l)/avgRange<3||c.v<=avgVol)continue;
  const later=bars.slice(i+1);
  const returned=later.some(x=>x.c<=c.h&&x.c>=c.l);
  if(!returned)continue;
  out.push({price:c.c>=c.o?c.h:c.l,direction:c.c>=c.o?"Вверх":"Вниз",rangeRatio:(c.h-c.l)/avgRange,volumeRatio:c.v/avgVol,time:c.t});
 }
 return out.slice(-3);
}
function detect15mTrendline(quarter){
 const bars=quarter.filter(x=>x.closed),out=[];
 if(bars.length<12)return out;
 const highs=pivots(bars,"h",true,Math.max(2,bars.length-80));
 const lows=pivots(bars,"l",false,Math.max(2,bars.length-80));
 const make=(points,type)=>{
  if(points.length<2)return null;
  const a=points[points.length-2],b=points[points.length-1];
  if(b.i<=a.i)return null;
  const slope=(b.v-a.v)/(b.i-a.i);
  if(type==="Восходящая"&&slope<=0)return null;
  if(type==="Нисходящая"&&slope>=0)return null;
  const projected=b.v+slope*(bars.length-1-b.i);
  const priceNow=bars[bars.length-1].c;
  return {type,price:projected,near:Math.abs(priceNow-projected)/projected<=.006,touches:points.length};
 };
 const up=make(lows,"Восходящая"),down=make(highs,"Нисходящая");
 if(up)out.push(up);if(down)out.push(down);
 return out;
}

function levelStrengthText(strength,source){
 if(!strength||strength==="Не определён"||strength==="Не подтверждён"||strength==="Не определена")return "";
 return strength==="Глобальный"?"Уровень подтверждается старшим контекстом ("+source+")":"Локальный уровень ("+source+")";
}
function assessLesson18Structure(source,livePriceNow){
 const bars=(source||[]).filter(x=>x.closed);
 if(bars.length<24)return {impulse:false,impulsePassed:false,consolidation:false,label:"Недостаточно закрытых 5m свечей",detail:"Для оценки импульса и проторговки пока недостаточно истории."};
 const current=Number.isFinite(Number(livePriceNow))&&Number(livePriceNow)>0?Number(livePriceNow):bars.at(-1).c;
 const aggregateLevels=()=>{
  const h=detectLectureLevels(aggregate(bars,3600000).filter(x=>x.closed),current);
  const q=detectLectureLevels(aggregate(bars,900000).filter(x=>x.closed),current);
  return [...h.supports,...h.resistances,...q.supports,...q.resistances];
 };
 const levels=aggregateLevels();
 const rangeOf=a=>Math.max(...a.map(x=>x.h))-Math.min(...a.map(x=>x.l));
 // Для поиска пробоя используем уровни, рассчитанные ДО импульса.
 // Уже пробитые уровни намеренно исключаются из текущего списка detectLectureLevels,
 // поэтому проверка только по актуальным уровням теряет сам факт исторического пробоя.
 let impulseEvent=null;
 const scanFrom=Math.max(9,bars.length-18);
 for(let end=bars.length-1;end>=scanFrom+2;end--){
  const w=bars.slice(end-2,end+1),prior=bars.slice(end-8,end-2);
  const up=w[0].c<w[1].c&&w[1].c<w[2].c;
  const down=w[0].c>w[1].c&&w[1].c>w[2].c;
  if(!up&&!down)continue;
  const direction=up?"Вверх":"Вниз";
  const priorRange=prior.length===6?rangeOf(prior):0,recentRange=rangeOf(w);
  if(!priorRange||recentRange<=priorRange)continue;
  const preImpulse=bars.slice(0,end-2);
  if(preImpulse.length<24)continue;
  const hourlyBefore=detectLectureLevels(aggregate(preImpulse,3600000).filter(x=>x.closed),w[0].c);
  const quarterBefore=detectLectureLevels(aggregate(preImpulse,900000).filter(x=>x.closed),w[0].c);
  const priorLevels=[...hourlyBefore.supports,...hourlyBefore.resistances,...quarterBefore.supports,...quarterBefore.resistances];
  const crossed=priorLevels.filter(level=>direction==="Вниз"
   ?level.kind==="Поддержка"&&w[0].c>=level.zoneLower&&w[2].c<level.zoneLower
   :level.kind==="Сопротивление"&&w[0].c<=level.zoneUpper&&w[2].c>level.zoneUpper);
  if(!crossed.length)continue;
  impulseEvent={direction,bars:w,range:recentRange,crossed,endIndex:end};
  break;
 }
 const impulse=!!impulseEvent&&impulseEvent.endIndex===bars.length-1;
 const direction=impulseEvent?.direction||null;
 const extension=impulseEvent?(direction==="Вниз"?impulseEvent.bars[2].c-current:current-impulseEvent.bars[2].c):0;
 const impulsePassed=!!impulseEvent&&extension>=impulseEvent.range;
 // Урок 20: после импульса отдельно проверяем полочку и её контрольную границу.
 let shelf=null;
 if(impulseEvent){
  const after=bars.slice(impulseEvent.endIndex+1);
  if(after.length>=3&&after.length<=10){
   const shelfLow=Math.min(...after.map(x=>x.l)),shelfHigh=Math.max(...after.map(x=>x.h));
   const recentShelf=after.slice(-Math.min(4,after.length));
   const shelfOverlaps=recentShelf.slice(1).filter((bar,i)=>bar.l<=recentShelf[i].h&&bar.h>=recentShelf[i].l).length;
   const compact=rangeOf(after)<impulseEvent.range;
   const held=direction==="Вверх"?shelfLow>impulseEvent.bars[0].l:shelfHigh<impulseEvent.bars[0].h;
   const priorShelf=after.slice(0,-1);
   const priorLow=Math.min(...priorShelf.map(x=>x.l)),priorHigh=Math.max(...priorShelf.map(x=>x.h));
   const broken=direction==="Вверх"?after.at(-1).c<priorLow:after.at(-1).c>priorHigh;
   const breakout=direction==="Вверх"?after.at(-1).c>priorHigh:after.at(-1).c<priorLow;
   shelf={direction,low:shelfLow,high:shelfHigh,held,broken,breakout,compact,overlaps:shelfOverlaps,bars:after.length};
  }
 }
 const previous=bars.slice(-8,-4),consolidationBars=bars.slice(-4);
 const previousWidth=previous.length===4?rangeOf(previous):0;
 const currentWidth=consolidationBars.length===4?rangeOf(consolidationBars):Infinity;
 const overlaps=consolidationBars.slice(1).filter((bar,i)=>bar.l<=consolidationBars[i].h&&bar.h>=consolidationBars[i].l).length;
 const nearest=[...levels].sort((a,b)=>Math.abs(a.price-current)/current-Math.abs(b.price-current)/current)[0];
 const nearLevel=!!nearest&&consolidationBars.some(x=>x.h>=nearest.zoneLower&&x.l<=nearest.zoneUpper);
 const consolidation=!impulseEvent&&previousWidth>0&&currentWidth<previousWidth&&overlaps>=2&&nearLevel;
 const moveText=impulseEvent?"Три последовательные свечи 5m закрылись "+(direction==="Вниз"?"ниже":"выше")+" предыдущих. ":"";
 const levelText=impulseEvent?"Пробита зона "+impulseEvent.crossed.map(x=>x.kind.toLowerCase()+" "+price(x.price)).join(", ")+". ":"";
 let label="Импульс не подтверждён; проторговка не определена";
 let detail="В недавней истории не найдено сочетание последовательного движения, пробоя сильной зоны и расширения диапазона.";
 if(shelf?.broken){
  label="Полочка после импульса сломана";
  detail=moveText+levelText+"Закрытие вышло за противоположную границу полочки. Сценарий продолжения прежнего импульса требует пересмотра; отдельно проверь контрольную точку BTC и ближайший сильный уровень.";
 }else if(shelf?.breakout){
  label="Выход из полочки в направлении импульса";
  detail=moveText+levelText+"Цена вышла за границу полочки в направлении импульса. Сам выход ещё не гарантирует продолжение: важно увидеть удержание пробитой границы.";
 }else if(shelf?.held&&shelf.compact&&shelf.overlaps>=1){
  label="Полочка после импульса удерживается";
  detail=moveText+levelText+"Диапазон после импульса сжался, свечи перекрываются, исходная структура пока удерживается. Это поддерживает сценарий продолжения, но не является самостоятельным сигналом входа.";
 }else if(impulsePassed){
  label="Импульс уже прошёл · не догонять движение";
  detail=moveText+levelText+"После импульсного участка цена прошла дальше в его направлении расстояние, сопоставимое с диапазоном трёх импульсных свечей 5m. Исходный сценарий и актуальность новой точки входа оцениваются отдельно. Ждать остановку, проторговку или ретест.";
 }else if(impulse){
  label="Импульс формируется / продолжается "+direction.toLowerCase()+" · добор не рассматривать";
  detail=moveText+levelText+"Импульсный участок находится в последних закрытых свечах. Следить за остановкой и новой структурой; не догонять движение.";
 }else if(impulseEvent){
  label="Импульс был ранее · движение замедлилось";
  detail=moveText+levelText+"Импульс найден в недавней истории, но текущая цена ещё не прошла дополнительное расстояние, равное его диапазону. Проверить, сформировалась ли остановка или новая проторговка.";
 }else if(consolidation){
  label="Формируется проторговка возле "+nearest.kind.toLowerCase();
  detail="Последние четыре свечи 5m сжали диапазон и перекрываются возле зоны "+price(nearest.zoneLower)+"–"+price(nearest.zoneUpper)+". Направление выхода ещё не подтверждено.";
 }else if(nearLevel){
  label="Цена возле "+nearest.kind.toLowerCase()+" · проторговка не подтверждена";
  detail="Цена находится рядом с зоной "+price(nearest.zoneLower)+"–"+price(nearest.zoneUpper)+", но сжатие диапазона и перекрытие свечей недостаточны.";
 }
 return {impulse,impulsePassed,consolidation,shelf,direction,label,detail,level:nearest?{kind:nearest.kind,price:nearest.price,lower:nearest.zoneLower,upper:nearest.zoneUpper}:null,rangeExpanding:!!impulseEvent,extensionPercent:current>0?Math.abs(extension)/current*100:0,impulseTime:impulseEvent?impulseEvent.bars[2].t:null};
}
function assessLesson18Pair(assetBars,btcBars,assetLivePrice,btcLivePrice){
 const asset=assessLesson18Structure(assetBars,assetLivePrice),btc=assessLesson18Structure(btcBars,btcLivePrice);
 let summary="Остановка BTC и актива одновременно не подтверждена.";
 if(asset.impulsePassed&&btc.impulsePassed)summary="Импульсы BTC и актива уже прошли значительную часть хода. Не догонять цену; исходный сценарий оценивается отдельно от новой точки входа.";
 else if(asset.impulsePassed)summary="Импульс актива уже прошёл значительную часть хода. Не догонять цену; это не означает автоматическую отмену исходного сценария.";
 else if(btc.impulsePassed)summary="Импульс BTC уже прошёл значительную часть хода. Осторожно с новыми входами по активу; статус исходного сценария оценивается отдельно.";
 else if(asset.impulse&&btc.impulse)summary="BTC и актив продолжают импульсное движение: не искать отбой или добор до остановки.";
 else if(asset.impulse)summary="На активе продолжается импульс; локальный добор не подтверждён.";
 else if(btc.impulse)summary="BTC продолжает импульс: осторожно с сигналами актива против движения BTC.";
 else if(asset.impulseTime&&!asset.consolidation)summary="На активе ранее был импульс, но новая проторговка пока не подтверждена.";
 else if(asset.consolidation&&btc.consolidation)summary="BTC и актив одновременно формируют проторговку возле своих зон; направление выхода ещё не подтверждено.";
 else if(asset.consolidation)summary="Актив формирует проторговку, но BTC пока не показывает сопоставимую остановку.";
 else if(btc.consolidation)summary="BTC формирует проторговку, но на активе сопоставимая остановка пока не подтверждена.";
 return {asset,btc,summary};
}
function describeCurrentPhase(setup,hourly,quarter){
 const closed15m=quarter.filter(x=>x.closed);
 const closed1h=hourly.filter(x=>x.closed);
 if(closed15m.length<8)return "Недостаточно закрытых свечей 15m для определения фазы";
 const recent15m=closed15m.slice(-32);
 const recent1h=closed1h.slice(-32);
 const swingSequence=bars=>{
  if(bars.length<8)return {highs:[],lows:[]};
  const from=Math.max(2,bars.length-24);
  return {
   highs:pivots(bars,"h",true,from).slice(-3).map(x=>x.v),
   lows:pivots(bars,"l",false,from).slice(-3).map(x=>x.v)
  };
 };
 const progresses=(values,up)=>{
  if(values.length<3)return false;
  return up
   ?values[0]<values[1]&&values[1]<values[2]
   :values[0]>values[1]&&values[1]>values[2];
 };
 const structure15m=swingSequence(recent15m);
 const structure1h=swingSequence(recent1h);
 const up15=progresses(structure15m.highs,true)&&progresses(structure15m.lows,true);
 const down15=progresses(structure15m.highs,false)&&progresses(structure15m.lows,false);
 const up1h=progresses(structure1h.highs,true)&&progresses(structure1h.lows,true);
 const down1h=progresses(structure1h.highs,false)&&progresses(structure1h.lows,false);
 const last=recent15m[recent15m.length-1];
 const priorHigh=structure15m.highs.at(-1);
 const priorLow=structure15m.lows.at(-1);
 // Слом структуры фиксируется только закрытием свечи за последним подтверждённым свингом.
 if(down1h&&up15)return "Локальный слом вниз-вверх: 15m формирует восходящую структуру против нисходящего 1H контекста; глобальный разворот не подтверждён";
 if(up1h&&down15)return "Локальный слом вверх-вниз: 15m формирует нисходящую структуру против восходящего 1H контекста; глобальный разворот не подтверждён";
 if(up15&&up1h)return "Выраженная восходящая фаза: 15m и 1H сохраняют последовательность повышающихся максимумов и минимумов";
 if(down15&&down1h)return "Выраженная нисходящая фаза: 15m и 1H сохраняют последовательность понижающихся максимумов и минимумов";
 if(up15)return "Локальная восходящая фаза на 15m; часовой контекст не подтверждает полноценное совпадение";
 if(down15)return "Локальная нисходящая фаза на 15m; часовой контекст не подтверждает полноценное совпадение";
 const previous=recent15m.slice(-9,-4);
 const current=recent15m.slice(-4);
 if(previous.length===5&&current.length===4){
  const previousHigh=Math.max(...previous.map(x=>x.h));
  const previousLow=Math.min(...previous.map(x=>x.l));
  const currentHigh=Math.max(...current.map(x=>x.h));
  const currentLow=Math.min(...current.map(x=>x.l));
  const contained=currentHigh<=previousHigh&&currentLow>=previousLow;
  const noBreak=(priorHigh==null||last.c<=priorHigh)&&(priorLow==null||last.c>=priorLow);
  if(contained&&noBreak)return "Пауза / консолидация: последние свечи остаются внутри предыдущего диапазона; подтверждённого структурного слома нет";
 }
 if(priorHigh!=null&&last.c>priorHigh&&setup.hourlyDirection==="Нисходящий")return "Локальный структурный пробой вверх на 15m против нисходящего 1H-контекста; это ещё не подтверждает глобальный разворот, нужно оценить удержание";
 if(priorLow!=null&&last.c<priorLow&&setup.hourlyDirection==="Восходящий")return "Локальный структурный пробой вниз на 15m против восходящего 1H-контекста; это ещё не подтверждает глобальный разворот, нужно оценить удержание";
 if(priorHigh!=null&&last.c>priorHigh)return "Закрытие 15m выше последнего подтверждённого максимума: возможный структурный пробой вверх, требуется оценить удержание";
 if(priorLow!=null&&last.c<priorLow)return "Закрытие 15m ниже последнего подтверждённого минимума: возможный структурный пробой вниз, требуется оценить удержание";
 if((up1h||down1h)&&recent15m.length>=8){
  const hourlyText=up1h?"восходящий":"нисходящий";
  return "Замедление или боковая фаза внутри "+hourlyText+" структуры 1H; пауза сама по себе не подтверждает разворот";
 }
 return "Фаза не определена однозначно по последовательности свингов 15m и 1H";
}
function detectManipulatedEntry(side,levels,hourly,currentPrice){
 const direction=side==="LONG"?"Поддержка":"Сопротивление";
 const candidates=(levels||[]).filter(level=>{
  const correctSide=side==="LONG"?level.price<currentPrice:level.price>currentPrice;
  return correctSide&&Number.isFinite(level.price)&&level.price>0;
 }).map(level=>({...level,distancePercent:Math.abs(currentPrice-level.price)/level.price*100}))
  .sort((a,b)=>a.distancePercent-b.distancePercent);
 const level=candidates[0];
 if(!level)return {state:"none",label:"Нет подходящего сильного уровня",detail:"Для альтернативной точки входа не найдена рассчитанная зона "+direction.toLowerCase()+" впереди цены."};
 const distance=level.distancePercent;
 const recent=hourly.filter(x=>x.closed).slice(-4);
 const previous=hourly.filter(x=>x.closed).slice(-8,-4);
 const awayFromLevel=recent.length===4&&recent.every(x=>side==="LONG"?x.l>level.zoneUpper:x.h<level.zoneLower);
 const range=a=>a.length?Math.max(...a.map(x=>x.h))-Math.min(...a.map(x=>x.l)):Infinity;
 const recentRange=range(recent),previousRange=range(previous);
 const rangeContracting=previous.length===4&&recentRange<previousRange;
 const overlap=recent.length===4&&recent.slice(1).filter((bar,i)=>{
  const prior=recent[i];
  return bar.l<=prior.h&&bar.h>=prior.l;
 }).length>=2;
 const levelEvidence=level.approaches>=2||level.rejections>=1||level.consolidation;
 const distanceInLessonBand=distance>=1&&distance<=4;
 const evidence=[];
 if(levelEvidence)evidence.push("сильная зона имеет историю подходов/реакций ("+(level.approaches||0)+" подхода, "+(level.rejections||0)+" реакции)");
 if(distanceInLessonBand)evidence.push("цена остановилась до зоны на "+distance.toFixed(2)+"% (примерный диапазон из урока, не универсальный порог)");
 if(awayFromLevel)evidence.push("последние четыре закрытые свечи 1H не касались зоны");
 if(rangeContracting)evidence.push("диапазон последних четырёх 1H свечей уже предыдущего участка");
 if(overlap)evidence.push("свечи перекрываются, формируя проторговку");
 const ready=levelEvidence&&distanceInLessonBand&&awayFromLevel&&rangeContracting&&overlap;
 return {
  state:ready?"candidate":"watch",
  label:ready?"Возможна альтернативная точка входа":"Есть предпосылки, но подтверждения недостаточно",
  level:level.price,zoneLower:level.zoneLower,zoneUpper:level.zoneUpper,
  distancePercent:distance,approaches:level.approaches||0,rejections:level.rejections||0,
  detail:(evidence.length?evidence.join("; "):"Пока не подтверждены остановка перед сильной зоной и формирование проторговки.")+
   ". Отдельно проверить поведение BTC, активность/объём актива и реакцию на границы диапазона. Не является сигналом на вход."
 };
}
function buildEntryLevelContext(hourlySource,dailySource){
 const toChartBars=bars=>(bars||[]).filter(x=>x.closed).map(x=>({
  time:Math.floor(x.t/1000),high:x.h,low:x.l,close:x.c
 }));
 const hourly=toChartBars(hourlySource),daily=toChartBars(dailySource);
 const calculate=bars=>window.calculateCryptoChartSupportResistance&&bars.length>=20
  ?window.calculateCryptoChartSupportResistance(bars,bars.at(-1).close,{allZones:true})
  :{supports:[],resistances:[]};
 const normalize=(zones,source)=>[
  ...zones.supports.map(x=>({...x,price:x.center,zoneLower:x.lower,zoneUpper:x.upper,kind:"Поддержка",source})),
  ...zones.resistances.map(x=>({...x,price:x.center,zoneLower:x.lower,zoneUpper:x.upper,kind:"Сопротивление",source}))
 ];
 const activity=(zone,bars)=>{
  const hits=[];
  for(let i=0;i<bars.length;i++){
   const bar=bars[i];
   if(bar.high>=zone.zoneLower&&bar.low<=zone.zoneUpper)hits.push(i);
  }
  // Один непрерывный визит в зону — один эпизод.
  const episodes=[];
  for(const index of hits){
   const previous=episodes.at(-1);
   if(previous&&index===previous.end+1){
    previous.end=index;previous.bars++;
   }else episodes.push({start:index,end:index,bars:1});
  }
  const expectedSide=bar=>zone.kind==="Поддержка"
   ?bar.close>zone.zoneUpper:bar.close<zone.zoneLower;
  const brokenSide=bar=>zone.kind==="Поддержка"
   ?bar.close<zone.zoneLower:bar.close>zone.zoneUpper;
  let approaches=0,rejections=0,lastApproachIndex=-1;
  const episodeDetails=[];
  for(let i=0;i<episodes.length;i++){
   const episode=episodes[i],before=bars[episode.start-1]||null;
   const validApproach=!!before&&expectedSide(before);
   if(validApproach){approaches++;lastApproachIndex=episode.end;}
   const nextStart=episodes[i+1]?.start??bars.length;
   let reactionConfirmed=false,breakthrough=bars.slice(episode.start,episode.end+1).some(brokenSide),returnedBeforeConfirmation=false;
   const confirmationCloses=[];
   let expectedCloseRun=0;
   for(let j=episode.end+1;j<nextStart&&!breakthrough;j++){
    const bar=bars[j];
    if(brokenSide(bar)){breakthrough=true;break;}
    if(expectedSide(bar)){
     expectedCloseRun++;
     if(expectedCloseRun===1)confirmationCloses.push({time:bar.time,close:bar.close});
     if(expectedCloseRun>=2){reactionConfirmed=true;break;}
    }else{
     if(expectedCloseRun===1)returnedBeforeConfirmation=true;
     expectedCloseRun=0;
     confirmationCloses.length=0;
    }
   }
   // Если цена вернулась в зону после одного закрытия на исходной стороне,
   // это повторный контакт, а не подтверждённая реакция.
   if(episodes[i+1]&&expectedCloseRun===1)returnedBeforeConfirmation=true;
   // Только подход с ожидаемой стороны может быть зачтён как реакция уровня.
   if(!validApproach)reactionConfirmed=false;
   if(reactionConfirmed)rejections++;
   let quality="неопределённая";
   if(!validApproach)quality="не является подходом с ожидаемой стороны";
   else if(breakthrough)quality="пробой через зону";
   else if(reactionConfirmed)quality="подтверждённая реакция";
   else if(returnedBeforeConfirmation)quality="возврат в зону без подтверждения";
   else quality="реакция не подтверждена";
   episodeDetails.push({
    startTime:bars[episode.start]?.time??null,endTime:bars[episode.end]?.time??null,
    startIndex:episode.start,endIndex:episode.end,bars:episode.bars,
    previousClose:before?.close??null,approachedFromExpectedSide:validApproach,
    quality,reactionConfirmed,breakthrough,returnedBeforeConfirmation,
    confirmationCloses,nextEpisodeStartTime:bars[nextStart]?.time??null
   });
  }
  const latest=bars.at(-1);
  const invalidated=!!latest&&brokenSide(latest);
  const confirmedReactions=episodeDetails.filter(x=>x.approachedFromExpectedSide&&x.reactionConfirmed).length;
  const failedApproaches=episodeDetails.filter(x=>x.approachedFromExpectedSide&&x.breakthrough).length;
  const unconfirmedApproaches=episodeDetails.filter(x=>x.approachedFromExpectedSide&&!x.reactionConfirmed&&!x.breakthrough).length;
  return {
   approaches,rejections:confirmedReactions,confirmedReactions,failedApproaches,unconfirmedApproaches,
   touches:hits.length,episodes:episodes.length,episodeDetails,
   lastApproachBarsAgo:lastApproachIndex<0?null:bars.length-1-lastApproachIndex,invalidated
  };
 };
 const hourlyZones=normalize(calculate(hourly),"1H").map(x=>({
  ...x,touches1h:x.touches,touchesD:0,
  hourlyZones:[{lower:x.zoneLower,upper:x.zoneUpper,touches:x.touches,price:x.price}],
  dailyZones:[],activity1h:activity(x,hourly),activityD:{approaches:0,rejections:0,touches:0,episodes:0,lastApproachBarsAgo:null,invalidated:false}
 }));
 const dailyZones=normalize(calculate(daily),"D").map(x=>({
  ...x,touches1h:0,touchesD:x.touches,
  hourlyZones:[],dailyZones:[{lower:x.zoneLower,upper:x.zoneUpper,touches:x.touches,price:x.price}],
  activity1h:{approaches:0,rejections:0,touches:0,episodes:0,lastApproachBarsAgo:null,invalidated:false},
  activityD:activity(x,daily)
 }));
 const pending=[...hourlyZones,...dailyZones];
 const strengthLevels=[];
 while(pending.length){
  const group=[pending.shift()];
  let expanded=true;
  while(expanded){
   expanded=false;
   for(let i=pending.length-1;i>=0;i--){
    const candidate=pending[i];
    const connected=group.some(member=>{
     if(member.kind!==candidate.kind||member.source===candidate.source)return false;
     const gap=Math.max(0,Math.max(member.zoneLower,candidate.zoneLower)-Math.min(member.zoneUpper,candidate.zoneUpper));
     const center=(member.price+candidate.price)/2;
     return center>0&&gap/center<=.0025;
    });
    if(connected){group.push(candidate);pending.splice(i,1);expanded=true;}
   }
  }
  const hourlyGroup=group.filter(x=>x.source==="1H"),dailyGroup=group.filter(x=>x.source==="D");
  const zoneLower=Math.min(...group.map(x=>x.zoneLower)),zoneUpper=Math.max(...group.map(x=>x.zoneUpper));
  const touches1h=hourlyGroup.length?Math.max(...hourlyGroup.map(x=>x.touches)):0;
  const touchesD=dailyGroup.length?Math.max(...dailyGroup.map(x=>x.touches)):0;
  // Пересчитываем историю один раз по объединённой зоне каждого таймфрейма,
  // чтобы не суммировать повторно одни и те же свечи из нескольких близких зон.
  const mergedZone={kind:group[0].kind,zoneLower,zoneUpper};
  // Считаем историю только на таймфреймах, где зона действительно найдена.
  const activity1h=hourlyGroup.length?activity(mergedZone,hourly):{
   approaches:0,rejections:0,touches:0,episodes:0,episodeDetails:[],
   lastApproachBarsAgo:null,invalidated:false
  };
  const activityD=dailyGroup.length?activity(mergedZone,daily):{
   approaches:0,rejections:0,touches:0,episodes:0,episodeDetails:[],
   lastApproachBarsAgo:null,invalidated:false
  };
  strengthLevels.push({
   ...group[0],zoneLower,zoneUpper,price:(zoneLower+zoneUpper)/2,
   source:hourlyGroup.length&&dailyGroup.length?"1H + D":hourlyGroup.length?"1H":"D",
   touches1h,touchesD,touches:Math.max(touches1h,touchesD),
   approaches:activity1h.approaches+activityD.approaches,
   rejections:activity1h.rejections+activityD.rejections,
   activity1h,activityD,
   lastApproachHoursAgo:Math.min(
    activity1h.lastApproachBarsAgo==null?Infinity:activity1h.lastApproachBarsAgo,
    activityD.lastApproachBarsAgo==null?Infinity:activityD.lastApproachBarsAgo*24
   ),
   invalidated:activity1h.invalidated||activityD.invalidated,
   hourlyZones:hourlyGroup.flatMap(x=>x.hourlyZones),
   dailyZones:dailyGroup.flatMap(x=>x.dailyZones)
  });
 }
 const nearestZones=(side,entry)=>{
  const kind=side==="LONG"?"Сопротивление":"Поддержка";
  return strengthLevels.filter(x=>x.kind===kind&&!x.invalidated&&Number.isFinite(x.zoneLower)&&Number.isFinite(x.zoneUpper)&&
   (side==="LONG"?x.zoneLower>entry:x.zoneUpper<entry))
   .map(x=>({...x,distancePercent:(side==="LONG"?x.zoneLower-entry:entry-x.zoneUpper)/entry*100}))
   .filter(x=>Number.isFinite(x.distancePercent)&&x.distancePercent>=0)
   .sort((a,b)=>a.distancePercent-b.distancePercent);
 };
 const protectionFor=(side,entry)=>{
  const kind=side==="LONG"?"Поддержка":"Сопротивление";
  const behind=strengthLevels.filter(x=>x.kind===kind&&!x.invalidated&&
   (side==="LONG"?x.zoneUpper<entry:x.zoneLower>entry))
   .map(x=>({...x,boundary:side==="LONG"?x.zoneUpper:x.zoneLower,
    distancePercent:Math.abs(entry-(side==="LONG"?x.zoneUpper:x.zoneLower))/entry*100}))
   .sort((a,b)=>
    b.rejections-a.rejections||
    b.approaches-a.approaches||
    (b.source==="1H + D"?1:0)-(a.source==="1H + D"?1:0)||
    a.lastApproachHoursAgo-b.lastApproachHoursAgo||
    b.touches-a.touches||
    a.distancePercent-b.distancePercent
   );
  if(!behind.length)return null;
  const level=behind[0];
  return {
   price:level.boundary,distancePercent:level.distancePercent,
   source:level.source,touches:level.touches,touches1h:level.touches1h,touchesD:level.touchesD,
   approaches:level.approaches,rejections:level.rejections,
   lastApproachHoursAgo:Number.isFinite(level.lastApproachHoursAgo)?level.lastApproachHoursAgo:null,
   quality:level.source==="1H + D"?"Подтверждён на 1H и D":level.rejections>0?"Есть подтверждённые реакции":"Касания без подтверждённого отбоя",
   zoneLower:level.zoneLower,zoneUpper:level.zoneUpper
  };
 };
 return {strengthLevels,nearestZones,protectionFor};
}


// Диагностический экспорт фактических зон и свечной истории для аудита 1H/D.
// Не участвует в торговых расчётах и не меняет параметры сканера.
window.downloadCryptoChartLevelDiagnostics = async function(symbol = "BTCUSDT") {
 const key=String(symbol||"").trim().toUpperCase();
 if(!/^[A-Z0-9_]{3,30}$/.test(key))throw new Error("Некорректный символ: "+key);
 // Получаем полную историю и для символов, ещё не попавших в очередь сканера.
 const [rows,dailyRows]=await Promise.all([getHistory(key),getDailyHistory(key)]);
 const fetchedFive=rows.map(r=>({
  t:+r[0],o:+r[1],h:+r[2],l:+r[3],c:+r[4],v:+r[7],closed:+r[6]<Date.now()
 }));
 const fiveMap=new Map((history.get(key)||[]).map(x=>[x.t,x]));
 for(const bar of fetchedFive)fiveMap.set(bar.t,bar);
 const fiveMinute=[...fiveMap.values()].sort((a,b)=>a.t-b.t).slice(-LIMIT);
 history.set(key,fiveMinute);
 dailyHistory.set(key,dailyRows);
 const daily=dailyRows.slice().sort((a,b)=>a.t-b.t);
 const hourly=aggregate(fiveMinute,3600000).filter(x=>x.closed);
 const closedDaily=daily.filter(x=>x.closed);
 const context=buildEntryLevelContext(hourly,closedDaily);
 const range=bars=>({
  count:bars.length,
  firstTime:bars.length?new Date(bars[0].t).toISOString():null,
  lastTime:bars.length?new Date(bars.at(-1).t).toISOString():null
 });
 const payload={
  schema:"cryptochart-level-diagnostics-v3",exportedAt:new Date().toISOString(),symbol:key,
  methodology:{
   zones:"CryptoChart calculateCryptoChartSupportResistance / pivot clustering",
   hourlySource:"1H aggregated from fetched Binance Futures 5m klines",
   dailySource:"Fetched Binance Futures 1d klines",
   activity:"Approaches and reactions are evaluated only on the timeframe where the zone exists.",
   reactionRule:"A valid approach is confirmed only by two consecutive closes on the approach side before any close through the far side of the zone; a far-side close is classified as a breakthrough.",
   note:"Read-only diagnostic snapshot; no trading rules or thresholds changed."
  },
  history:{
   fiveMinute:range(fiveMinute),hourlyClosed:range(hourly),dailyClosed:range(closedDaily),
   fiveMinuteCandles:fiveMinute,hourlyCandles:hourly,dailyCandles:closedDaily
  },
  zones:context.strengthLevels.map(z=>({
   kind:z.kind,source:z.source,price:z.price,zoneLower:z.zoneLower,zoneUpper:z.zoneUpper,
   touches:z.touches,touches1h:z.touches1h,touchesD:z.touchesD,
   approaches:z.approaches,rejections:z.rejections,
   activity1h:z.activity1h,activityD:z.activityD,
   invalidated:z.invalidated,lastApproachHoursAgo:z.lastApproachHoursAgo,
   hourlyZones:z.hourlyZones,dailyZones:z.dailyZones
  }))
 };
 const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json;charset=utf-8"});
 const url=URL.createObjectURL(blob);
 const link=document.createElement("a");
 link.href=url;
 link.download="cryptochart-level-diagnostics-"+key+"-"+new Date().toISOString().replace(/[:.]/g,"-")+".json";
 document.body.appendChild(link);link.click();link.remove();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
 console.info("CryptoChart level diagnostics exported",{
  symbol:key,zones:payload.zones.length,fiveMinute:payload.history.fiveMinute.count,
  hourly:payload.history.hourlyClosed.count,daily:payload.history.dailyClosed.count
 });
 return payload;
};

/*
 * Единая проверка ложного пробоя по правилам урока 5.
 * Используются только закрытые часовые свечи. LONG/SHORT зеркальны.
 */
function analyzeFalseBreak1HCore(source,level,side,zoneLower=null,zoneUpper=null,levelEvidence=null,signalTime=null){
 const bars=(source||[]).filter(x=>x&&x.closed&&[x.o,x.h,x.l,x.c,x.v].every(Number.isFinite));
 const isLong=side==="LONG",validLevel=Number.isFinite(level)&&level>0;
 const evidence=levelEvidence&&typeof levelEvidence==="object"?{
  matched:levelEvidence.matched===true,strength:levelEvidence.strength??"Не подтверждена",
  source:levelEvidence.source??null,
  approaches:Number.isFinite(levelEvidence.approaches)?levelEvidence.approaches:0,
  rejections:Number.isFinite(levelEvidence.rejections)?levelEvidence.rejections:0,
  touches:Number.isFinite(levelEvidence.touches)?levelEvidence.touches:0,
  touches1h:Number.isFinite(levelEvidence.touches1h)?levelEvidence.touches1h:0,
  touchesD:Number.isFinite(levelEvidence.touchesD)?levelEvidence.touchesD:0,
  activity1h:levelEvidence.activity1h??null,activityD:levelEvidence.activityD??null,
  invalidated:levelEvidence.invalidated===true
 }:null;
 const attach=result=>({...result,levelEvidence:evidence});
 const empty={state:"waiting",type:"none",confirmed:false,level:validLevel?level:null,barsOutside:0,attempts:0,volumeRatio:null,label:"Ожидание проверки 1H",detail:"Недостаточно признаков ложного пробоя на закрытых часовых свечах."};
 if(!validLevel||!["LONG","SHORT"].includes(side)||bars.length<3)return attach(empty);
 const lower=Number.isFinite(zoneLower)?Math.min(zoneLower,zoneUpper??zoneLower):level;
 const upper=Number.isFinite(zoneUpper)?Math.max(zoneUpper,zoneLower??zoneUpper):level;
 const baseline=bars.slice(0,-1).slice(-13),avgVolume=baseline.length?baseline.reduce((sum,x)=>sum+x.v,0)/baseline.length:0;
 const volumeRatio=avgVolume>0?bars.at(-1).v/avgVolume:null;
 const beyond=bar=>isLong?bar.h>upper:bar.l<lower;
 const closesBeyond=bar=>isLong?bar.c>upper:bar.c<lower;
 const closesBack=bar=>isLong?bar.c<=lower:bar.c>=upper;
 const originalSide=bar=>isLong?bar.c<lower:bar.c>upper;
 const outward=(a,b)=>isLong?b.c>a.c:b.c<a.c;
 const ratioFor=items=>avgVolume>0&&items.length?items.reduce((sum,x)=>sum+x.v,0)/items.length/avgVolume:null;
 const volumeContext=ratio=>ratio==null?"unknown":ratio>1?"above_baseline":ratio<1?"below_baseline":"at_baseline";
 // Сохраняем прежнее правило актуальности уровня: три последовательных тела,
 // пересекающих точную цену уровня, помечают уровень как утративший актуальность.
 // Актуальность уровня оцениваем только по свечам после формирования сигнала.
 // Исторические пересечения до signalTime не должны менять текущую карточку.
 const validityBars=Number.isFinite(signalTime)
  ?bars.filter(bar=>bar.t+3600000>signalTime)
  :bars;
 const crossedBody=bar=>Math.min(bar.o,bar.c)<=level&&Math.max(bar.o,bar.c)>=level;
 let run=0,maxRun=0;
 for(const bar of validityBars){run=crossedBody(bar)?run+1:0;maxRun=Math.max(maxRun,run);}
 if(maxRun>=3)return attach({
  state:"level_invalid",type:"none",confirmed:false,level,barsOutside:0,attempts:0,volumeRatio,
  label:"Уровень утратил актуальность",
  detail:"Три последовательные часовые свечи после формирования сигнала пересекли уровень телами.",
  piercingBars:maxRun
 });

 // Ищем последний завершённый эпизод выхода и возврата. Не считаем свечи
 // одного направленного движения отдельными попытками.
 let event=null,i=0;
 while(i<bars.length){
  if(!beyond(bars[i])){i++;continue;}
  const start=i, outside=[];
  while(i<bars.length&&beyond(bars[i])){outside.push(bars[i]);i++;}
  if(!outside.length)continue;
  let attempts=1,hadPullback=false,legExtreme=outside[0].c;
  for(let j=1;j<outside.length;j++){
   const prev=outside[j-1],cur=outside[j];
   if(outward(prev,cur)){
    if(hadPullback){
     const resumed=isLong?cur.c>legExtreme:cur.c<legExtreme;
     if(resumed){attempts++;hadPullback=false;legExtreme=cur.c;}
    }else legExtreme=isLong?Math.max(legExtreme,cur.c):Math.min(legExtreme,cur.c);
   }else if(outward(cur,prev)){
    hadPullback=true;
   }
  }
  let returnIndex=-1;
  for(let j=start;j<bars.length;j++){if(closesBack(bars[j])){returnIndex=j;break;}}
  if(returnIndex>=0)event={start,outsideEnd:i-1,outside,attempts,returnIndex};
 }
 if(!event){
  const last=bars.at(-1);
  if(bars.some(closesBeyond)&&!closesBack(last))return attach({state:"held",type:"breakout_wait",confirmed:false,level,barsOutside:bars.filter(closesBeyond).length,attempts:0,volumeRatio,label:"Пробой ещё удерживается",detail:"Цена остаётся за уровнем; возврат на исходную сторону пока не произошёл."});
  return attach({...empty,level,volumeRatio});
 }
 const {outside,attempts,returnIndex}=event;
 const after=bars.slice(returnIndex+1);
 const bodies=bars.slice(Math.max(0,returnIndex-5),returnIndex).map(x=>Math.abs(x.c-x.o)).filter(x=>x>0).sort((a,b)=>a-b);
 const medianBody=bodies.length?bodies[Math.floor(bodies.length/2)]:0;
 const impulse=after.find(bar=>{
  const body=Math.abs(bar.c-bar.o),directionOk=isLong?bar.c<bar.o:bar.c>bar.o;
  return originalSide(bar)&&directionOk&&medianBody>0&&body>medianBody;
 });
 let progressive=false;
 for(let j=1;j<after.length;j++){
  if(originalSide(after[j-1])&&originalSide(after[j])&&outward(after[j-1],after[j])){progressive=true;break;}
 }
 // Проторговка фиксируется как минимум два закрытия на исходной стороне
 // с перекрывающимися диапазонами соседних свечей.
 let consolidation=false;
 for(let j=1;j<after.length;j++){
  const a=after[j-1],b=after[j];
  if(originalSide(a)&&originalSide(b)&&Math.max(a.l,b.l)<=Math.min(a.h,b.h)){consolidation=true;break;}
 }
 let confirmationTime=null;
 if(consolidation){
  for(let j=1;j<after.length;j++){
   const a=after[j-1],b=after[j];
   if(originalSide(a)&&originalSide(b)&&Math.max(a.l,b.l)<=Math.min(a.h,b.h)){confirmationTime=b.t;break;}
  }
 }else if(impulse)confirmationTime=impulse.t;
 else if(progressive){
  for(let j=1;j<after.length;j++){
   if(originalSide(after[j-1])&&originalSide(after[j])&&outward(after[j-1],after[j])){confirmationTime=after[j].t;break;}
  }
 }
 const confirmation=consolidation?"consolidation":impulse?"impulse":progressive?"directional_move":null;
 const type=attempts>=2?"complex_false_break":"simple_false_break";
 const ratio=ratioFor(outside);
 if(!confirmation)return attach({
  state:"return_pending",type,confirmed:false,level,barsOutside:outside.length,attempts,
  returnTime:bars[returnIndex].t,volumeRatio:ratio,label:"Возврат требует подтверждения",
  detail:"Цена вернулась на исходную сторону, но проторговка, уверенное движение или импульсное подтверждение пока не обнаружены.",
  confirmation:null,volumeContext:volumeContext(ratio)
 });
 return attach({
  state:"false",type,confirmed:true,level,barsOutside:outside.length,attempts,
  returnTime:bars[returnIndex].t,confirmationTime,volumeRatio:ratio,label:attempts>=2?"Сложный ложный пробой подтверждён":"Простой ложный пробой подтверждён",
  detail:"Возврат подтверждён признаком: "+(confirmation==="consolidation"?"проторговка":confirmation==="impulse"?"импульсная свеча":"уверенное движение от уровня")+".",
  confirmation,volumeContext:volumeContext(ratio)
 });
}

/*
 * Диагностика включается вручную в Console:
 * window.cryptoChartFalseBreakDebug = true
 * Выключение: window.cryptoChartFalseBreakDebug = false
 * Торговые условия не меняются; выводятся входные данные и результат проверки.
 */
function analyzeFalseBreak1H(source,level,side,zoneLower=null,zoneUpper=null,levelEvidence=null,signalTime=null){
 const result=analyzeFalseBreak1HCore(source,level,side,zoneLower,zoneUpper,levelEvidence,signalTime);
 if(window.cryptoChartFalseBreakDebug===true){
  const bars=(source||[]).filter(x=>x&&x.closed&&[x.o,x.h,x.l,x.c,x.v].every(Number.isFinite));
  const last=bars.at(-1);
  const returnIndex=Number.isFinite(result.returnTime)?bars.findIndex(x=>x.t===result.returnTime):-1;
  const after=returnIndex>=0?bars.slice(returnIndex+1):[];
  const consolidationPair=[];
  if(result.confirmation==="consolidation"){
   for(let j=1;j<after.length;j++){
    const a=after[j-1],b=after[j];
    const originalSide=side==="LONG"?x=>x.c<=(Number.isFinite(zoneLower)?zoneLower:level):x=>x.c>=(Number.isFinite(zoneUpper)?zoneUpper:level);
    if(originalSide(a)&&originalSide(b)&&Math.max(a.l,b.l)<=Math.min(a.h,b.h)){
     consolidationPair.push(a,b);break;
    }
   }
  }
  const candleInfo=x=>({time:new Date(x.t).toISOString(),open:x.o,high:x.h,low:x.l,close:x.c,volume:x.v});
  console.info("[CryptoChart][FALSE BREAKOUT CHECK]",{
   side,level,zoneLower,zoneUpper,
   sourceBars:(source||[]).length,closedHourlyBars:bars.length,
   lastClosedCandle:last?candleInfo(last):null,
   levelEvidence,
   result:{
    state:result.state,type:result.type,confirmed:result.confirmed,attempts:result.attempts,
    barsOutside:result.barsOutside,confirmation:result.confirmation,label:result.label,detail:result.detail,
    returnTime:Number.isFinite(result.returnTime)?new Date(result.returnTime).toISOString():null,
    confirmationStartTime:consolidationPair.length?new Date(consolidationPair[0].t).toISOString():null,
    confirmationEndTime:consolidationPair.length?new Date(consolidationPair[1].t).toISOString():null,
    consolidationCandles:consolidationPair.map(candleInfo),
    closedCandlesAfterReturn:after.length,
    closedCandlesAfterConfirmation:consolidationPair.length?after.filter(x=>x.t>consolidationPair[1].t).length:null,
    candlesAfterReturn:after.map(candleInfo)
   }
  });
 }
 return result;
}

function analyzeFalseBreakContext1H(hourly,level,side,zoneLower,zoneUpper,trendlines=[],levelEvidence=null,signalTime=null){
 // Горизонтальный ложный пробой проверяем только относительно уровня,
 // который подтверждён актуальными рассчитанными зонами 1H / D.
 // Сохранённый в старой формации уровень без такого совпадения не является
 // основанием для текущего сигнала. Трендовые линии проверяются отдельно.
 const horizontal=levelEvidence?.matched===true
  ?analyzeFalseBreak1H(hourly,level,side,zoneLower,zoneUpper,levelEvidence,signalTime)
  :{
   state:"waiting",type:"none",confirmed:false,level:Number.isFinite(level)?level:null,
   barsOutside:0,attempts:0,volumeRatio:null,label:"Уровень не подтверждён актуальными зонами",
   detail:"Проверка ложного пробоя по горизонтальному уровню пропущена: нет совпадения с рассчитанными зонами 1H / D."
  };
 const expectedType=side==="LONG"?"Нисходящая":"Восходящая";
 const eligible=(trendlines||[]).filter(x=>x.type===expectedType&&Number.isFinite(x.price)&&x.price>0);
 // Если у линии есть метрики подтверждений, предпочитаем наиболее подтверждённую; не берём произвольную первую.
 eligible.sort((a,b)=>(b.approaches||0)-(a.approaches||0)||(b.rejections||0)-(a.rejections||0)||(b.touches||0)-(a.touches||0));
 const line=eligible[0]||null;
 const trendlineEvidence=line?{
  matched:true,strength:"Трендовая линия",
  source:"Трендовая 1H",
  approaches:Number.isFinite(line.approaches)?line.approaches:0,
  rejections:Number.isFinite(line.rejections)?line.rejections:0,
  touches:Number.isFinite(line.touches)?line.touches:0
 }:null;
 const trendline=line?analyzeFalseBreak1H(hourly,line.price,side,line.price,line.price,trendlineEvidence,signalTime):null;
 const candidates=[horizontal,trendline].filter(Boolean);
 const priority={false:6,level_invalid:5,return_pending:4,held:3,waiting:1};
 const selected=candidates.sort((a,b)=>(priority[b.state]||0)-(priority[a.state]||0))[0]||horizontal;
 return {...selected,source:selected===trendline?"Трендовая 1H":"Горизонтальный уровень 1H",
  horizontal,trendline,trendlineContext:line?{approaches:line.approaches??null,rejections:line.rejections??null,touches:line.touches??null}:null};
}

function evaluateEntrySetup(symbol,base){
 const closed=base.filter(x=>x.closed);
 if(closed.length<120)return null;
 const hourly=aggregate(closed,3600000).filter(x=>x.closed);
 const quarter=aggregate(closed,900000).filter(x=>x.closed);
 if(hourly.length<40||quarter.length<24)return null;
 const last=quarter[quarter.length-1],prev=quarter[quarter.length-2],prev2=quarter[quarter.length-3],prev3=quarter[quarter.length-4];
 const daily=dailyHistory.get(symbol)||[];
 const dailyDirection=detectDailyDirection(daily);
 const structure=detectLectureLevels(hourly,hourly[hourly.length-1].c);
 const supports=structure.supports,resistances=structure.resistances;
 const trendBars=hourly.slice(-24);
 const trendMove=(trendBars[trendBars.length-1].c-trendBars[0].c)/trendBars[0].c;
 const hourlyDirection=trendMove>.004?"Восходящий":trendMove<-.004?"Нисходящий":"Боковой / нейтральный";
 const trendlines=detect15mTrendline(quarter);
 const hourlyTrendlines=detect15mTrendline(hourly);
 const impulseZones=detectHourlyImpulseContext(hourly);
 const avgVol=quarter.slice(-21,-1).reduce((s,x)=>s+x.v,0)/20;
 const volumeRatio=avgVol>0?last.v/avgVol:1;
 const near=(items)=>items.map(x=>({...x,distance:Math.abs(last.c-x.price)/x.price})).sort((a,b)=>a.distance-b.distance)[0]||null;
 const support=near(supports),resistance=near(resistances);
 const nearSupport=support&&support.distance<=.018?support:null;
 const nearResistance=resistance&&resistance.distance<=.018?resistance:null;
 const candleRange=Math.max(last.h-last.l,1e-12);
 const body=Math.abs(last.c-last.o);
 const bullish=last.c>last.o,bearish=last.c<last.o;
 const closeNearHigh=(last.h-last.c)/candleRange<=.25;
 const closeNearLow=(last.c-last.l)/candleRange<=.25;
 const candidates=[];
 const add=(side,formation,stage,level,confirm,parts,score)=>{
  if(!confirm)return;
  const isLong=side==="LONG";
  const oppositeDaily=dailyDirection===(isLong?"Нисходящий":"Восходящий");
  const oppositeHourly=hourlyDirection===(isLong?"Нисходящий":"Восходящий");
  if(oppositeDaily)parts.push("D-контекст направлен противоположно");
  if(oppositeHourly)parts.push("1H-контекст направлен противоположно");
  candidates.push({
   symbol,side,formation,stage,score:Math.max(0,Math.min(100,score-(oppositeDaily?12:0)-(oppositeHourly?8:0))),
   dailyDirection,hourlyDirection,level:level?.price??null,
   entryPrice:last.c,entryTime:last.t+900000,
   entryAreaLower:null,entryAreaUpper:null,entryAreaPercent:null,
   levelLower:level?.zoneLower??null,levelUpper:level?.zoneUpper??null,
   levelApproaches:level?.approaches||0,levelRejections:level?.rejections||0,
   validityLevel:level?.validityLevel??null,validityDirection:level?.validityDirection??null,
   invalidationLevel:isLong?(level?.validityLevel??level?.zoneLower??level?.price??null)
    :(level?.validityLevel??level?.zoneUpper??level?.price??null),
   trendline: isLong?"Восходящая":"Нисходящая",
   volumeRatio,reason:parts.join(" · "),
   time:last.t+900000
  });
 };
 // 1) Отбой от сильной зоны 1H: цена коснулась области и закрылась обратно на рабочей стороне.
 const six15m=quarter.slice(-6);
 // Контртрендовый отбой не становится подтверждённым входом только из-за реакции у зоны.
 // Для LONG против нисходящего 1H нужен пробой последнего подтверждённого swing-high 15m;
 // для SHORT против восходящего 1H — пробой последнего подтверждённого swing-low 15m.
 const recentStructure15m=quarter.slice(-32);
 const confirmedHighs15m=pivots(recentStructure15m,"h",true,2);
 const confirmedLows15m=pivots(recentStructure15m,"l",false,2);
 const lastConfirmedHigh15m=confirmedHighs15m.filter(x=>x.i<recentStructure15m.length-2).at(-1);
 const lastConfirmedLow15m=confirmedLows15m.filter(x=>x.i<recentStructure15m.length-2).at(-1);
 const counterTrendLongConfirmed=!!lastConfirmedHigh15m&&last.c>lastConfirmedHigh15m.v&&bullish;
 const counterTrendShortConfirmed=!!lastConfirmedLow15m&&last.c<lastConfirmedLow15m.v&&bearish;
 const sixBarSupport=six15m.some(x=>x.l<=nearSupport?.zoneUpper)&&six15m.filter(x=>x.c>nearSupport?.zoneUpper).length>=2;
 const sixBarResistance=six15m.some(x=>x.h>=nearResistance?.zoneLower)&&six15m.filter(x=>x.c<nearResistance?.zoneLower).length>=2;
 if(nearSupport&&nearSupport.consolidation&&sixBarSupport&&last.l<=nearSupport.zoneUpper&&last.c>nearSupport.zoneUpper&&bullish&&closeNearHigh){
  const counterTrend=hourlyDirection==="Нисходящий";
  const structurallyConfirmed=!counterTrend||counterTrendLongConfirmed;
  const parts=["Отбой от сильной поддержки 1H","Проторговка у уровня подтверждена","Реакция проверена на шести закрытых свечах 15m","Подходы: "+nearSupport.approaches,"Реакции: "+nearSupport.rejections];
  if(counterTrend){
   parts.push(structurallyConfirmed
    ?"Контртрендовый LONG: закрытие 15m выше последнего подтверждённого swing-high"
    :"Часовой контекст нисходящий: реакция от поддержки есть, но пробоя последнего swing-high 15m нет");
  }
  if(volumeRatio>=1.2)parts.push("Объём "+volumeRatio.toFixed(1)+"× среднего 15m");
  add("LONG","Отбой от сильного уровня",structurallyConfirmed?"Вход подтверждён":"Реакция от уровня · ждём структурного подтверждения",nearSupport,true,parts,structurallyConfirmed?62+Math.min(15,nearSupport.approaches*3)+(volumeRatio>=1.2?8:0):48+Math.min(10,nearSupport.approaches*2));
 }
 if(nearResistance&&nearResistance.consolidation&&sixBarResistance&&last.h>=nearResistance.zoneLower&&last.c<nearResistance.zoneLower&&bearish&&closeNearLow){
  const counterTrend=hourlyDirection==="Восходящий";
  const structurallyConfirmed=!counterTrend||counterTrendShortConfirmed;
  const parts=["Отбой от сильного сопротивления 1H","Проторговка у уровня подтверждена","Реакция проверена на шести закрытых свечах 15m","Подходы: "+nearResistance.approaches,"Реакции: "+nearResistance.rejections];
  if(counterTrend){
   parts.push(structurallyConfirmed
    ?"Контртрендовый SHORT: закрытие 15m ниже последнего подтверждённого swing-low"
    :"Часовой контекст восходящий: реакция от сопротивления есть, но пробоя последнего swing-low 15m нет");
  }
  if(volumeRatio>=1.2)parts.push("Объём "+volumeRatio.toFixed(1)+"× среднего 15m");
  add("SHORT","Отбой от сильного уровня",structurallyConfirmed?"Вход подтверждён":"Реакция от уровня · ждём структурного подтверждения",nearResistance,true,parts,structurallyConfirmed?62+Math.min(15,nearResistance.approaches*3)+(volumeRatio>=1.2?8:0):48+Math.min(10,nearResistance.approaches*2));
 }
 // 2) Пробой с проторговкой: первая закрытая 15m-свеча выходит за внешнюю границу зоны,
 // следующая закрытая свеча удерживается за границей и продолжает движение.
 // Условия зеркальны для LONG и SHORT; прокол только тенью не учитывается.
 const breakoutUp=resistances.find(x=>prev2.c<=x.zoneUpper&&prev.c>x.zoneUpper&&last.c>x.zoneUpper&&last.c>prev.c);
 const breakoutDown=supports.find(x=>prev2.c>=x.zoneLower&&prev.c<x.zoneLower&&last.c<x.zoneLower&&last.c<prev.c);
 if(breakoutUp&&bullish){
  const parts=["Пробой сопротивления/границы с удержанием","Две предыдущие закрытые 15m-свечи закрепились выше зоны"];
  if(volumeRatio>=1.2)parts.push("Объём подтверждает движение: "+volumeRatio.toFixed(1)+"×");
  add("LONG","Пробой с проторговкой","Вход подтверждён",breakoutUp,true,parts,72+(volumeRatio>=1.2?10:0)+(breakoutUp.approaches>=3?8:0));
 }
 if(breakoutDown&&bearish){
  const parts=["Пробой поддержки/границы с удержанием","Две предыдущие закрытые 15m-свечи закрепились ниже зоны"];
  if(volumeRatio>=1.2)parts.push("Объём подтверждает движение: "+volumeRatio.toFixed(1)+"×");
  add("SHORT","Пробой с проторговкой","Вход подтверждён",breakoutDown,true,parts,72+(volumeRatio>=1.2?10:0)+(breakoutDown.approaches>=3?8:0));
 }
 // Слом поджатия: диапазон последних закрытых 15m-свечей сжался,
 // затем две свечи закрепились за сильным уровнем.
 const priorCompression=quarter.slice(-18,-10),compression=quarter.slice(-10,-2);
 const rangeOfBars=a=>a.length?Math.max(...a.map(x=>x.h))-Math.min(...a.map(x=>x.l)):Infinity;
 const compressionRatio=rangeOfBars(compression)/Math.max(rangeOfBars(priorCompression),1e-12);
 const compressionReady=priorCompression.length===8&&compression.length===8&&compressionRatio<=.75;
 const compressedBreakUp=compressionReady&&resistances.find(x=>prev.c>x.zoneUpper&&last.c>x.zoneUpper&&last.c>prev.c&&bullish);
 const compressedBreakDown=compressionReady&&supports.find(x=>prev.c<x.zoneLower&&last.c<x.zoneLower&&last.c<prev.c&&bearish);
 if(compressedBreakUp&&volumeRatio>=1.2){
  const parts=["Сжатие диапазона 15m: "+(compressionRatio*100).toFixed(0)+"% от предыдущего участка","Две закрытые 15m-свечи удержались выше сопротивления","Объём подтверждает движение: "+volumeRatio.toFixed(1)+"×"];
  add("LONG","Слом поджатия","Вход подтверждён",compressedBreakUp,true,parts,70+Math.min(12,(1-compressionRatio)*30));
 }
 if(compressedBreakDown&&volumeRatio>=1.2){
  const parts=["Сжатие диапазона 15m: "+(compressionRatio*100).toFixed(0)+"% от предыдущего участка","Две закрытые 15m-свечи удержались ниже поддержки","Объём подтверждает движение: "+volumeRatio.toFixed(1)+"×"];
  add("SHORT","Слом поджатия","Вход подтверждён",compressedBreakDown,true,parts,70+Math.min(12,(1-compressionRatio)*30),.6);
 }
 // 3) Импульсный пробой без проторговки.
 // Не называем импульсом выход из уже сформированной базы у уровня:
 // перед пробоем проверяем 20 закрытых 15m-свечей, не включая две последние.
 const preBreakoutBars=quarter.slice(-22,-2);
 const hadPreBreakoutConsolidation=level=>{
  if(!level||preBreakoutBars.length<12)return false;
  const lower=Number.isFinite(level.zoneLower)?level.zoneLower:level.price;
  const upper=Number.isFinite(level.zoneUpper)?level.zoneUpper:level.price;
  const nearCloses=preBreakoutBars.filter(bar=>Math.abs(bar.c-level.price)/level.price<=.008);
  const zoneInteractions=preBreakoutBars
   .map((bar,index)=>({bar,index}))
   .filter(x=>x.bar.h>=lower&&x.bar.l<=upper);
  const interactionSpan=zoneInteractions.length>=2
   ?zoneInteractions.at(-1).index-zoneInteractions[0].index:0;
  // Несколько закрытий возле уровня и повторные взаимодействия на протяжении
  // нескольких свечей означают, что цена уже проторговывала эту область.
  return nearCloses.length>=4&&zoneInteractions.length>=5&&interactionSpan>=6;
 };
 const impulseBreakUp=resistances.find(x=>
  prev.c<=x.zoneUpper&&last.c>x.zoneUpper&&bullish&&
  body/candleRange>=.65&&volumeRatio>=1.4&&
  !hadPreBreakoutConsolidation(x)
 );
 const impulseBreakDown=supports.find(x=>
  prev.c>=x.zoneLower&&last.c<x.zoneLower&&bearish&&
  body/candleRange>=.65&&volumeRatio>=1.4&&
  !hadPreBreakoutConsolidation(x)
 );
 if(impulseBreakUp)add("LONG","Импульсный пробой без проторговки","Ранний сигнал",impulseBreakUp,true,["Импульсное закрытие выше зоны без предварительной проторговки у уровня","Объём "+volumeRatio.toFixed(1)+"× среднего 15m","Требует отдельного подтверждения"],55);
 if(impulseBreakDown)add("SHORT","Импульсный пробой без проторговки","Ранний сигнал",impulseBreakDown,true,["Импульсное закрытие ниже зоны без предварительной проторговки у уровня","Объём "+volumeRatio.toFixed(1)+"× среднего 15m","Требует отдельного подтверждения"],55);
 // 4) Ретест пробитой зоны: предыдущая свеча уже закрылась за зоной, текущая вернулась к ней и удержала.
 const retestUp=resistances.find(x=>prev.c>x.zoneUpper&&last.l<=x.zoneUpper&&last.c>x.zoneUpper&&bullish);
 const retestDown=supports.find(x=>prev.c<x.zoneLower&&last.h>=x.zoneLower&&last.c<x.zoneLower&&bearish);
 if(retestUp)add("LONG","Ретест пробитого уровня","Вход подтверждён",retestUp,true,["Возврат к бывшему сопротивлению","Цена удержалась выше зоны и закрылась вверх"],76);
 if(retestDown)add("SHORT","Ретест пробитого уровня","Вход подтверждён",retestDown,true,["Возврат к бывшей поддержке","Цена удержалась ниже зоны и закрылась вниз"],76);
 // 5) Ступенчатое продолжение: выраженный импульс -> контролируемый откат -> пробой.
 // Требуем полную последовательность swing-точек, а не просто два соседних экстремума.
 const stairBars=quarter.slice(-48);
 const stairHighs=pivots(stairBars,"h",true,2);
 const stairLows=pivots(stairBars,"l",false,2);
 const lastStairHigh=stairHighs.at(-1),prevStairHigh=stairHighs.at(-2);
 const lastStairLow=stairLows.at(-1),prevStairLow=stairLows.at(-2);
 // SHORT: предыдущий максимум -> обновление минимума импульсом -> более низкий максимум отката -> пробой импульсного минимума.
 if(hourlyDirection==="Нисходящий"&&prevStairHigh&&lastStairHigh&&lastStairHigh.i>prevStairHigh.i){
  const priorLow=stairLows.filter(x=>x.i<prevStairHigh.i).at(-1);
  const impulseLow=stairLows.filter(x=>x.i>prevStairHigh.i&&x.i<lastStairHigh.i).sort((a,b)=>a.v-b.v)[0];
  const lowerHigh=lastStairHigh.v<prevStairHigh.v*.9985;
  const impulseDown=priorLow&&impulseLow&&impulseLow.v<priorLow.v*.9985;
  const impulseSize=impulseLow?(prevStairHigh.v-impulseLow.v)/prevStairHigh.v:0;
  const pullbackBars=impulseLow&&lastStairHigh?lastStairHigh.i-impulseLow.i:0;
  const retracement=impulseLow&&impulseSize>0?(lastStairHigh.v-impulseLow.v)/(prevStairHigh.v-impulseLow.v):0;
  const freshStructure=lastStairHigh.i>=stairBars.length-10;
  const validPullback=pullbackBars>=2&&pullbackBars<=12&&retracement>=.20&&retracement<=.75;
  const breakdown=impulseLow&&prev.c>=impulseLow.v&&last.c<impulseLow.v&&bearish&&closeNearLow;
  if(lowerHigh&&impulseDown&&impulseSize>=.004&&freshStructure&&validPullback&&breakdown){
   add("SHORT","Ступенчатое продолжение тренда","Вход подтверждён",{
    price:impulseLow.v,zoneLower:impulseLow.v,zoneUpper:impulseLow.v,
    validityLevel:impulseLow.v,validityDirection:"below",
    approaches:2,rejections:2
   },true,[
    "Импульс вниз обновил предыдущий локальный минимум",
    "Откат занял "+pullbackBars+" свечи и составил "+(retracement*100).toFixed(0)+"% импульса",
    "Откат завершился более низким максимумом",
    "Закрытие 15m ниже минимума импульса",
    "Часовая структура направлена вниз"
   ],74+(volumeRatio>=1.2?6:0));
  }
 }
 // LONG: предыдущий минимум -> обновление максимума импульсом -> более высокий минимум отката -> пробой импульсного максимума.
 if(hourlyDirection==="Восходящий"&&prevStairLow&&lastStairLow&&lastStairLow.i>prevStairLow.i){
  const priorHigh=stairHighs.filter(x=>x.i<prevStairLow.i).at(-1);
  const impulseHigh=stairHighs.filter(x=>x.i>prevStairLow.i&&x.i<lastStairLow.i).sort((a,b)=>b.v-a.v)[0];
  const higherLow=lastStairLow.v>prevStairLow.v*1.0015;
  const impulseUp=priorHigh&&impulseHigh&&impulseHigh.v>priorHigh.v*1.0015;
  const impulseSize=impulseHigh?(impulseHigh.v-prevStairLow.v)/prevStairLow.v:0;
  const pullbackBars=impulseHigh&&lastStairLow?lastStairLow.i-impulseHigh.i:0;
  const retracement=impulseHigh&&impulseSize>0?(impulseHigh.v-lastStairLow.v)/(impulseHigh.v-prevStairLow.v):0;
  const freshStructure=lastStairLow.i>=stairBars.length-10;
  const validPullback=pullbackBars>=2&&pullbackBars<=12&&retracement>=.20&&retracement<=.75;
  const breakout=impulseHigh&&prev.c<=impulseHigh.v&&last.c>impulseHigh.v&&bullish&&closeNearHigh;
  if(higherLow&&impulseUp&&impulseSize>=.004&&freshStructure&&validPullback&&breakout){
   add("LONG","Ступенчатое продолжение тренда","Вход подтверждён",{
    price:impulseHigh.v,zoneLower:impulseHigh.v,zoneUpper:impulseHigh.v,
    validityLevel:impulseHigh.v,validityDirection:"above",
    approaches:2,rejections:2
   },true,[
    "Импульс вверх обновил предыдущий локальный максимум",
    "Откат занял "+pullbackBars+" свечи и составил "+(retracement*100).toFixed(0)+"% импульса",
    "Откат завершился более высоким минимумом",
    "Закрытие 15m выше максимума импульса",
    "Часовая структура направлена вверх"
   ],74+(volumeRatio>=1.2?6:0));
  }
 }
 // 6) «Забор»: цена находится между сильными поддержкой и сопротивлением — наблюдаем, не выдаём направление без подтверждения.
 if(nearSupport&&nearResistance&&nearSupport.price<last.c&&nearResistance.price>last.c){
  const width=(nearResistance.price-nearSupport.price)/last.c;
  if(width<=.12){
   const upperPressure=last.h>=nearResistance.zoneLower,lowerPressure=last.l<=nearSupport.zoneUpper;
   const side=upperPressure&&bearish?"SHORT":lowerPressure&&bullish?"LONG":null;
   if(side)add(side,"Формация «Забор»","Реакция внутри диапазона",side==="LONG"?nearSupport:nearResistance,true,["Цена между сильными границами диапазона","Направление выбрано по последней реакции у границы"],54);
  }
 }
 // Трендовая 15m — только дополнительное подтверждение к уже найденной формации, не самостоятельный сигнал.
 const trendline=detect15mTrendline(quarter).find(x=>x.near);
 for(const c of candidates){
  if(trendline&&((c.side==="LONG"&&trendline.type==="Восходящая")||(c.side==="SHORT"&&trendline.type==="Нисходящая"))){
   c.score=Math.min(100,c.score+5);c.reason+=" · Совпадение с трендовой 15m";
  }
  if(dailyDirection==="Восходящий"&&c.side==="LONG"||dailyDirection==="Нисходящий"&&c.side==="SHORT"){
   c.score=Math.min(100,c.score+5);c.reason+=" · Совпадение с направлением D";
  }
 }
 // Единый расчёт зон для новых и уже активных карточек.
 const levelContext=buildEntryLevelContext(hourly,daily);
 const {strengthLevels,nearestZones,protectionFor}=levelContext;
 for(const c of candidates){
  const referenceLevel=Number.isFinite(c.level)?c.level:null;
  const matching=referenceLevel==null?null:strengthLevels
   .filter(x=>referenceLevel>=x.zoneLower&&referenceLevel<=x.zoneUpper)
   .sort((a,b)=>(b.touchesD>0?1:0)-(a.touchesD>0?1:0))[0];
  c.levelStrength=matching?(matching.touchesD>0?"Глобальный":"Локальный"):"Не подтверждён";
  c.levelStrengthSource=matching?.source??"Нет совпадения с рассчитанными зонами 1H / D";
  // Рабочий запас хода считаем только по зонам в пределах 100% от входа.
  // Более удалённые уровни остаются в исторических данных, но не становятся целями сопровождения.
  const allCalculatedObstacles=nearestZones(c.side,c.entryPrice);
  const obstacles=allCalculatedObstacles.filter(x=>x.distancePercent<=100);
  const nearestThree=obstacles.slice(0,3);
  c.roomMinPercent=nearestThree.length?nearestThree[0].distancePercent:null;
  c.roomAvgPercent=nearestThree.length?nearestThree.reduce((sum,x)=>sum+x.distancePercent,0)/nearestThree.length:null;
  c.roomMaxPercent=nearestThree.length?nearestThree[nearestThree.length-1].distancePercent:null;
  c.obstacleCount=nearestThree.length;
  // Сохраняем все препятствия, а не только первые три от цены входа:
  // при движении цены часть уровней может оказаться уже пройденной.
  c.obstaclePrices=obstacles.map(x=>({
   price:x.zoneLower===x.zoneUpper?x.price:c.side==="LONG"?x.zoneLower:x.zoneUpper,
   zoneLower:x.zoneLower,zoneUpper:x.zoneUpper,
   source:x.source,touches:x.touches,touches1h:x.touches1h,touchesD:x.touchesD,
   approaches:x.approaches,rejections:x.rejections,
   distancePercent:x.distancePercent,
   hourlyZones:x.hourlyZones||[],dailyZones:x.dailyZones||[]
  }));
  c.protection=protectionFor(c.side,c.entryPrice);
  c.protectionRiskPercent=c.protection?.distancePercent??null;
  // Диагностическая классификация расстояния до найденной защитной зоны.
  // Это не стоп-лосс и не фильтр сигнала: границы пока используются только для наблюдения.
  c.protectionDistanceStatus=c.protectionRiskPercent==null?"Не найден"
   :c.protectionRiskPercent<=5?"Близкий"
   :c.protectionRiskPercent<=25?"Удалённый"
   :"Слишком удалённый";
  // Диагностическое соотношение запаса хода до препятствия к риску до защитного уровня.
  // Не влияет на формирование, направление или оценку сигнала.
  c.roomRiskRatio=c.roomMinPercent!=null&&c.protectionRiskPercent>0
   ?c.roomMinPercent/c.protectionRiskPercent:null;
  c.roomRiskAssessment=c.roomRiskRatio==null?"Недостаточно данных"
   :c.roomRiskRatio>=2?"Запас хода ≥ 2× риска"
   :c.roomRiskRatio>=1?"Запас хода покрывает риск"
   :"Ближайшее препятствие раньше защитного риска";

  // Диагностика контекста и качества подхода. Не участвует в создании сигнала или score.
  const alignedHourly=c.side==="LONG"?c.hourlyDirection==="Восходящий":c.hourlyDirection==="Нисходящий";
  const opposingHourly=c.side==="LONG"?c.hourlyDirection==="Нисходящий":c.hourlyDirection==="Восходящий";
  c.hourlyContextAssessment=alignedHourly?"1H поддерживает направление"
   :opposingHourly?"1H направлен против входа":"1H боковой / нейтральный";
  const matchingTrendline=trendlines.find(x=>x.near&&
   ((c.side==="LONG"&&x.type==="Восходящая")||(c.side==="SHORT"&&x.type==="Нисходящая")));
  const recent15m=quarter.slice(-4);
  const recentMove=recent15m.length>=2
   ?(recent15m[recent15m.length-1].c-recent15m[0].o)/Math.max(recent15m[0].o,1e-12)*100:0;
  const directionalMove=c.side==="LONG"?recentMove:-recentMove;
  const avg15mRange=quarter.slice(-21,-1).reduce((sum,x)=>sum+x.h-x.l,0)/20;
  const lastRange=last.h-last.l;
  const lastBodyRatio=lastRange>0?Math.abs(last.c-last.o)/lastRange:0;
  const impulseNow=avg15mRange>0&&lastRange>=avg15mRange*2.5&&volumeRatio>=1.2&&lastBodyRatio>=.6;
  const distanceFromLevel=Number.isFinite(c.level)&&c.level>0
   ?Math.abs(c.entryPrice-c.level)/c.level*100:null;
  c.approachAssessment=matchingTrendline
   ?"Подход к "+(matchingTrendline.type==="Восходящая"?"восходящей":"нисходящей")+" трендовой 15m"
   :impulseNow?"Импульсное движение 15m"
   :distanceFromLevel!=null&&distanceFromLevel>.6&&directionalMove>.8
    ?"Возможен поздний вход: цена уже прошла "+distanceFromLevel.toFixed(2)+"% от уровня"
    :"Подход к уровню / рабочей области";
  c.entryManipulation=detectManipulatedEntry(c.side,c.side==="LONG"?supports:resistances,hourly,c.entryPrice);
  // Сценарий и качество текущей точки — разные оценки.
  // Поздний вход не отменяет формацию, но снижает пригодность текущей цены.
  c.scenarioScore=c.score;
  c.entryQualityPenalty=c.approachAssessment.startsWith("Возможен поздний вход")?15:0;
  if(c.entryQualityPenalty){
   c.score=Math.max(0,c.score-c.entryQualityPenalty);
   c.entryQualityReason="Сценарий сформирован, но цена уже ушла от уровня; качество текущей точки снижено.";
  }else c.entryQualityReason="Существенного удаления от рабочего уровня по текущей проверке не выявлено.";

  const zoneLower=Number.isFinite(c.levelLower)?c.levelLower:c.level;
  const zoneUpper=Number.isFinite(c.levelUpper)?c.levelUpper:c.level;
  const levelEvidence=matching?{
   matched:true,
   strength:c.levelStrength,
   source:matching.source,
   approaches:matching.approaches,
   rejections:matching.rejections,
   touches:matching.touches,
   touches1h:matching.touches1h,
   touchesD:matching.touchesD,
   activity1h:matching.activity1h,
   activityD:matching.activityD,
   invalidated:matching.invalidated
  }:{
   matched:false,strength:"Не подтверждена",
   source:c.levelStrengthSource,
   approaches:0,rejections:0,touches:0,touches1h:0,touchesD:0,
   activity1h:null,activityD:null,invalidated:false
  };
  c.levelEvidence=levelEvidence;
  const falseBreak=analyzeFalseBreakContext1H(hourly,c.level,c.side,zoneLower,zoneUpper,hourlyTrendlines,levelEvidence,c.time);
  falseBreak.breakoutDetected=(falseBreak.barsOutside||0)>0||falseBreak.state==="false";
  falseBreak.returnDetected=falseBreak.state==="false"||falseBreak.state==="return_pending";
  falseBreak.recoveryDetected=false;
  c.falseBreak= falseBreak;
  c.falseBreakAssessment=falseBreak.label+": "+falseBreak.detail;
  c.diagnosticText="1H: "+c.hourlyContextAssessment+" · Подход: "+c.approachAssessment+" · "+c.falseBreakAssessment;
  // Объяснение сигнала: отдельно фиксируем аргументы за и против, не скрывая конфликт контекстов.
  c.btcCorrelation=calculateBtcCorrelation(symbol,base);
  const positives=[],conflicts=[],watch=[];
  c.methodology=analyzeFormationMethodology({
   hourly,quarter,dailyDirection,hourlyDirection,side:c.side,entryPrice:c.entryPrice,
   level:c.level,levelLower:c.levelLower,levelUpper:c.levelUpper,
   levels:[...supports.map(x=>({...x,kind:"Поддержка"})),...resistances.map(x=>({...x,kind:"Сопротивление"}))],trendlines,hourlyTrendlines
  });
  positives.push(...(c.methodology.reasons||[]));
  conflicts.push(...(c.methodology.contradictions||[]));
  if(c.levelApproaches>=2)positives.push("Многократный подход к уровню: "+c.levelApproaches);
  if(c.levelRejections>0)positives.push("Есть реакции от уровня: "+c.levelRejections);
  if(levelStrengthText(c.levelStrength,c.levelStrengthSource))positives.push(levelStrengthText(c.levelStrength,c.levelStrengthSource));
  if(c.hourlyContextAssessment==="1H поддерживает направление")positives.push("Часовой контекст совпадает с направлением");
  if(c.hourlyContextAssessment==="1H направлен против входа")conflicts.push("Часовой контекст направлен против входа");
  if(c.dailyDirection===(c.side==="LONG"?"Нисходящий":"Восходящий"))conflicts.push("Дневная структура направлена против входа");
  else if(c.dailyDirection===(c.side==="LONG"?"Восходящий":"Нисходящий"))positives.push("Дневная структура поддерживает направление");
  const btcAgainst=c.btcCorrelation?.label?.startsWith("Против BTC");
  const btcWith=c.btcCorrelation?.label?.startsWith("Вместе с BTC");
  if(btcWith)positives.push("Движение актива согласуется с BTC");
  if(btcAgainst)watch.push("Возможная временная раскорреляция с BTC: самостоятельное движение актива может продолжиться, но важно наблюдать, не начнёт ли он снова следовать за BTC");
  if(c.falseBreak?.state==="false")conflicts.push("Обнаружен возврат за пробитую границу — признаки ложного пробоя");
  else if(c.falseBreak?.state==="return_pending")watch.push("После пробоя был возврат; повторное закрепление ещё не подтверждено");
  else if(c.falseBreak?.state==="held")positives.push("Пробой пока удерживается");
  if(c.approachAssessment?.startsWith("Возможен поздний вход"))conflicts.push(c.approachAssessment);
  // Дистанция до препятствий показывается в блоке запаса хода; не дублируем её в объяснении.
  if(c.levelApproaches<2)watch.push("Недостаточно подтверждённых отдельных подходов к уровню");
  if(!c.levelStrength||c.levelStrength==="Не определён"||c.levelStrength==="Не подтверждён")
   watch.push("Классификация силы уровня не подтверждена: нет совпадения с рассчитанной зоной 1H / D");
  if(c.entryQualityPenalty>0)conflicts.push("Качество текущей точки снижено: "+c.entryQualityReason);
  if(c.entryManipulation?.state==="candidate")watch.push("Возможна манипуляция точкой входа: цена остановилась до сильной зоны; проверить BTC и реакцию на проторговку");
   c.methodology=analyzeFormationMethodology({
   hourly,quarter,dailyDirection,hourlyDirection,side:c.side,
   entryPrice:c.entryPrice,level:c.level,levelLower:c.levelLower,levelUpper:c.levelUpper,
   levels:[...supports.map(x=>({...x,kind:"Поддержка"})),...resistances.map(x=>({...x,kind:"Сопротивление"}))],
   trendlines,hourlyTrendlines
  });
  positives.push(...(c.methodology.reasons||[]));
  conflicts.push(...(c.methodology.contradictions||[]));
  c.methodologyText="Методика: "+c.methodology.state+" · Фаза: "+c.methodology.phase+" · Оценка контекста: "+c.methodology.quality+"/100";
 c.explanation={
   positives,conflicts,watch,
   methodology:c.methodology,
   manipulation:c.entryManipulation,
   phase:describeCurrentPhase(c,hourly,quarter),
   btc:c.btcCorrelation,
   scenarioScore:c.scenarioScore??c.score,
   entryQualityScore:c.score,
   entryQualityReason:c.entryQualityReason
  };

 }
 if(!candidates.length)return null;
 candidates.sort((a,b)=>b.score-a.score);
 const best=candidates[0];
 // Не подменяем более сильный противоположный сигнал: при близких оценках отмечаем конфликт.
 const opposite=candidates.find(x=>x.side!==best.side&&best.score-x.score<8);
 if(opposite){best.reason+=" · Есть конкурирующий сигнал "+opposite.side+" ("+opposite.formation+")";}
 return best;
}

/*
 * Методический диагностический слой CryptoChart.
 * Не создаёт торговый сигнал и не меняет действующие условия evaluateEntrySetup().
 * Рассматривает только закрытые свечи и не использует будущие данные.
 */
function analyzeFormationMethodology({hourly,quarter,dailyDirection,hourlyDirection,side,entryPrice,level,levelLower,levelUpper,levels,trendlines,hourlyTrendlines}){
 const h=(hourly||[]).filter(x=>x.closed),q=(quarter||[]).filter(x=>x.closed);
 const latest=q.at(-1);
 if(h.length<12||q.length<8||!latest)return {state:"Недостаточно данных",confirmed:false,quality:0,reasons:[],contradictions:["Недостаточно закрытых свечей для методической оценки."],phase:"Не определена",falseBreak:{state:"none"}};
 const isLong=side==="LONG",reference=Number(entryPrice)||latest.c;
 const ahead=(levels||[]).filter(x=>Number.isFinite(x.price)&&x.price>0&&(isLong?x.price>reference:x.price<reference)).sort((a,b)=>Math.abs(a.price-reference)-Math.abs(b.price-reference));
 const nearest=ahead[0]||null;
 const crossed=(levels||[]).filter(x=>Number.isFinite(x.price)&&x.price>0&&(isLong?x.price<reference:x.price>reference)).sort((a,b)=>Math.abs(a.price-reference)-Math.abs(b.price-reference));
 const roomPercent=nearest?Math.abs(nearest.price-reference)/reference*100:null;
 const inZone=(levels||[]).some(x=>Number.isFinite(x.zoneLower)&&Number.isFinite(x.zoneUpper)&&reference>=x.zoneLower&&reference<=x.zoneUpper);
 const trendAligned=(trendlines||[]).some(x=>x.type===(isLong?"Восходящая":"Нисходящая")&&x.near);
 const trendOpposed=(trendlines||[]).some(x=>x.type===(isLong?"Нисходящая":"Восходящая")&&x.near);
 const sameHourly=hourlyDirection===(isLong?"Восходящий":"Нисходящий");
 const sameDaily=dailyDirection===(isLong?"Восходящий":"Нисходящий");
 const reasons=[],contradictions=[];
 if(inZone)reasons.push("Цена находится в рабочей зоне уровня.");
 if(trendAligned)reasons.push("Есть близкая трендовая 15m по направлению сценария.");
 if(sameHourly)reasons.push("Часовая структура направлена в сторону сценария.");
 if(sameDaily)reasons.push("Дневной контекст совпадает с направлением сценария.");
 if(nearest)reasons.push("Ближайшее препятствие: "+nearest.kind+" "+price(nearest.price)+" ("+roomPercent.toFixed(2)+"%).");
 else reasons.push("Ближайшее препятствие по доступным уровням не определено.");
 if(trendOpposed)contradictions.push("Ближайшая трендовая 15m направлена против сценария.");
 if(hourlyDirection===(isLong?"Нисходящий":"Восходящий"))contradictions.push("Часовой контекст направлен против сценария.");
 if(dailyDirection===(isLong?"Нисходящий":"Восходящий"))contradictions.push("Дневная структура направлена против сценария (контекст, не самостоятельный запрет).");
 if(nearest&&roomPercent<1)contradictions.push("До ближайшего сильного препятствия менее 1% — ограниченный запас хода.");
 // Та же единая часовая проверка, что используется в карточке.
 const boundaryPrice=Number.isFinite(level)?level:null;
 const falseBreak=analyzeFalseBreakContext1H(h,boundaryPrice,side,levelLower,levelUpper,hourlyTrendlines,null,latest.t);
 // Фаза — характеристика последних закрытых 15m свечей, не самостоятельный сигнал.
 const recent=q.slice(-8),avgRange=recent.slice(0,-1).reduce((s,x)=>s+x.h-x.l,0)/Math.max(1,recent.length-1);
 const lastRange=latest.h-latest.l;
 let phase="Переход / не определена";
 if(avgRange>0&&lastRange>=avgRange*2.2)phase="Импульс";
 else if(recent.length>=5){
  const w=recent.slice(-5),width=(Math.max(...w.map(x=>x.h))-Math.min(...w.map(x=>x.l)))/reference;
  const drift=Math.abs(w.at(-1).c-w[0].o)/reference;
  if(width<=.025&&drift<=.012)phase="Проторговка / возможная полочка";
  else if(w.at(-1).c>w[0].o&&w.at(-1).c>w[1].c)phase="Восходящее движение";
  else if(w.at(-1).c<w[0].o&&w.at(-1).c<w[1].c)phase="Нисходящее движение";
 }
 if(falseBreak.state==="false")contradictions.push(falseBreak.label+": "+falseBreak.detail);
 if(falseBreak.state==="return_pending")contradictions.push(falseBreak.detail);
 if(falseBreak.state==="held")contradictions.push(falseBreak.detail);
 if(falseBreak.state==="level_invalid")contradictions.push(falseBreak.detail);
 const alignment=(sameHourly?1:0)+(sameDaily?1:0)+(trendAligned?1:0);
 const quality=Math.max(0,Math.min(100,35+alignment*12+(inZone?10:0)+(nearest&&roomPercent>=2?8:0)-(trendOpposed?10:0)-(falseBreak.state==="false"?25:0)));
 const methodologyState=falseBreak.state==="false"?"Обнаружен ложный пробой"
  :falseBreak.state==="level_invalid"?"Уровень утратил актуальность"
  :falseBreak.state==="held"||falseBreak.state==="return_pending"?"Ожидание разрешения пробоя"
  :alignment>=2?"Методически согласованный контекст":"Наблюдение";
 return {state:methodologyState,confirmed:false,quality,reasons,contradictions,phase,falseBreak,roomPercent,nearestObstacle:nearest?{price:nearest.price,kind:nearest.kind}:null,updatedAt:latest.t+3600000};
}
function assessEntryFreshness(setup,currentPrice){
 const entry=Number(setup?.entryPrice),current=Number(currentPrice);
 if(!(entry>0&&current>0))return {status:"active",label:"Наблюдение продолжается",passed:[],testing:[]};
 const isLong=setup.side==="LONG";
 const movePercent=(isLong?current-entry:entry-current)/entry*100;
 const zones=(setup.obstaclePrices||[]).filter(x=>Number.isFinite(x.zoneLower)&&Number.isFinite(x.zoneUpper));
 const passed=zones.filter(x=>isLong?x.zoneUpper<current:x.zoneLower>current);
 const testing=zones.filter(x=>current>=x.zoneLower&&current<=x.zoneUpper);
 if(movePercent>0&&passed.length){
  return {status:"moved",label:"Точка входа устарела · цена прошла сильную зону",passed,testing,movePercent};
 }
 if(movePercent>0&&testing.length){
  return {status:"testing",label:"Цена тестирует ближайшую сильную зону",passed,testing,movePercent};
 }
 return {status:"active",label:movePercent<0?"Цена движется против сценария":"Наблюдение продолжается",passed,testing,movePercent};
}
function analyzeEntryManagement(setup){
 const entry=Number(setup.entryPrice),current=Number(setup.currentPrice);
 if(!(entry>0&&current>0))return {summary:"недостаточно данных о текущей цене",detail:"Сопровождение не рассчитывается без актуальной цены."};
 const isLong=setup.side==="LONG";
 const move=(isLong?(current-entry):(entry-current))/entry*100;
 const fb=setup.falseBreak||null;
 const progress=setup.progress||{};
 const all=(setup.obstaclePrices||[]).filter(x=>Number.isFinite(x.zoneLower)&&Number.isFinite(x.zoneUpper));
 const ahead=all.filter(x=>isLong?x.zoneLower>current:x.zoneUpper<current)
  .map(x=>({...x,distancePercent:Math.abs(((isLong?x.zoneLower:x.zoneUpper)-current)/current*100)}))
  .sort((a,b)=>a.distancePercent-b.distancePercent);
 // Уровни на расстоянии более 100% считаем историческими ориентирами, а не ближайшими рабочими препятствиями.
 const practical=ahead.filter(x=>x.distancePercent<=100);
 const nearest=practical[0]||null;
 const distant=null;
 const passed=all.filter(x=>isLong?x.zoneUpper<current:x.zoneLower>current);
 const parts=[];
 if(move>0)parts.push("цена в направлении сценария на "+move.toFixed(2)+"% от цены формирования");
 else if(move<0)parts.push("цена против направления сценария на "+Math.abs(move).toFixed(2)+"%");
 else parts.push("цена около уровня формирования");
 if(nearest)parts.push("ближайшая рабочая зона "+nearest.source+" на расстоянии "+nearest.distancePercent.toFixed(2)+"%");
 else parts.push("рабочее препятствие в пределах 100% впереди не найдено");
 if(passed.length)parts.push("пройдено сильных зон: "+passed.length);
 let summary;
 if(setup.invalidated||setup.entryStatus==="invalidated"){
  summary="структура сценария нарушена; сопровождение прекращается";
 }else if(fb?.state==="false"){
  summary="пробой вернулся за уровень; признаки ложного пробоя, сценарий требует пересмотра";
 }else if(fb?.state==="return_pending"){
  summary="после пробоя был возврат; повторное закрепление не подтверждено";
 }else if(fb?.state==="recovered"){
  summary="после возврата пробой восстановлен; проверить удержание за границей";
 }else if(nearest&&nearest.distancePercent<=.5){
  summary="цена подошла к ближайшему препятствию; оценить дальнейшую реакцию и план фиксации";
 }else if(move>0&&progress.mfePercent>0){
  summary="движение в сторону сценария сохраняется; сопровождать по новым подтверждённым структурам";
 }else if(move>0&&passed.length){
  summary="цена прошла "+passed.length+" сильн"+(passed.length===1?"ую зону":"ые зоны")+" в направлении сценария; исходная точка входа устарела, не догонять движение";
 }else if(move<0){
  summary="цена движется против сценария; проверить сохранность исходного уровня и подтверждение пробоя";
 }else{
  summary="наблюдать развитие движения и подтверждение структуры";
 }
 const detail=parts.join("; ")+". "+
  (fb?.state==="return_pending"?"Повторное закрепление после возврата пока не подтверждено. ":"")+
  "Перенос защитного ориентира можно рассматривать только после формирования новой подтверждённой зоны. Частичная фиксация и сохранение остатка позиции — по заранее заданному плану; автоматических действий нет. Плановое добавление рассматривать только после нового подтверждения у сильного уровня, не для усреднения убыточной позиции.";
 return {summary,detail,movePercent:move,nearestObstacle:nearest?{price:nearest.price,source:nearest.source,distancePercent:nearest.distancePercent}:null,distantHistoricalObstacle:distant?{price:distant.price,source:distant.source,distancePercent:distant.distancePercent}:null,passedObstacles:passed.length};
}
function updateEntryProgress(setup,closed15m){
 const bars=closed15m.filter(x=>x.t+900000>setup.time);
 const entry=Number(setup.entryPrice);
 if(!Number.isFinite(entry)||entry<=0)return;
 const isLong=setup.side==="LONG";
 let maxFavorable=0,maxAdverse=0,firstRetest=null,retestHeld=false;
 const lower=Number.isFinite(setup.levelLower)?setup.levelLower:Number(setup.level??entry);
 const upper=Number.isFinite(setup.levelUpper)?setup.levelUpper:Number(setup.level??entry);
 for(let i=0;i<bars.length;i++){
  const bar=bars[i];
  const favorable=isLong?(bar.h-entry)/entry*100:(entry-bar.l)/entry*100;
  const adverse=isLong?(entry-bar.l)/entry*100:(bar.h-entry)/entry*100;
  maxFavorable=Math.max(maxFavorable,favorable);
  maxAdverse=Math.max(maxAdverse,adverse);
  const touched=bar.l<=upper&&bar.h>=lower;
  if(firstRetest==null&&touched)firstRetest=i;
  if(firstRetest!=null&&i>firstRetest){
   const held=isLong?bar.c>upper:bar.c<lower;
   if(held)retestHeld=true;
  }
 }
 const retestStatus=setup.invalidated?"Сценарий нарушен по уровню"
  :firstRetest==null?"Ожидание ретеста"
  :retestHeld?"Ретест удержан":"Тест уровня";
 setup.progress={
  bars:bars.length,
  maePercent:Math.max(0,maxAdverse),
  mfePercent:Math.max(0,maxFavorable),
  firstRetestTime:firstRetest==null?null:bars[firstRetest].t,
  minutesToRetest:firstRetest==null?null:Math.max(0,Math.round((bars[firstRetest].t+900000-setup.time)/60000)),
  retestStatus
 };
}
function renderEntrySetups(){
 const body=$("entriesBody");if(!body)return;
 const rows=[...entrySetups.values()].filter(x=>!x.invalidated&&x.entryStatus!=="invalidated").sort((a,b)=>b.score-a.score||b.time-a.time);
 $("entriesCount").textContent="Точек: "+rows.length+" · LONG: "+rows.filter(x=>x.side==="LONG").length+" · SHORT: "+rows.filter(x=>x.side==="SHORT").length;
 $("entriesStatus").textContent="Пересчёт по закрытым свечам · "+new Date().toLocaleTimeString("ru-RU");
 body.innerHTML="";
 if(!rows.length){body.innerHTML='<tr><td colspan="12" class="volume-empty">Подтверждённых точек входа пока нет. Сканер продолжает наблюдение.</td></tr>';return;}
 for(const s of rows){
  const tr=document.createElement("tr");
  const hasFreshness=Number.isFinite(s.currentPrice)&&Number.isFinite(s.entryDeviationPercent);
  const fbState=s.falseBreak?.state;
  const historicalConfirmationTime=Number.isFinite(s.falseBreak?.confirmationTime)?s.falseBreak.confirmationTime:Date.parse(s.falseBreak?.confirmationEndTime||"");
  const fbHistorical=fbState==="false"&&Number.isFinite(historicalConfirmationTime)&&Number.isFinite(s.time)&&historicalConfirmationTime<s.time;
  const returnedWithoutRecovery=!!s.falseBreak?.returnDetected&&!s.falseBreak?.recoveryDetected;
  const statusLabel=s.invalidated?"СЦЕНАРИЙ НАРУШЕН ПО УРОВНЮ"
   :s.entryStatus==="moved"?"ТОЧКА ВХОДА УСТАРЕЛА · цена прошла сильную зону"
   :s.entryStatus==="testing"?"Цена тестирует сильную зону · оценить реакцию"
   :fbHistorical?"Исторический ложный пробой · не влияет на текущий сценарий"
   :(fbState==="return_pending"||returnedWithoutRecovery)?"Возврат за уровень · закрепление не подтверждено"
   :fbState==="false"?"ЛОЖНЫЙ ПРОБОЙ · сценарий пересмотреть"
   :fbState==="recovered"?"Пробой восстановлен · проверить удержание"
   :(s.progress?.retestStatus||"Ожидание ретеста");
  const stageLabel=s.stage+" · "+statusLabel;
  const ageMinutes=Math.max(0,Math.floor((Date.now()-s.time)/60000));
  const progress=s.progress;
  const progressText=progress
   ?" · Наблюдение: "+progress.bars+" закрытых 15m · MAE "+progress.maePercent.toFixed(2)+"% · MFE "+progress.mfePercent.toFixed(2)+"%"+(progress.minutesToRetest!=null?" · до ретеста "+progress.minutesToRetest+" мин.":"")
   :"";
  const reason=s.reason+(hasFreshness?" · Текущая цена: "+price(s.currentPrice)+" · Отклонение: "+s.entryDeviationPercent.toFixed(2)+"%":"")+(s.diagnosticText?" · "+s.diagnosticText:"")+" · Контроль завершения: смена тренда по часовому графику (1H)"+progressText+" · Сигналу: "+ageMinutes+" мин.";
  const currentReference=Number.isFinite(s.currentPrice)?s.currentPrice:s.entryPrice;
  const classifyObstacle=x=>{
   if(!Number.isFinite(currentReference)||currentReference<=0)return "unknown";
   if(currentReference>=x.zoneLower&&currentReference<=x.zoneUpper)return "testing";
   if(s.side==="LONG")return x.zoneLower>currentReference?"ahead":"passed";
   return x.zoneUpper<currentReference?"ahead":"passed";
  };
  const allObstacles=(s.obstaclePrices||[]).filter(x=>{
   const boundary=s.side==="LONG"?x.zoneLower:x.zoneUpper;
   const fromCurrent=Number.isFinite(boundary)&&Number.isFinite(currentReference)&&currentReference>0
    ?Math.abs(boundary-currentReference)/currentReference*100:Infinity;
   const fromEntry=Number.isFinite(boundary)&&Number.isFinite(s.entryPrice)&&s.entryPrice>0
    ?Math.abs(boundary-s.entryPrice)/s.entryPrice*100:Infinity;
   return fromCurrent<=100&&fromEntry<=100;
  });
  const ahead=allObstacles.filter(x=>classifyObstacle(x)==="ahead")
   .sort((a,b)=>s.side==="LONG"?a.zoneLower-b.zoneLower:b.zoneUpper-a.zoneUpper);
  const passed=allObstacles.filter(x=>classifyObstacle(x)==="passed");
  const testing=allObstacles.filter(x=>classifyObstacle(x)==="testing");
  const nearestObstacle=ahead[0]||null;
  const aheadThree=ahead.slice(0,3);
  const obstacleText=aheadThree.map(x=>price(x.price)+" ("+Math.abs((x.price-currentReference)/currentReference*100).toFixed(2)+"%, "+x.source+")").join(" / ");
  const currentRoomPercent=nearestObstacle&&currentReference>0
   ?(s.side==="LONG"?(nearestObstacle.zoneLower-currentReference):(currentReference-nearestObstacle.zoneUpper))/currentReference*100:null;
  const signedPercent=value=>(value>0?"+":"")+value.toFixed(2)+"%";
  const currentRoomText=nearestObstacle&&currentRoomPercent!=null
   ?" · Ближайшее впереди: "+price(nearestObstacle.price)+" · расстояние сейчас: "+signedPercent(currentRoomPercent)
   :"";
  const obstacleStatus=(passed.length?" · Пройдено: "+passed.length:"")+(testing.length?" · Тестируется: "+testing.length:"")+(ahead.length?" · Впереди: "+ahead.length:" · Препятствий впереди нет");
  const room=ahead.length
   ?"От входа: мин. "+Math.min(...ahead.map(x=>Math.abs((s.side==="LONG"?x.zoneLower:x.zoneUpper)-s.entryPrice)/s.entryPrice*100)).toFixed(2)+"% · сейчас"+currentRoomText+" · "+obstacleStatus+(obstacleText?" · "+obstacleText:"")
   :"Рабочее препятствие в пределах 100% не найдено · "+obstacleStatus;
  const roomRisk=ahead.length&&s.protectionRiskPercent>0
   ?(" · "+(Math.min(...ahead.map(x=>Math.abs((s.side==="LONG"?x.zoneLower:x.zoneUpper)-s.entryPrice)/s.entryPrice*100))/s.protectionRiskPercent>=2?"Запас хода ≥ 2× риска":Math.min(...ahead.map(x=>Math.abs((s.side==="LONG"?x.zoneLower:x.zoneUpper)-s.entryPrice)/s.entryPrice*100))/s.protectionRiskPercent>=1?"Запас хода покрывает риск":"Ближайшее препятствие раньше защитного риска")+" · ход/риск "+(Math.min(...ahead.map(x=>Math.abs((s.side==="LONG"?x.zoneLower:x.zoneUpper)-s.entryPrice)/s.entryPrice*100))/s.protectionRiskPercent).toFixed(2)+"×")
   :"";
  const protectionQuality=s.protection
   ?" · "+(s.protection.quality||"Качество зоны не определено")+" · подходы "+(s.protection.approaches||0)+", реакции "+(s.protection.rejections||0)
   +(Number.isFinite(s.protection.lastApproachHoursAgo)?" · последний подход "+s.protection.lastApproachHoursAgo+" ч. назад":"")
   :"";
  const risk=s.protection&&Number.isFinite(s.protection.price)&&Number.isFinite(s.protectionRiskPercent)
   ?s.protectionRiskPercent.toFixed(2)+"% · "+price(s.protection.price)+" ("+s.protection.source+") · "+s.protectionDistanceStatus+protectionQuality+roomRisk
   :"Защитный уровень пока не рассчитан";
  const scoreText=Number.isFinite(s.scenarioScore)&&s.entryQualityPenalty>0
   ?s.score+"/100 · сценарий "+s.scenarioScore+"/100"
   :s.score+"/100";
  const vals=[s.symbol,s.side,stageLabel,s.formation,s.dailyDirection,s.hourlyDirection,s.entryPrice?price(s.entryPrice):"—",s.levelStrength+" ("+s.levelStrengthSource+")",room,risk,scoreText,reason];
  const labels=["Актив","Направление","Стадия","Формация","Контекст D","Контекст 1H","Цена входа","Сила уровня","Запас хода","Риск до защиты","Оценка","Подтверждение"];
  const main=document.createElement("td");main.className="entry-main";main.colSpan=12;
  const fields=document.createElement("div");fields.className="entry-main-grid";
  vals.slice(0,11).forEach((v,i)=>{
   const item=document.createElement("div");item.className="entry-field";
   if(i===1)item.classList.add(s.side==="LONG"?"entry-long":"entry-short");
   if(i===2)item.classList.add((s.entryStatus==="invalidated"||s.entryStatus==="against"||s.entryStatus==="moved")?"entry-stage-prep":"entry-stage-watch");
   if(i===8){const details=(s.obstaclePrices||[]).map((x,n)=>{const parts=[(n+1)+". "+x.source+" ["+price(x.zoneLower)+"–"+price(x.zoneUpper)+"]","касания 1H: "+x.touches1h,"касания D: "+x.touchesD];for(const z of [...(x.hourlyZones||[]).map(y=>({...y,tf:"1H"})),...(x.dailyZones||[]).map(y=>({...y,tf:"D"}))])parts.push(z.tf+" "+price(z.lower)+"–"+price(z.upper)+" ("+z.touches+" кас.)");return parts.join(" · ");}).join("\\n");item.title="Состав уровней (подсказка):\\n"+(details||"Нет данных о составляющих зонах");}
   if(i===10&&s.score>=75)item.classList.add("entry-score-high");
   const label=document.createElement("div");label.className="entry-field-label";label.textContent=labels[i];
   const value=document.createElement("div");value.className="entry-field-value";value.textContent=v;
   item.append(label,value);fields.appendChild(item);
  });
  main.appendChild(fields);
  const details=document.createElement("div");details.className="entry-details";
  const detailsLabel=document.createElement("div");detailsLabel.className="entry-field-label";detailsLabel.textContent="Подтверждение и детали";
  const detailsText=document.createElement("div");detailsText.className="entry-details-text";detailsText.textContent=reason;
  const methodology=s.explanation?.methodology||s.methodology;
  if(methodology){
   const meta=document.createElement("div");meta.className="entry-field-label";
   meta.textContent="Методика: "+methodology.state+" · Фаза: "+methodology.phase+" · "+methodology.quality+"/100";
   details.appendChild(meta);
   for(const [headingText,items] of [["Поддерживает",methodology.reasons],["Требует внимания",methodology.contradictions]]){
    if(!Array.isArray(items)||!items.length)continue;
    const heading=document.createElement("div");heading.className="entry-field-label";heading.style.marginTop="5px";heading.textContent=headingText;details.appendChild(heading);
    const list=document.createElement("ul");list.style.margin="2px 0 4px 18px";
    for(const itemText of items){const li=document.createElement("li");li.textContent=itemText;list.appendChild(li);}
    details.appendChild(list);
   }
   if(methodology.nearestObstacle){const obstacle=document.createElement("div");obstacle.textContent="Ближайшее препятствие: "+methodology.nearestObstacle.kind+" "+price(methodology.nearestObstacle.price)+(Number.isFinite(methodology.roomPercent)?" · запас хода "+methodology.roomPercent.toFixed(2)+"%":"");details.appendChild(obstacle);}
   if(methodology.falseBreak&&methodology.falseBreak.state!=="none"){const fb=document.createElement("div");fb.textContent="Проверка пробоя: "+methodology.falseBreak.state+" · "+(Number.isFinite(methodology.falseBreak.level)?price(methodology.falseBreak.level):"—");details.appendChild(fb);}
  }
  if(s.methodologyText)detailsText.textContent += " · "+s.methodologyText;

  details.append(detailsLabel,detailsText);main.appendChild(details);
  const extraDetails=document.createElement("div");extraDetails.className="entry-extra-details";
  const extraKey=[s.symbol,s.side].join("|");
  const extraToggle=document.createElement("button");extraToggle.type="button";extraToggle.className="entry-extra-toggle";
  const extraContent=document.createElement("div");extraContent.className="entry-extra-content";
  extraDetails.append(extraToggle,extraContent);
  const syncExtraState=()=>{const open=expandedEntryDetails.has(extraKey);extraContent.hidden=!open;extraToggle.textContent=(open?"− ":"＋ ")+"Подробный анализ · фазы · контрольные зоны";};
  syncExtraState();
  extraToggle.addEventListener("click",event=>{event.preventDefault();event.stopPropagation();if(expandedEntryDetails.has(extraKey))expandedEntryDetails.delete(extraKey);else expandedEntryDetails.add(extraKey);syncExtraState();});
  const explanation=s.explanation||{};
  const fb=s.falseBreak||{breakoutDetected:false,returnDetected:false,recoveryDetected:false,state:"waiting",label:"Ожидание проверки",detail:"Для проверки используются закрытые часовые свечи. Ожидается обновление истории актива."};
  // Историчность уже определена выше и также используется в стадии карточки.
  const explanationBox=document.createElement("div");explanationBox.className="entry-explanation";
  const explanationTitle=document.createElement("div");explanationTitle.className="entry-field-label";explanationTitle.textContent="Почему точка заслуживает внимания";
  explanationBox.appendChild(explanationTitle);
  const addExplanationGroup=(title,items,kind)=>{
   if(!Array.isArray(items)||!items.length)return;
   const group=document.createElement("div");group.className="entry-explanation-group "+kind;
   const heading=document.createElement("strong");heading.textContent=title;group.appendChild(heading);
   const list=document.createElement("ul");
   for(const value of items){const li=document.createElement("li");li.textContent=value;list.appendChild(li);}
   group.appendChild(list);explanationBox.appendChild(group);
  };
  if(explanation.phase){
   const phase=document.createElement("div");phase.className="entry-explanation-phase";
   phase.textContent="Фаза движения: "+explanation.phase;explanationBox.appendChild(phase);
  }
  if(explanation.manipulation&&explanation.manipulation.state!=="none"){
   const manipulation=document.createElement("div");
   manipulation.className="entry-explanation-phase";
   manipulation.textContent="Манипуляция точкой входа: "+explanation.manipulation.label+
    (Number.isFinite(explanation.manipulation.distancePercent)?" · до сильной зоны "+explanation.manipulation.distancePercent.toFixed(2)+"%":"")+
    ". "+explanation.manipulation.detail;
   explanationBox.appendChild(manipulation);
  }
  if(s.entryManagement){
   const management=document.createElement("div");
   management.className="entry-explanation-phase";
   management.textContent="Сопровождение сценария: "+s.entryManagement.summary;
   explanationBox.appendChild(management);
   const managementDetail=document.createElement("div");
   managementDetail.className="entry-explanation-phase";
   managementDetail.textContent=s.entryManagement.detail;
   explanationBox.appendChild(managementDetail);
  }
  addExplanationGroup("Факторы в пользу сценария",explanation.positives,"is-positive");
  const visibleConflicts=fbHistorical
   ?(explanation.conflicts||[]).filter(x=>!/ложный пробой|возврат за пробитую границу/i.test(String(x)))
   :explanation.conflicts;
  addExplanationGroup("Что противоречит входу",visibleConflicts,"is-conflict");
  const cleanWatch=(explanation.watch||[]).filter(x=>!/^Расстояние от цены формирования до ближайшего препятствия:/.test(String(x))&&!/^Ближайшее препятствие не найдено среди рассчитанных зон/.test(String(x)));
  addExplanationGroup("Что ещё нужно наблюдать",cleanWatch,"is-watch");
  if(explanationBox.children.length>1)extraContent.appendChild(explanationBox);
  tr.appendChild(main);
  {
   const diagnostic=document.createElement("td");diagnostic.className="entry-diagnostics";
   const panel=document.createElement("div");panel.className="false-break-panel";
   const heading=document.createElement("div");heading.className="false-break-heading";heading.textContent="ПРОВЕРКА ЛОЖНОГО ПРОБОЯ · 1H";panel.appendChild(heading);
   const state=document.createElement("div");state.className="false-break-state "+(fbHistorical?"state-historical":"state-"+fb.state);state.textContent=fbHistorical?"Ложный пробой подтверждён ранее · исторический":fb.label;panel.appendChild(state);
   const steps=document.createElement("div");steps.className="false-break-steps";
   const step=(label,ok,known)=>{const item=document.createElement("div");item.className="false-break-step "+(ok?"is-done":known?"is-pending":"is-waiting");item.textContent=(ok?"✓ ":"○ ")+label;steps.appendChild(item);};
   step("Пробой",fb.breakoutDetected,true);step("Возврат за уровень",fb.returnDetected,fb.breakoutDetected);step("Повторное закрепление",fb.recoveryDetected,fb.returnDetected);
   panel.appendChild(steps);
   const note=document.createElement("div");note.className="false-break-note";note.textContent=fbHistorical
    ?"Событие подтверждено до формирования текущей точки входа. Сохранено в истории, но не учитывается как действующий фактор текущего сигнала."
    :fb.detail;panel.appendChild(note);
   diagnostic.appendChild(panel);tr.appendChild(diagnostic);
  }
  const btc=document.createElement("div");btc.className="entry-btc-correlation";
  const btcLabel=document.createElement("span");btcLabel.className="entry-field-label";btcLabel.textContent="Связь с BTC";
  const btcValue=document.createElement("div");btcValue.className="entry-field-value";btcValue.textContent=s.btcCorrelation?.label||"Нет данных BTC";
  btc.title=s.btcCorrelation?.detail||"Корреляция по изменениям закрытых свечей 15m.";
  btc.append(btcLabel,btcValue);main.appendChild(btc);
  const lesson18=s.lesson18;
  if(lesson18){
   const lesson18Box=document.createElement("div");lesson18Box.className="entry-explanation";
   const lesson18Title=document.createElement("div");lesson18Title.className="entry-field-label";lesson18Title.textContent="Урок 18 · импульс и проторговка";lesson18Box.appendChild(lesson18Title);
   const lesson18Summary=document.createElement("div");lesson18Summary.className="entry-explanation-phase";
   lesson18Summary.textContent=lesson18.summary;lesson18Box.appendChild(lesson18Summary);
   for(const [name,info] of [[s.symbol,lesson18.asset],["BTCUSDT",lesson18.btc]]){
    const line=document.createElement("div");line.className="entry-explanation-phase";
    const status=info.impulsePassed?"Импульс уже прошёл значительную часть хода":info.impulse?"Импульс продолжается":info.consolidation?"Формируется проторговка":info.impulseTime?"Ранее был импульс; новая проторговка не подтверждена":"Импульс не подтверждён; проторговка не определена";
    line.textContent=name+": "+status+". "+(info.detail||"");lesson18Box.appendChild(line);
   }
   extraContent.appendChild(lesson18Box);

   const lesson20Box=document.createElement("div");lesson20Box.className="entry-explanation";
   const lesson20Title=document.createElement("div");lesson20Title.className="entry-field-label";lesson20Title.textContent="Урок 20 · полочка и контрольная точка";lesson20Box.appendChild(lesson20Title);
   for(const [name,info] of [[s.symbol,lesson18.asset],["BTCUSDT",lesson18.btc]]){
    const line=document.createElement("div");line.className="entry-explanation-phase";
    const shelf=info.shelf;
    let status="Полочка после импульса пока не выделена";
    if(shelf?.broken)status="Полочка сломана — сценарий продолжения требует пересмотра";
    else if(shelf?.breakout)status="Выход из полочки по направлению импульса; нужно проверить удержание границы";
    else if(shelf?.held&&shelf.compact&&shelf.overlaps>=1)status="Полочка удерживается после импульса";
    else if(shelf)status="После импульса есть диапазон, но признаки сформированной полочки недостаточны";
    line.textContent=name+": "+status+".";lesson20Box.appendChild(line);
   }
   extraContent.appendChild(lesson20Box);
  }
  const controls=s.controlPoints;
  if(controls){
   const controlBox=document.createElement("div");controlBox.className="entry-explanation";
   const controlTitle=document.createElement("div");controlTitle.className="entry-field-label";controlTitle.textContent="Контрольные точки · BTC и актив";
   controlBox.appendChild(controlTitle);
   const addControl=(name,points,tf)=>{
    const line=document.createElement("div");line.className="entry-explanation-phase";
    line.textContent=name+" · "+tf+": "+formatControlPoints(points);controlBox.appendChild(line);
   };
   addControl(s.symbol,controls.asset?.hourly,"1H");
   addControl(s.symbol,controls.asset?.local,"15m");
   addControl("BTCUSDT",controls.btc?.hourly,"1H");
   addControl("BTCUSDT",controls.btc?.local,"15m");
   const phaseBox=document.createElement("div");phaseBox.className="entry-explanation-phase";
   phaseBox.textContent="Фазы и сценарий: "+(s.controlAssessment||"Оценка фаз пока недоступна.");
   controlBox.appendChild(phaseBox);
   extraContent.appendChild(controlBox);
  }
  main.appendChild(extraDetails);
  tr.title="Открыть график "+s.symbol;
  tr.addEventListener("click",event=>{if(event.target.closest(".entry-extra-details"))return;if(window.openFormationOnChart)window.openFormationOnChart({...s,symbol:s.symbol,tf:"15m",type:s.formation,dir:s.side==="LONG"?"Вверх":"Вниз",levelType:s.side==="SHORT"?"СОПРОТИВЛЕНИЕ":"ПОДДЕРЖКА",startTime:Math.floor((s.time-24*3600000)/1000),endTime:Math.floor(s.time/1000),markerTime:Math.floor(s.time/1000)});});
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
 if(p.type==="Боевой тренд"){
  const returnBonus=Math.min(12,Math.max(0,(p.returns||0)-3)*2);
  const fitBonus=Number.isFinite(p.trendFit)?Math.min(15,Math.max(0,(p.trendFit-.70)/.30*15)):0;
  const moveBonus=Number.isFinite(p.movePercent)?Math.min(8,p.movePercent*1.5):0;
  const durationBonus=Number.isFinite(p.candles)?Math.min(5,Math.max(0,p.candles-12)*.15):0;
  return Math.max(60,Math.min(100,Math.round(65+returnBonus+fitBonus+moveBonus+durationBonus)));
 }
 if(p.type==="Боевой тренд"||p.type==="Лестничный тренд"||p.type==="Устойчивый тренд вдоль линии"){
  const base=p.type==="Лестничный тренд"?42:40;
  const touchBonus=Math.min(12,Math.max(0,(p.touches||0)-2)*3);
  const fitBonus=Number.isFinite(p.trendFit)?Math.min(15,Math.max(0,(p.trendFit-.70)/.30*15)):0;
  const moveBonus=Number.isFinite(p.movePercent)?Math.min(10,p.movePercent*2):0;
  const durationBonus=Number.isFinite(p.candles)?Math.min(6,Math.max(0,p.candles-8)*.2):0;
  const deviationPenalty=Number.isFinite(p.deviationPercent)?Math.min(10,Math.max(0,p.deviationPercent-.15)*10):0;
  return Math.max(0,Math.min(100,Math.round(base+touchBonus+fitBonus+moveBonus+durationBonus-deviationPenalty)));
 }
 if(p.type==="Многократный подход"){
  const approachBonus=Math.min(30,Math.max(0,(p.approaches||0)-2)*10);
  const rejectionBonus=Math.min(10,Math.max(0,p.rejections||0)*2);
  const consolidationBonus=p.consolidation?15:0;
  const falseBreakoutBonus=Math.min(10,Math.max(0,p.falseBreakouts||0)*5);
  return Math.min(100,Math.round(50+approachBonus+rejectionBonus+consolidationBonus+falseBreakoutBonus));
 }
 if(p.type==="Излом тренда"){
  const base=30;
  const approachBonus=Math.min(24,Math.max(0,(p.approaches||0)-1)*8);
  const rejectionBonus=Math.min(20,Math.max(0,p.rejections||0)*5);
  const consolidationBonus=p.consolidation?15:0;
  const roundBonus=p.roundLevel?3:0;
  return Math.min(100,Math.round(base+approachBonus+rejectionBonus+consolidationBonus+roundBonus));
 }
 const base=p.type==="Импульсный хвост"?60:({"Пробой консолидации":55,"Повторный тест уровня":38,"Боковой диапазон":35,"Сжатие у уровня":43}[p.type]||30);
 const touchBonus=Math.min(20,Math.max(0,(p.touches||0)-2)*5);
 const contractionBonus=Math.min(15,Math.max(0,p.contraction||0)*25);
 const volumeBonus=p.type==="Импульсный хвост"?Math.min(15,Math.max(0,((p.volumeRatio||1)-1)*8)):Math.min(15,Math.max(0,((p.volumeRatio||1)-1)*10));
 const rangeBonus=p.type==="Импульсный хвост"?Math.min(25,Math.max(0,((p.rangeRatio||3)-3)*8)):0;
 const durationBonus=Number.isFinite(p.candles)?Math.min(10,Math.max(0,p.candles-6)*.5):0;
 return Math.min(100,Math.round(base+touchBonus+contractionBonus+volumeBonus+durationBonus+rangeBonus));
}
function stageOf(p){
 if(p.type==="Боевой тренд")return "Тренд формируется";
 if(p.type==="Лестничный тренд"||p.type==="Устойчивый тренд вдоль линии")return "Тренд формируется";
 if(p.type==="Импульсный хвост")return "Импульс обнаружен";
 if(p.type==="Многократный подход")return "Уровень найден";
 if(p.type==="Излом тренда")return "Уровень найден";
 if(p.type==="Пробой консолидации")return "Пробой подтверждён";
 if(p.type==="Сжатие у уровня")return "Готова к пробою";
 return "Формируется";
}
function groupedSignals(){
 const groups=[];
 for(const s of signals){
  const mid=s.level!=null?s.level:(s.low+s.high)/2;
  let g=groups.find(x=>x.symbol===s.symbol&&x.type===s.type&&(s.type==="Многократный подход"||x.dir===s.dir)&&((x.mid&&mid&&Math.abs(x.mid-mid)/mid<.006)||(!x.mid&&!mid)));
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
 if(!shown.length){body.innerHTML='<tr><td colspan="14" class="volume-empty">Подходящих формаций нет. Можно снизить минимальный балл или изменить фильтры.</td></tr>';return;}
 for(const s of shown){
  const tr=document.createElement("tr");
  const scoreLabel=s.type==="Многократный подход"
   ?String(s.score)+" · подходы "+(s.approaches||0)+(s.consolidation?" · проторговка":"")+(s.falseBreakouts?" · ложные пробои "+s.falseBreakouts:"")
   :s.type==="Боевой тренд"
   ?String(s.score)+" · свечей "+s.candles+" · возвратов "+s.returns+" · отход "+s.maxDistancePercent.toFixed(2)+"%"
   :(s.type==="Лестничный тренд"||s.type==="Устойчивый тренд вдоль линии")
   ?String(s.score)+" · свечей "+s.candles+(s.touches?" · касаний "+s.touches:"")+" · ход "+s.movePercent.toFixed(2)+"%"
   :s.type==="Импульсный хвост"
   ?String(s.score)+" · диапазон "+s.rangeRatio.toFixed(1)+"× · объём "+s.volumeRatio.toFixed(1)+"×"
   :s.type==="Излом тренда"?String(s.score)+" · подходы "+(s.approaches||0)+" · реакции "+(s.rejections||0)+(s.consolidation?" · проторговка":""):String(s.score);
  const market=s.dailyMarketState||{label:"Недостаточно данных D",detail:""};
  const dailyBounds=market.rangeLow!=null&&market.rangeHigh!=null?price(market.rangeLow)+" — "+price(market.rangeHigh):"—";
  const localBounds=s.localRangeLow!=null&&s.localRangeHigh!=null?price(s.localRangeLow)+" — "+price(s.localRangeHigh):"—";
  const boundarySummary="Верх: "+(market.upperState||"—")+" · Низ: "+(market.lowerState||"—");
  const vals=[new Date(s.time).toLocaleTimeString("ru-RU"),s.symbol,s.tfs,s.type,s.type==="Многократный подход"?"—":s.dir,s.stage,s.level!=null?price(s.level):(s.low!=null?price(s.low)+" — "+price(s.high):"—"),market.label,dailyBounds,boundarySummary,localBounds,scoreLabel,volume(s.v),volume(quoteVolumes.get(s.symbol)||0)];
  vals.forEach((v,i)=>{const td=document.createElement("td");td.textContent=v;if(i===3)td.className="formation-type";if(i===4)td.className=s.type==="Многократный подход"?"":s.dir==="Вверх"?"formation-up":s.dir==="Вниз"?"formation-down":"";if(i===7){td.className=market.state==="consolidation"?"formation-score-medium":market.state==="breakout_pending"?"formation-down":"";td.title=market.detail;}if(i===8){td.title="Большая дневная область за последние 180 закрытых D-свечей.";}if(i===9){td.title=market.detail;}if(i===10){td.title="Диапазон последних 48 закрытых часовых свечей.";}if(i===11){td.className=s.score>=80?"formation-score-high":"formation-score-medium";if(s.type==="Импульсный хвост")td.title="Диапазон свечи: "+s.rangeRatio.toFixed(2)+" от среднего. Объём: "+s.volumeRatio.toFixed(2)+" от среднего.";}if(i===12)td.title="Объём свечи";if(i===13)td.title="24h Quote Volume, USDT";tr.appendChild(td);});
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
function detectControlPoints(source,currentPrice){
  const bars=(source||[]).filter(x=>x.closed);
  if(!Number.isFinite(currentPrice)||currentPrice<=0||bars.length<12)return {support:null,resistance:null,label:"Недостаточно закрытых свечей для контрольных уровней"};
  const levels=detectLectureLevels(bars,currentPrice);
  const nearest=(items,kind)=>{
   const level=[...(items||[])].sort((a,b)=>Math.abs(a.price-currentPrice)-Math.abs(b.price-currentPrice))[0];
   if(!level)return null;
   const lower=level.zoneLower??level.price-level.price*.0012,upper=level.zoneUpper??level.price+level.price*.0012;
   const status=currentPrice>=lower&&currentPrice<=upper?"Цена тестирует зону":kind==="Поддержка"?"Зона ниже текущей цены":"Зона выше текущей цены";
   return {price:level.price,lower,upper,kind,approaches:level.approaches??level.touches??0,status};
  };
  return {support:nearest(levels.supports,"Поддержка"),resistance:nearest(levels.resistances,"Сопротивление"),label:"Ближайшие подтверждённые уровни"};
 }
 function formatControlPoints(points){
  if(!points)return "Нет данных";
  const format=x=>x?x.kind+" "+price(x.lower)+"–"+price(x.upper)+" · "+x.status+(x.approaches?" · подходов "+x.approaches:""):"не найдена среди подтверждённых зон";
  return "Поддержка: "+format(points.support)+"; сопротивление: "+format(points.resistance);
 }
 function describeStructureAlignment(setup,assetPhase,btcPhase){
  const direction=phase=>{
   const value=String(phase||"").toLowerCase();
   if(value.includes("восходящ"))return "up";
   if(value.includes("нисходящ"))return "down";
   return "neutral";
  };
  const asset=direction(assetPhase),btc=direction(btcPhase),wanted=setup.side==="LONG"?"up":"down";
  const opposite=wanted==="up"?"down":"up";
  const assetText=asset==="neutral"?"направленная фаза не определена":asset===wanted?"фаза актива совпадает с "+setup.side:"фаза актива направлена против "+setup.side;
  const btcText=btc==="neutral"?"у BTC направленная фаза не определена":btc===wanted?"фаза BTC совпадает с "+setup.side:"фаза BTC направлена против "+setup.side;
  let verdict="Сценарий требует оценки по контрольным зонам; фазы не дают однозначного подтверждения.";
  if(asset===wanted&&btc===wanted)verdict="Фазы актива и BTC согласуются с направлением сценария.";
  else if(asset===wanted&&btc===opposite)verdict="Актив сохраняет нужное направление, но BTC движется против сценария: риск раскорреляции повышен.";
  else if(asset===opposite)verdict="Структура актива противоречит направлению сценария: подтверждение ослаблено.";
  else if(asset==="neutral"&&btc===opposite)verdict="Фаза актива не определена, а BTC движется против сценария: требуется дополнительное подтверждение.";
  return "Актив: "+assetText+". BTC: "+btcText+". "+verdict;
 }
 function calculateBtcCorrelation(symbol,bars){
 const btc=history.get("BTCUSDT");
 if(symbol==="BTCUSDT")return {label:"Сам BTC",detail:"BTCUSDT — базовый актив сравнения."};
 if(!Array.isArray(btc)||!Array.isArray(bars))return {label:"Нет данных BTC",detail:"История BTCUSDT или актива ещё не загружена."};
 const own=aggregate(bars,900000).filter(x=>x.closed);
 const reference=aggregate(btc,900000).filter(x=>x.closed);
 const byTime=new Map(reference.map(x=>[x.t,x]));
 const matched=[];
 for(const candle of own){
  const btcCandle=byTime.get(candle.t);
  if(btcCandle)matched.push({asset:candle,btc:btcCandle});
 }
 const sample=matched.slice(-4);
 if(sample.length<4)return {label:"Недостаточно данных",detail:"Для сравнения нужны 4 совпадающие закрытые свечи 15m; найдено: "+sample.length+"."};
 const direction=items=>{
  const first=items[0].c,last=items[items.length-1].c;
  if(!(first>0))return 0;
  const change=(last-first)/first*100;
  return change>=.15?1:change<=-.15?-1:0;
 };
 const assetDirection=direction(sample.map(x=>x.asset));
 const btcDirection=direction(sample.map(x=>x.btc));
 const arrow=value=>value>0?"↑":value<0?"↓":"→";
 const pct=items=>((items[items.length-1].c-items[0].c)/items[0].c*100);
 const assetMove=pct(sample.map(x=>x.asset));
 const btcMove=pct(sample.map(x=>x.btc));
 const detail="За последние 4 закрытые свечи 15m: актив "+(assetMove>=0?"+":"")+assetMove.toFixed(2)+"%, BTC "+(btcMove>=0?"+":"")+btcMove.toFixed(2)+"%.";
 if(btcDirection===0)return {label:"BTC в боковике",detail};
 if(assetDirection===0)return {label:"BTC "+arrow(btcDirection)+" · актив без направления",detail};
 if(assetDirection===btcDirection)return {label:"Вместе с BTC "+arrow(btcDirection),detail};
 return {label:"Против BTC · актив "+arrow(assetDirection),detail};
}
function analyze(symbol,force=false){
 const base=history.get(symbol);if(!base||base.length<30)return;
 const now=Date.now();if(!force&&now-(lastRun.get(symbol)||0)<12000)return;lastRun.set(symbol,now);
 const dailyMarketState=detectDailyMarketState(dailyHistory.get(symbol)||[]);
 const hourlyContext=detectLocalHourlyRange(aggregate(base,3600000));
 for(const signal of signals){if(signal.symbol===symbol){signal.dailyMarketState=dailyMarketState;signal.localRangeLow=hourlyContext.low;signal.localRangeHigh=hourlyContext.high;}}
 const setup=evaluateEntrySetup(symbol,base);
 const previousSetup=entrySetups.get(symbol);
 const closed15m=aggregate(base,900000).filter(x=>x.closed);
 const latest15m=closed15m[closed15m.length-1];
 const closedHourly=aggregate(base,3600000).filter(x=>x.closed);
 const latestHourly=closedHourly.at(-1);
 if(symbol==="BANKUSDT"&&previousSetup&&!previousSetup.invalidated){
  const level=Number(previousSetup.invalidationLevel??previousSetup.validityLevel);
  const reversalProbe=detectHourlyTrendReversal(previousSetup,closedHourly);
  const diag={
   symbol,side:previousSetup.side,signalTime:previousSetup.time,
   entryPrice:previousSetup.entryPrice,
   invalidationLevel:Number.isFinite(level)?level:null,
   sourceBars:base.length,hourlyBars:closedHourly.length,
   firstIndex:closedHourly.findIndex(bar=>bar.t+3600000>previousSetup.time),
   latestClosed1h:latestHourly?{time:latestHourly.t,close:latestHourly.c}:null,
   reversalDetected:!!reversalProbe,reversal:reversalProbe
  };
  const signature=JSON.stringify(diag);
  if(previousSetup._loadedHistoryDiagSignature!==signature){
   previousSetup._loadedHistoryDiagSignature=signature;
   console.warn("[CryptoChart][BANKUSDT LOADED HISTORY CHECK]",diag);
  }
 }
 const previousIsStair=previousSetup?.formation==="Ступенчатое продолжение тренда"&&
  previousSetup.validityLevel!=null&&previousSetup.validityDirection&&
  now-previousSetup.time<6*3600000;
 let previousStairValid=false;
 if(previousIsStair&&latest15m){
  previousStairValid=previousSetup.validityDirection==="below"
   ?latest15m.c<=previousSetup.validityLevel
   :latest15m.c>=previousSetup.validityLevel;
 }
 const latestClosed5m=base.filter(x=>x.closed).at(-1);
 const candidate=setup||(previousIsStair&&previousStairValid?previousSetup:null);
 const reversal=previousSetup&&!previousSetup.invalidated
  ?detectHourlyTrendReversal(previousSetup,closedHourly):null;
 if(reversal){
  previousSetup.invalidated=true;
  previousSetup.completionReason=reversal.reason;
  previousSetup.completionDirection=reversal.direction;
  previousSetup.completionLevel=reversal.level;
  previousSetup.invalidatedAt=reversal.bar.t+3600000;
  previousSetup.entryStatus="invalidated";
  previousSetup.entryStatusLabel=reversal.reason;
  console.warn("[CryptoChart] Hourly invalidation detected; saving scenario:",{
   symbol,side:previousSetup.side,level:reversal.level,
   previousClose:reversal.previous?.c??null,close:reversal.bar.c,
   barStart:new Date(reversal.bar.t).toISOString(),
   barEnd:new Date(reversal.bar.t+3600000).toISOString(),
   source5mCandles:reversal.sourceCount??reversal.bar.count??null,
   alignedUtcHour:reversal.bar.t%3600000===0
  });
  persistEntryScenarioInvalidation(previousSetup,reversal.bar);
  entrySetups.delete(symbol);
 }
 // После отмены прежнего направления допускаем только новый противоположный сетап.
 const nextCandidate=reversal
  ?(setup&&setup.side!==previousSetup.side?setup:null)
  :candidate;
 let tracked=previousSetup?.invalidated&&!reversal?null:(nextCandidate||(!reversal?previousSetup:null));
 // Recalculate legacy persisted confirmations that predate confirmationTime.
 // This enriches the existing Supabase card without changing the signal itself.
 if(tracked?.falseBreak?.state==="false"&&!Number.isFinite(tracked.falseBreak.confirmationTime)){
  const restoredFalseBreak=analyzeFalseBreakContext1H(
   closedHourly,tracked.level,tracked.side,
   Number.isFinite(tracked.levelLower)?tracked.levelLower:tracked.level,
   Number.isFinite(tracked.levelUpper)?tracked.levelUpper:tracked.level,
   detect15mTrendline(closedHourly),tracked.levelEvidence||null,tracked.time
  );
  if(restoredFalseBreak.state==="false")tracked.falseBreak=restoredFalseBreak;
 }
 // Older persisted entry snapshots may predate falseBreak diagnostics.
 // Rebuild the panel state from the latest closed 15m candles after restore.
 if(tracked&&!tracked.falseBreak){
  const zoneLower=Number.isFinite(tracked.levelLower)?tracked.levelLower:tracked.level;
  const zoneUpper=Number.isFinite(tracked.levelUpper)?tracked.levelUpper:tracked.level;
  const bars=closed15m.slice(-8);
  const fb={breakoutDetected:false,returnDetected:false,recoveryDetected:false,state:"waiting",label:"Ожидание пробоя",detail:"В последних 8 закрытых свечах 15m пробой зоны не обнаружен."};
  if(Number.isFinite(zoneLower)&&Number.isFinite(zoneUpper)&&bars.length){
   const isBreakClose=bar=>tracked.side==="LONG"?bar.c>zoneUpper*1.0015:bar.c<zoneLower*.9985;
   const isBackAcross=bar=>tracked.side==="LONG"?bar.c<=zoneUpper:bar.c>=zoneLower;
   let breakoutIndex=-1;
   for(let i=0;i<bars.length;i++)if(isBreakClose(bars[i]))breakoutIndex=i;
   if(breakoutIndex>=0){
    fb.breakoutDetected=true;
    const afterBreak=bars.slice(breakoutIndex+1);
    const returnIndex=afterBreak.findIndex(isBackAcross);
    if(returnIndex<0){
     fb.state="held";fb.label="Возврата за уровень пока нет";fb.detail="В проверенном отрезке после пробоя не обнаружено закрытия обратно за границей зоны. Это ещё не подтверждает полноценное закрепление.";
    }else{
     fb.returnDetected=true;
     const afterReturn=afterBreak.slice(returnIndex+1);
     const recovered=afterReturn.some(isBreakClose);
     const latest=bars.at(-1);
     if(recovered){
      fb.recoveryDetected=true;fb.state="recovered";fb.label="Возврат с восстановлением";fb.detail="После возврата за уровень цена повторно закрылась за границей пробоя.";
     }else if(isBackAcross(latest)){
      fb.state="false";fb.label="Ложный пробой подтверждён";fb.detail="Последняя закрытая свеча 15m осталась обратно за границей зоны.";
     }else{
      fb.state="return_pending";fb.label="Возврат без подтверждения";fb.detail="Возврат за уровень произошёл, повторное закрепление пробоя пока не подтверждено.";
     }
    }
   }
  }
  tracked.falseBreak=fb;
  tracked.falseBreakAssessment=fb.label+": "+fb.detail;
 }
 if(nextCandidate&&(!previousSetup?.invalidated||reversal)){
  nextCandidate.invalidated=false;
  const sameSignal=previousSetup&&!reversal&&previousSetup.side===nextCandidate.side&&previousSetup.formation===nextCandidate.formation&&
   (Number.isFinite(previousSetup.level)&&Number.isFinite(nextCandidate.level)
    ?Math.abs(previousSetup.level-nextCandidate.level)/Math.max(previousSetup.level,1e-12)<=.006
    :Math.abs(previousSetup.entryPrice-nextCandidate.entryPrice)/Math.max(previousSetup.entryPrice,1e-12)<=.006);
  if(sameSignal){
   nextCandidate.time=previousSetup.time;
   nextCandidate.entryPrice=previousSetup.entryPrice;
  }
  entrySetups.set(symbol,nextCandidate);
  tracked=nextCandidate;
  publishEntrySignal(nextCandidate);
  // Ollama is triggered only once, when a genuinely new confirmed setup appears.
  // Repeated analyze() refreshes and sameSignal updates must never re-send the chart.
  if(!sameSignal&&tracked.stage==="Вход подтверждён"&&!tracked.invalidated){
   const visionBars=aggregate(base,3600000).filter(x=>x.closed).slice(-160);
   if(visionBars.length>=30){
    window.dispatchEvent(new CustomEvent("cryptochart:ollama-confirmed-entry",{
     detail:{
      symbol,
      signalTime:tracked.time,
      candles:visionBars.map(x=>({time:Math.floor(x.t/1000),open:x.o,high:x.h,low:x.l,close:x.c}))
     }
    }));
   }
  }
 }
 if(tracked){
  // Rehydrate older Supabase snapshots with the current diagnostic rules.
  // Do not repeatedly deduct the late-entry penalty from an already adjusted score.
  if(!Number.isFinite(tracked.scenarioScore)){
   const wasLate=String(tracked.diagnosticText||tracked.reason||"").includes("Возможен поздний вход");
   tracked.scenarioScore=Number(tracked.score)||0;
   tracked.entryQualityPenalty=wasLate?15:0;
   if(wasLate){
    tracked.score=Math.max(0,tracked.scenarioScore-tracked.entryQualityPenalty);
    tracked.entryQualityReason="Сценарий сформирован, но цена уже ушла от уровня; качество текущей точки снижено.";
   }else{
    tracked.entryQualityReason="Существенного удаления от рабочего уровня по текущей проверке не выявлено.";
   }
  }
  tracked.explanation=tracked.explanation||{positives:[],conflicts:[],watch:[]};
  tracked.explanation.phase=describeCurrentPhase(tracked,aggregate(base,3600000),closed15m);
  tracked.explanation.scenarioScore=tracked.scenarioScore;
  tracked.explanation.entryQualityScore=tracked.score;
  tracked.explanation.entryQualityReason=tracked.entryQualityReason;
  if(tracked.entryQualityPenalty>0){
   const conflicts=tracked.explanation.conflicts||(tracked.explanation.conflicts=[]);
   if(!conflicts.some(x=>String(x).includes("качество текущей точки")))conflicts.push("Качество текущей точки снижено: "+tracked.entryQualityReason);
  }
  if(tracked.explanation.watch){
   // Rebuild this dynamic item idempotently: analyze() runs repeatedly and
   // restored snapshots may already contain copies from earlier refreshes.
   tracked.explanation.watch=tracked.explanation.watch.filter(x=>
    !String(x).startsWith("До ближайшего сильного препятствия")&&
    !String(x).startsWith("Расстояние от цены формирования до ближайшего препятствия:")&&
    !String(x).startsWith("Ближайшее препятствие не найдено среди рассчитанных зон")
   );
   // Запас хода и препятствия уже показаны в отдельном поле карточки.
  }
  const live=livePrices.get(symbol);
  const referencePrice=live?.price??latestClosed5m?.c;
  if(Number.isFinite(referencePrice)){
   const deviation=Math.abs(referencePrice-tracked.entryPrice)/tracked.entryPrice*100;
   const adverse=tracked.side==="LONG"
    ?Math.max(0,(tracked.entryPrice-referencePrice)/tracked.entryPrice*100)
    :Math.max(0,(referencePrice-tracked.entryPrice)/tracked.entryPrice*100);
   tracked.currentPrice=referencePrice;
   tracked.priceUpdatedAt=live?.time??latestClosed5m?.t??now;
   tracked.entryDeviationPercent=deviation;
   tracked.adverseMovePercent=adverse;
   if(tracked.invalidated){
    tracked.invalidated=true;
    tracked.entryStatus="invalidated";
    tracked.entryStatusLabel="Сценарий нарушен по уровню";
   }else{
    const freshness=assessEntryFreshness(tracked,referencePrice);
    tracked.entryStatus=freshness.status;
    tracked.entryStatusLabel=freshness.label;
    tracked.passedObstacleCount=freshness.passed.length;
   }
   updateEntryProgress(tracked,closed15m);
   tracked.entryManagement=analyzeEntryManagement(tracked);
   entrySetups.set(symbol,tracked);
  }
 }
 if(tracked){
  tracked.btcCorrelation=calculateBtcCorrelation(symbol,base);
  const assetHourly=aggregate(base,3600000).filter(x=>x.closed),asset15m=aggregate(base,900000).filter(x=>x.closed);
  // Пересчитываем защиту каждой активной карточки по актуальным закрытым 1H и D свечам.
  const protectionContext=buildEntryLevelContext(assetHourly,dailyHistory.get(symbol)||[]);
  const updatedProtection=protectionContext.protectionFor(tracked.side,tracked.entryPrice);
  const updatedObstacles=protectionContext.nearestZones(tracked.side,tracked.entryPrice)
   .filter(x=>x.distancePercent<=100);
  const nearestObstacles=updatedObstacles.slice(0,3);
  tracked.protection=updatedProtection;

  tracked.protectionRiskPercent=updatedProtection?.distancePercent??null;
  tracked.protectionDistanceStatus=tracked.protectionRiskPercent==null?"Не найден"
   :tracked.protectionRiskPercent<=5?"Близкий"
   :tracked.protectionRiskPercent<=25?"Удалённый":"Слишком удалённый";
  tracked.obstaclePrices=updatedObstacles.map(x=>({
   price:tracked.side==="LONG"?x.zoneLower:x.zoneUpper,
   zoneLower:x.zoneLower,zoneUpper:x.zoneUpper,source:x.source,
   touches:x.touches,touches1h:x.touches1h,touchesD:x.touchesD,
   approaches:x.approaches,rejections:x.rejections,
   distancePercent:x.distancePercent,
   hourlyZones:x.hourlyZones||[],dailyZones:x.dailyZones||[]
  }));
  tracked.roomMinPercent=nearestObstacles.length?nearestObstacles[0].distancePercent:null;
  tracked.roomAvgPercent=nearestObstacles.length
   ?nearestObstacles.reduce((sum,x)=>sum+x.distancePercent,0)/nearestObstacles.length:null;
  tracked.roomMaxPercent=nearestObstacles.length?nearestObstacles[nearestObstacles.length-1].distancePercent:null;
  tracked.obstacleCount=nearestObstacles.length;
  const protectionSignature=JSON.stringify({
   price:tracked.protection?.price??null,source:tracked.protection?.source??null,
   quality:tracked.protection?.quality??null,approaches:tracked.protection?.approaches??0,
   rejections:tracked.protection?.rejections??0,lastApproachHoursAgo:tracked.protection?.lastApproachHoursAgo??null,
   risk:tracked.protectionRiskPercent??null,room:tracked.roomMinPercent??null,
   obstacles:tracked.obstaclePrices.map(x=>[x.zoneLower,x.zoneUpper,x.source,x.touches,x.approaches,x.rejections])
  });
  if(tracked._protectionPersistKey!==protectionSignature)persistEntryProtectionUpdate(tracked);

  const assetReference=tracked.currentPrice??asset15m.at(-1)?.c;
  const btcBars=history.get("BTCUSDT")||[],btcHourly=aggregate(btcBars,3600000).filter(x=>x.closed),btc15m=aggregate(btcBars,900000).filter(x=>x.closed);
  const btcReference=btcBars.filter(x=>x.closed).at(-1)?.c;
  tracked.controlPoints={
   asset:{hourly:detectControlPoints(assetHourly,assetReference),local:detectControlPoints(asset15m,assetReference)},
   btc:{hourly:detectControlPoints(btcHourly,btcReference),local:detectControlPoints(btc15m,btcReference)}
  };
  const assetPhase=describeCurrentPhase(tracked,assetHourly,asset15m);
  const btcPhase=describeCurrentPhase({hourlyDirection:""},btcHourly,btc15m);
  tracked.controlAssessment=describeStructureAlignment(tracked,assetPhase,btcPhase);
  tracked.controlPhases={asset:assetPhase,btc:btcPhase};
  tracked.lesson18=assessLesson18Pair(base,btcBars,livePrices.get(symbol)?.price,livePrices.get("BTCUSDT")?.price);
  tracked.explanation=tracked.explanation||{positives:[],conflicts:[],watch:[]};
  const positives=tracked.explanation.positives||(tracked.explanation.positives=[]);
  const conflicts=tracked.explanation.conflicts||(tracked.explanation.conflicts=[]);
  const btcMessages=[
   "Движение актива согласуется с BTC",
   "Актив движется против текущего направления BTC",
   "BTC-контекст против направления сигнала: актив движется вверх, пока BTC снижается",
   "BTC-контекст против направления сигнала: актив снижается, пока BTC растёт",
   "Возможная временная раскорреляция с BTC: самостоятельное движение актива может продолжиться, но важно наблюдать, не начнёт ли он снова следовать за BTC"
  ];
  tracked.explanation.positives=positives.filter(x=>!btcMessages.includes(String(x)));
  tracked.explanation.conflicts=conflicts.filter(x=>!btcMessages.includes(String(x)));
  tracked.explanation.watch=(tracked.explanation.watch||[]).filter(x=>!btcMessages.includes(String(x)));
  const btcLabel=tracked.btcCorrelation?.label||"";
  if(btcLabel.startsWith("Вместе с BTC")){
   tracked.explanation.positives.push("Движение актива согласуется с BTC");
  }else if(btcLabel.startsWith("Против BTC")){
   tracked.explanation.watch.push("Возможная временная раскорреляция с BTC: самостоятельное движение актива может продолжиться, но важно наблюдать, не начнёт ли он снова следовать за BTC");
  }
  entrySetups.set(symbol,tracked);
 }
 // Активный сценарий не удаляется только из-за возраста; он остаётся до объективной отмены по защитному уровню.
 scheduleEntrySetupsRender();
 for(const [tf,ms] of TFS){
  const bars=aggregate(base,ms);
  const found=tf==="1h"?[...detectTrendBreakLevels(bars),...detectMultipleApproach1H(bars)]:tf==="15m"?[...detectStaircaseTrend(bars),...detectSustainedSlopedTrend(bars),...detectCombatTrend(bars)]:[];
  if(tf==="1h"&&found.length){
   const hourlyLevels=detectLectureLevels(bars,bars.filter(x=>x.closed).at(-1)?.c||0);
   for(const p of found){
    if(p.type!=="Излом тренда")continue;
    const pool=p.dir==="Вниз"?hourlyLevels.resistances:hourlyLevels.supports;
    const match=pool.find(x=>Math.abs(x.price-p.level)/p.level<=.0025);
    if(match)Object.assign(p,{
     levelKind:match.kind,levelLower:match.zoneLower,levelUpper:match.zoneUpper,
     levelTouches:match.touches,approaches:match.approaches,rejections:match.rejections,
     levelEpisodes:match.approachDetails,
     consolidation:match.consolidation,consolidationTouches:match.consolidationTouches,
     consolidationStartTime:match.consolidationStartTime,consolidationEndTime:match.consolidationEndTime,
     holdRatio:match.holdRatio,roundLevel:match.roundLevel
    });
   }
  }
  for(const p of [...detect(bars),...found]){
   if(p.type!=="Боевой тренд"&&p.type!=="Импульсный хвост"&&p.type!=="Излом тренда"&&p.type!=="Лестничный тренд"&&p.type!=="Устойчивый тренд вдоль линии"){
    p.startTime=Math.floor(bars[Math.max(0,bars.length-45)].t/1000);
    p.endTime=Math.floor(bars[bars.length-1].t/1000);
    p.markerTime=p.endTime;
   }
   const edge=p.level!=null?Number(p.level.toPrecision(5)):String(Number((p.low||0).toPrecision(5)))+"-"+String(Number((p.high||0).toPrecision(5)));
   const key=(p.type==="Боевой тренд"||p.type==="Лестничный тренд"||p.type==="Устойчивый тренд вдоль линии")
    ?[symbol,tf,p.type,p.dir,p.startTime].join("|")
    :p.type==="Импульсный хвост"
    ?[symbol,tf,p.type,p.dir,edge,p.impulseTime].join("|")
    : (p.type==="Излом тренда"?[symbol,tf,p.type,p.dir,edge,p.pivotTime].join("|"):p.type==="Многократный подход"?[symbol,tf,p.type,edge].join("|"):[symbol,tf,p.type,p.dir,edge].join("|"));
   if(Date.now()-(emitted.get(key)||0)<1800000)continue;
   const score=scoreSignal(p,tf,bars);if(score<60)continue;
   emitted.set(key,Date.now());
   signals.unshift({time:p.time||Date.now(),symbol,tf,...p,dailyMarketState,localRangeLow:hourlyContext.low,localRangeHigh:hourlyContext.high,score,stage:stageOf(p)});
   if(signals.length>1500)signals.length=1500;
   scheduleFormationRender();
  }
 }
}
function scheduleStreamReconnect(gen,reason){
 if(gen!==generation||reconnectTimer!==null)return;
 status(reason||"Соединение WebSocket закрыто · переподключение через 5 секунд");
 reconnectTimer=setTimeout(()=>{
  reconnectTimer=null;
  if(gen===generation)connect();
 },5000);
}
function connect(){
 generation++;const gen=generation;
 if(reconnectTimer!==null){clearTimeout(reconnectTimer);reconnectTimer=null;}
 // Сначала меняем generation: закрытие старых сокетов не должно запускать новый reconnect.
 sockets.forEach(s=>{
  s.onclose=null;s.onerror=null;s.onmessage=null;s.onopen=null;
  try{if(s.readyState===WebSocket.CONNECTING||s.readyState===WebSocket.OPEN)s.close();}catch(_){}
 });
 sockets.length=0;
 for(let i=0;i<symbols.length;i+=150){
  const group=symbols.slice(i,i+150),streams=group.map(s=>s.toLowerCase()+"@kline_5m").join("/");
  const wsProtocol=location.protocol==="https:"?"wss:":"ws:";
  const ws=new WebSocket(wsProtocol+"//"+location.host+"/ws/binance/stream?streams="+streams);
  ws.lastMessageAt=Date.now();
  sockets.push(ws);
  ws.onopen=()=>{if(gen===generation){ws.lastMessageAt=Date.now();status("WebSocket подключён · "+symbols.length+" пар · 5m закрытые свечи");}};
  ws.onmessage=e=>{
   if(gen!==generation)return;
   ws.lastMessageAt=Date.now();
   try{
    const packet=JSON.parse(e.data),k=packet.data?.k;
    if(!k||!k.x)return;
    const candle={t:+k.t,o:+k.o,h:+k.h,l:+k.l,c:+k.c,v:+k.q,closed:true};
    merge(k.s,candle);
    analyze(k.s);
   }catch(err){console.warn("Formation stream:",err);}
  };
  ws.onerror=()=>{if(gen===generation)status("Ошибка WebSocket формаций · ожидается переподключение");};
  ws.onclose=event=>{
   if(gen!==generation)return;
   console.warn("Formation WebSocket closed; scheduling one shared reconnect.",{code:event.code,reason:event.reason||"no reason",clean:event.wasClean});
   scheduleStreamReconnect(gen,"Поток WebSocket закрыт · единое переподключение через 5 секунд");
  };
 }
}
let candleSyncBusy=false;
async function syncLatestCandles(){
 if(candleSyncBusy||seeding||!symbols.length||restPaused)return;
 candleSyncBusy=true;
 const syncSymbols=symbols.filter(symbol=>(history.get(symbol)||[]).filter(x=>x.closed).length>=120);
 let index=0,updated=0,failed=0;
 try{
  const workers=Array.from({length:4},async()=>{
   while(index<syncSymbols.length){
    const symbol=syncSymbols[index++];
    try{
     const rows=await requestBinance("/fapi/v1/klines?symbol="+encodeURIComponent(symbol)+"&interval=5m&limit=3");
     const before=(history.get(symbol)||[]).filter(x=>x.closed).at(-1)?.t??-1;
     for(const row of rows){
      const candle={t:+row[0],o:+row[1],h:+row[2],l:+row[3],c:+row[4],v:+row[7],closed:+row[6]<Date.now()};
      merge(symbol,candle);
     }
     const after=(history.get(symbol)||[]).filter(x=>x.closed).at(-1)?.t??-1;
     if(after>before){analyze(symbol,true);updated++;}
    }catch(error){
     failed++;
     if(error.rateLimited||restPaused)break;
     console.warn("Formation REST candle sync failed:",symbol,error);
    }
    if(index%25===0)status("Резервная синхронизация свечей · "+index+" / "+syncSymbols.length);
   }
  });
  await Promise.all(workers);
  renderEntrySetups();
  status(restPaused
   ?"REST-синхронизация остановлена ограничением Binance · WebSocket продолжает работу"
   :"Резервная синхронизация завершена · обновлено пар: "+updated+" / "+syncSymbols.length+(failed?" · ошибок: "+failed:""));
 }catch(error){
  console.error("Formation REST sync failed:",error);
  status("Ошибка резервной синхронизации свечей · подробности в Console");
 }finally{
  candleSyncBusy=false;
 }
}
function checkFormationStreamHealth(){
 if(!symbols.length||!sockets.length||streamRecoveryBusy)return;
 // Не считать отдельный тихий поток зависшим: у малоликвидных пар
 // могут долго не приходить события. Переподключаемся только если
 // ВСЕ соединения открыты, но ни одно не получает данные 8 минут.
 // Если закрылась хотя бы одна часть комбинированного потока, восстанавливаем весь набор одним таймером.
 if(sockets.some(ws=>ws.readyState===WebSocket.CLOSED)){
  scheduleStreamReconnect(generation,"Обнаружено закрытое соединение WebSocket · восстановление потока");
  return;
 }
 if(sockets.some(ws=>ws.readyState!==WebSocket.OPEN))return;
 const now=Date.now();
 const stale=sockets.filter(ws=>now-(ws.lastMessageAt||0)>8*60*1000);
 if(stale.length!==sockets.length)return;
 if(now-lastStreamRecoveryAt<15*60*1000)return;
 streamRecoveryBusy=true;
 lastStreamRecoveryAt=now;
 console.warn("All Formation WebSocket streams are stale; reconnecting and starting REST candle recovery.",{
  staleSockets:stale.length,totalSockets:sockets.length,
  staleMinutes:Math.round(Math.max(...stale.map(ws=>now-(ws.lastMessageAt||0)))/60000)
 });
 status("Нет данных во всех потоках WebSocket более 8 минут · переподключение и проверка свечей через REST");
 connect();
 if(restPaused){
  status("WebSocket переподключён · REST недоступен из-за ограничения Binance");
  streamRecoveryBusy=false;
  return;
 }
 syncLatestCandles().finally(()=>{streamRecoveryBusy=false;});
}
async function seed(){
 if(seeding)return;
 seeding=true;
 let done=0,failed=0;
 if(!symbols.includes("BTCUSDT"))symbols.unshift("BTCUSDT");
 let seedSymbols=[...symbols];
 try{
  const tickers=await requestBinance("/fapi/v1/ticker/24hr");
  const liquid=new Set((Array.isArray(tickers)?tickers:[])
   .filter(x=>Number(x.quoteVolume||0)>=10000000)
   .map(x=>x.symbol));
  for(const item of tickers||[]){
   const value=Number(item.quoteVolume);
   if(item.symbol&&Number.isFinite(value))quoteVolumes.set(item.symbol,value);
  }
  // Активные карточки обязательно получают собственную историю 5m,
  // даже если WebSocket уже успел накопить 120+ свечей или символ не попал
  // в обычный список первичного сканирования. Иначе восстановленный сигнал
  // остаётся без данных для проверки часового уровня отмены.
  const activeEntrySymbols=[...entrySetups.keys()];
  const seedPool=[...new Set([...symbols,...activeEntrySymbols])];
  seedSymbols=seedPool.filter(symbol=>
   activeEntrySymbols.includes(symbol)||
   (liquid.has(symbol)&&(history.get(symbol)||[]).filter(x=>x.closed).length<120)
  );
  if(liquid.has("BTCUSDT"))seedSymbols=["BTCUSDT",...seedSymbols.filter(symbol=>symbol!=="BTCUSDT")];
  status("История: отобрано "+seedSymbols.length+" из "+symbols.length+" пар по обороту ≥10 млн USDT. Запросы выполняются последовательно.");
 }catch(error){
  console.warn("Liquidity filter unavailable; initial history seed stopped:",error);
  seeding=false;
  status("Не удалось получить список ликвидных пар. Историческая загрузка остановлена; WebSocket продолжает работу.");
  return;
 }
 for(const symbol of seedSymbols){
  try{
   const rows=await getHistory(symbol);
   const map=new Map(rows.map(r=>[+r[0],{t:+r[0],o:+r[1],h:+r[2],l:+r[3],c:+r[4],v:+r[7],closed:+r[6]<Date.now()}]));
   try{dailyHistory.set(symbol,await getDailyHistory(symbol));}
   catch(dailyError){console.warn("Daily context unavailable:",symbol,dailyError);dailyHistory.set(symbol,[]);}
   (history.get(symbol)||[]).forEach(c=>map.set(c.t,c));
   history.set(symbol,[...map.values()].sort((a,b)=>a.t-b.t).slice(-LIMIT));
  }catch(error){
   failed++;
   console.warn("Formation seed failed:",symbol,error);
   if(error.rateLimited||restPaused){
    status("REST-загрузка приостановлена из-за лимита Binance. Новые свечи продолжают поступать через WebSocket.");
    break;
   }
  }
  done++;
  if(done%10===0||done===seedSymbols.length)status("История: "+done+" / "+seedSymbols.length+(failed?" · ошибок "+failed:"")+" · WebSocket обновляет новые свечи");
  analyze(symbol,true);
  if(symbol==="BTCUSDT"){
   for(const [entrySymbol,setup] of entrySetups){
    const bars=history.get(entrySymbol);
    if(bars)setup.btcCorrelation=calculateBtcCorrelation(entrySymbol,bars);
   }
   renderEntrySetups();
  }
  await wait(500);
 }
 seeding=false;
 renderEntrySetups();
 if(!restPaused){
  status("Сканирование активно · "+(done-failed)+" ликвидных пар · WebSocket обновляет 5m свечи");
 }
}
function refreshAllEntrySetups(){
 if(entryRefreshBusy||seeding||!symbols.length)return;
 entryRefreshBusy=true;
 let index=0,failed=0;
 status("Автообновление точек входа: 0 / "+symbols.length);
 const finish=()=>{
  entryRefreshBusy=false;
  renderEntrySetups();
  status("Точки входа обновлены · "+(symbols.length-failed)+" пар"+(failed?" · ошибок анализа: "+failed:"")+".");
 };
 const runChunk=()=>{
  try{
   const end=Math.min(index+12,symbols.length);
   for(;index<end;index++){
    try{analyze(symbols[index],true);}
    catch(error){
     failed++;
     console.warn("Entry setup refresh failed:",symbols[index],error);
    }
   }
   if(index<symbols.length){
    status("Автообновление точек входа: "+index+" / "+symbols.length+(failed?" · ошибок: "+failed:""));
    setTimeout(runChunk,50);
   }else finish();
  }catch(error){
   console.error("Entry setup refresh batch failed:",error);
   finish();
  }
 };
 runChunk();
}
window.addEventListener("cryptochart:entries-opened",()=>{
 renderEntrySetups();
 refreshAllEntrySetups();
});

function start(list){if(started||!Array.isArray(list)||!list.length)return;started=true;symbols=[...new Set(list)];connect();refresh24hVolumes();setInterval(refresh24hVolumes,10*60*1000);refreshLivePrices();livePriceTimer=setInterval(refreshLivePrices,60000);setInterval(refreshAllEntrySetups,2*60*1000);streamHealthTimer=setInterval(checkFormationStreamHealth,60000);setInterval(()=>{if(!seeding&&symbols.some(symbol=>(history.get(symbol)||[]).filter(x=>x.closed).length<120))seed();},120000);restoreActiveEntrySetups().finally(()=>seed());}
window.addEventListener("cryptochart:symbols-ready",e=>start(e.detail?.symbols||[]));
for(const id of ["formationMinScore","formationTypeFilter","formationTfFilter","formationStageFilter","formationVolumeFilter"])$(id)?.addEventListener("change",render);
$("formationSymbolSearch")?.addEventListener("input",render);
$("refreshFormations")?.addEventListener("click",()=>{if(symbols.length){connect();status("WebSocket переподключён, история сохранена.");}});
$("refreshEntries")?.addEventListener("click",refreshAllEntrySetups);
})();
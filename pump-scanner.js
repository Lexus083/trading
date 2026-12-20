(() => {
"use strict";

const $ = id => document.getElementById(id);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const MIN_QUOTE_VOLUME = 10_000_000;
const MAX_SYMBOLS = 140;
const KLINE_LIMIT = 1000;
const DAILY_LIMIT = 240;
const HOURLY_LIMIT = 240;
const REQUEST_GAP = 1150;
let symbols = [], started = false, scanning = false, lastRequestAt = 0;
let requestQueue = Promise.resolve(), latestResults = [], scanGeneration = 0;

function setStatus(value) {
  const node = $("pumpHistoryStatus");
  if (node) node.textContent = value;
}

function binance(path) {
  const task = requestQueue.then(async () => {
    const delay = Math.max(0, REQUEST_GAP - (Date.now() - lastRequestAt));
    if (delay) await wait(delay);
    lastRequestAt = Date.now();
    const base = location.hostname === "localhost" || location.hostname === "127.0.0.1" ? "/api/binance" : "https://fapi.binance.com";
    const response = await fetch(base + path, { cache: "no-store" });
    const body = await response.text();
    if (!response.ok) throw new Error("Binance HTTP " + response.status + (body ? ": " + body.slice(0, 120) : ""));
    return JSON.parse(body);
  });
  requestQueue = task.catch(() => {});
  return task;
}

function candle(row) {
  return { t:Number(row[0]), o:Number(row[1]), h:Number(row[2]), l:Number(row[3]), c:Number(row[4]), q:Number(row[7]), closed:Number(row[6]) < Date.now() };
}
function pct(a,b) { return b ? (a-b)/b*100 : 0; }
function avg(values) { return values.length ? values.reduce((a,b)=>a+b,0)/values.length : 0; }
function findDailyContext(rows) {
  const bars = rows.map(candle).filter(x=>x.closed);
  if (!bars.length) return null;
  const low = Math.min(...bars.map(x=>x.l)), last=bars[bars.length-1].c;
  return { low, distancePercent:pct(last,low), days:bars.length };
}

// Global phase is read on 1h as taught in lesson 17. 5m is used only to detail
// the impulse and the shelves; a local timeframe does not override the hourly context.
function hourlyPhase(rows) {
  const b=rows.map(candle).filter(x=>x.closed);
  if (b.length<8) return {label:"Недостаточно 1H",trendBars:0,rangePercent:null};
  const recent=b.slice(-8), last=recent[recent.length-1];
  let rising=0, falling=0;
  for(let i=1;i<recent.length;i++){
    if(recent[i].h>recent[i-1].h && recent[i].l>recent[i-1].l) rising++;
    if(recent[i].h<recent[i-1].h && recent[i].l<recent[i-1].l) falling++;
  }
  const highs=recent.slice(-4).map(x=>x.h), lows=recent.slice(-4).map(x=>x.l);
  const range=(Math.max(...highs)-Math.min(...lows))/last.c*100;
  const nearHigh=(Math.max(...highs)-last.c)/last.c*100 < 1.5;
  if(falling>=3) return {label:"Выход / дамп",trendBars:falling,rangePercent:range};
  if(rising>=3 && nearHigh) return {label:"Участие",trendBars:rising,rangePercent:range};
  if(rising>=2) return {label:"Участие · ослабевает",trendBars:rising,rangePercent:range};
  return {label:"Накопление / реализация",trendBars:Math.max(rising,falling),rangePercent:range};
}

function detectPumpShelf(source,currentPrice,daily,hourly) {
  const bars=source.map(candle).filter(x=>x.closed);
  if(bars.length<100) return null;
  let best=null;
  const first=Math.max(0,bars.length-850);
  for(let start=first;start<bars.length-12;start++){
    const base=bars[start].l;
    if(!(base>0)) continue;
    let peak=base, peakIndex=-1;
    for(let end=start+3;end<=Math.min(bars.length-8,start+30);end++){
      if(bars[end].h>peak){peak=bars[end].h;peakIndex=end;}
      const rise=pct(peak,base);
      if(rise<8 || peakIndex<0) continue;
      const impulse=bars.slice(start,peakIndex+1);
      const preBase=bars.slice(Math.max(0,start-24),start);
      const baseVolume=avg(preBase.map(x=>x.q));
      const impulseVolume=avg(impulse.map(x=>x.q));
      const volumeRatio=baseVolume>0?impulseVolume/baseVolume:0;
      const breakout=preBase.length>=8?peak>Math.max(...preBase.map(x=>x.h))*1.001:true;
      if(!breakout) continue;
      let cursor=peakIndex+1,shelves=[],broken=0,lastHigh=peak;
      while(cursor<bars.length-3 && shelves.length<8){
        let candidate=null;
        for(let len=3;len<=12 && cursor+len<=bars.length;len++){
          const part=bars.slice(cursor,cursor+len);
          const low=Math.min(...part.map(x=>x.l)),high=Math.max(...part.map(x=>x.h));
          const width=pct(high,low),retrace=(lastHigh-low)/(lastHigh-base);
          const overlaps=part.slice(1).filter((x,i)=>x.l<=part[i].h&&x.h>=part[i].l).length;
          const supportTests=part.filter(x=>x.l<=low*1.003&&x.c>low).length;
          if(width<=Math.max(1.4,rise*.22)&&retrace>=0&&retrace<=.48&&overlaps>=Math.max(1,Math.floor(len*.25))){
            candidate={start:cursor,end:cursor+len-1,low,high,len,overlaps,supportTests};break;
          }
        }
        if(!candidate) break;
        const prior=shelves[shelves.length-1];
        if(prior&&candidate.low<prior.low*.985){broken++;break;}
        shelves.push(candidate);lastHigh=Math.max(lastHigh,candidate.high);cursor=candidate.end+1;
        while(cursor<bars.length-3&&bars[cursor].h>lastHigh*1.003){lastHigh=Math.max(lastHigh,bars[cursor].h);cursor++;}
      }
      const firstShelf=shelves[0];if(!firstShelf)continue;
      const recentLow=Math.min(...bars.slice(firstShelf.start).map(x=>x.l));
      const maxAfter=Math.max(...bars.slice(peakIndex).map(x=>x.h));
      const retracement=(maxAfter-recentLow)/Math.max(maxAfter-base,1e-12)*100;
      const lastShelf=shelves[shelves.length-1],ageBars=bars.length-1-lastShelf.end;
      const currentVsShelf=currentPrice<lastShelf.low?"Ниже полочки":currentPrice>lastShelf.high?"Выше полочки":"В диапазоне полочки";
      const recentBars=bars.slice(Math.max(0,bars.length-12));
      const recentLowerLows=recentBars.slice(1).filter((x,i)=>x.l<recentBars[i].l*.995).length;
      // Continuation is separate from the original impulse: look for a fresh
      // extension, a rising base and preservation of the impulse's first shelf.
      const recentHigh=Math.max(...recentBars.map(x=>x.h));
      const priorHalfLow=Math.min(...recentBars.slice(0,6).map(x=>x.l));
      const latestHalfLow=Math.min(...recentBars.slice(6).map(x=>x.l));
      const freshContinuation=recentHigh>lastShelf.high*1.003;
      const higherBase=latestHalfLow>priorHalfLow*1.002;
      const lastClosedPrice=bars[bars.length-1].c;
      const lastShelfBroken=lastClosedPrice<lastShelf.low*.985;
      const mainSupportBroken=lastClosedPrice<firstShelf.low*.985;
      const supportHeld=!lastShelfBroken&&latestHalfLow>=lastShelf.low*.985;
      const active=!lastShelfBroken&&(ageBars<=12||freshContinuation||higherBase)&&supportHeld&&recentLowerLows<4;
      // Derive phase and the adjacent explanation from the same closed-candle support state.
      const continuationStatus=mainSupportBroken?"Основная поддержка нарушена"
       :lastShelfBroken?"Последняя полочка нарушена · старшая поддержка сохранена"
       :freshContinuation&&higherBase?"Новый максимум · основание повышается"
       :freshContinuation?"Продолжение · обновлён максимум"
       :higherBase?"Продолжение · повышающийся минимум"
       :ageBars<=12&&supportHeld?"Новая полочка удерживается"
       :supportHeld?"Поддержка удерживается · нового импульса пока нет"
       :"Структура требует проверки";
      const realization=continuationStatus==="Основная поддержка нарушена";
      const weakening=!realization&&!active&&(lastShelfBroken||recentLowerLows>=4||ageBars>12);
      const phase=realization?"Реализация / срыв основной поддержки":active?"Участие":weakening?"Участие · ослабевает":"Исторический импульс";

      const stairCount=Math.max(0,shelves.length-1);
      const cleanShelves=shelves.filter((s,i)=>!i||s.low>=shelves[i-1].low*.985).length;
      const wickBars=bars.slice(Math.max(0,start-3),Math.min(bars.length,lastShelf.end+1));
      const extremeWick=wickBars.some(x=>(x.h-x.l)/Math.max(x.o,1e-12)*100>=30);

      // Do not confuse a new staircase with a classic pump when it follows
      // a major sell-off. Compare the impulse base with the highest price
      // in the preceding 24 hours (288 five-minute candles).
      const contextStart=Math.max(0,start-288);
      const priorBars=bars.slice(contextStart,start);
      const priorHigh=priorBars.length?Math.max(...priorBars.map(x=>x.h)):base;
      const preImpulseDrop=priorHigh>0?(priorHigh-base)/priorHigh*100:0;
      const recoveryAfterDump=priorBars.length>=24&&preImpulseDrop>=20;

      const type=recoveryAfterDump?"Восстановление после обвала":extremeWick?"Экстремальные хвосты · осторожно":broken>0||retracement>48?"Высокая волатильность":stairCount>=2&&retracement<=35?"Классический ступенчатый памп":"Памп · структура";
      const volumePoints=volumeRatio>=2?12:volumeRatio>=1.4?8:volumeRatio>=1.1?4:0;
      const score=Math.max(0,Math.min(99,Math.round(24+Math.min(24,rise*.45)+Math.min(18,stairCount*6)+Math.min(12,cleanShelves*3)+volumePoints-Math.min(25,retracement*.35)-broken*12-(extremeWick?15:0)-(realization?18:0)-(ageBars>24?Math.min(18,(ageBars-24)*.35):0))));
      const item={pumpPercent:rise,shelfLow:lastShelf.low,shelfHigh:lastShelf.high,mainSupportLow:firstShelf.low,supportTests:shelves.reduce((n,s)=>n+s.supportTests,0),pullbackPercent:retracement,currentVsShelf,continuationStatus,shelfTime:bars[lastShelf.end].t,impulseTime:bars[peakIndex].t,dailyDistancePercent:daily?.distancePercent??null,score,shelfBars:lastShelf.len,phase,localPhase:phase,globalContext:hourly.label,type,stairs:stairCount,freshContinuation,higherBase,supportHeld,lastShelfBroken,mainSupportBroken,hourlyTrendBars:hourly.trendBars,extremeWick,brokenShelves:broken,volumeRatio,ageBars,active,preImpulseDrop,recoveryAfterDump};
      if(!best||(item.active&&!best.active)||(item.active===best.active&&item.score>best.score)||(item.active===best.active&&item.score===best.score&&item.shelfTime>best.shelfTime))best=item;
    }
  }
  return best;
}

function formatPrice(v){return Number(v).toLocaleString("ru-RU",{maximumFractionDigits:v>=1000?2:v>=1?5:8});}
function formatPercent(v){return Number(v).toLocaleString("ru-RU",{maximumFractionDigits:2})+"%";}

function render(){
  const body=$("pumpHistoryBody"); if(!body)return;
  const query=($("pumpHistorySearch")?.value||"").trim().toUpperCase();
  const sort=$("pumpHistorySort")?.value||"score";
  const rows=latestResults.filter(x=>x.symbol.includes(query));
  rows.sort((a,b)=>sort==="pump"?b.pumpPercent-a.pumpPercent:sort==="recent"?b.shelfTime-a.shelfTime:b.score-a.score);
  body.innerHTML="";
  if(!rows.length){
    const tr=document.createElement("tr"),td=document.createElement("td");
    td.colSpan=10;td.className="volume-empty";
    td.textContent=scanning?"Сканирование продолжается...":"Подходящих конструкций пока не найдено.";
    tr.appendChild(td);body.appendChild(tr);
  }
  for(const x of rows){
    const tr=document.createElement("tr");
    const values=[x.symbol,"+"+formatPercent(x.pumpPercent),formatPrice(x.shelfLow)+" – "+formatPrice(x.shelfHigh)+" · "+x.shelfBars+" свечей",
      x.supportTests+" · ступеней "+x.stairs,formatPercent(x.pullbackPercent),x.dailyDistancePercent==null?"Нет данных":formatPercent(x.dailyDistancePercent),
      x.localPhase+" · "+x.currentVsShelf,x.continuationStatus+" ("+formatPrice(x.mainSupportLow)+") · объём импульса "+x.volumeRatio.toFixed(1)+"×",x.globalContext,x.type+" · "+x.score+"/99"];
    values.forEach((v,i)=>{const td=document.createElement("td");td.textContent=v;if(i===0)td.style.fontWeight="700";if(i===6||i===7)td.className="pump-state";tr.appendChild(td);});
    tr.style.cursor="pointer";
    tr.title="Открыть актив на графике 5m";
    tr.addEventListener("click",()=>window.openFormationOnChart?.({symbol:x.symbol,tf:"5m"}));
    body.appendChild(tr);
  }
  const count=$("pumpHistoryCount");if(count)count.textContent="Найдено конструкций: "+rows.length+" · из "+latestResults.length;
}

async function scan(){
  if(scanning||!symbols.length)return;
  scanning=true;const generation=++scanGeneration;latestResults=[];render();
  try{
    setStatus("Получаем обороты фьючерсов...");
    const tickers=await binance("/fapi/v1/ticker/24hr");
    const liquid=(Array.isArray(tickers)?tickers:[]).filter(x=>symbols.includes(x.symbol)&&Number(x.quoteVolume)>=MIN_QUOTE_VOLUME)
      .sort((a,b)=>Number(b.quoteVolume)-Number(a.quoteVolume)).slice(0,MAX_SYMBOLS);
    let completed=0;const results=[];
    for(const ticker of liquid){
      if(generation!==scanGeneration)return;
      try{
        const [dailyRows,hourlyRows,intradayRows]=await Promise.all([
          binance("/fapi/v1/klines?symbol="+ticker.symbol+"&interval=1d&limit="+DAILY_LIMIT),
          binance("/fapi/v1/klines?symbol="+ticker.symbol+"&interval=1h&limit="+HOURLY_LIMIT),
          binance("/fapi/v1/klines?symbol="+ticker.symbol+"&interval=5m&limit="+KLINE_LIMIT)
        ]);
        const daily=findDailyContext(dailyRows),hourly=hourlyPhase(hourlyRows);
        const structure=detectPumpShelf(intradayRows,Number(ticker.lastPrice),daily,hourly);
        if(structure)results.push({symbol:ticker.symbol,quoteVolume:Number(ticker.quoteVolume),...structure});
      }catch(error){console.warn("Historical pump scan failed:",ticker.symbol,error);}
      completed++;
      if(completed%5===0||completed===liquid.length){
        setStatus("Проверено "+completed+" / "+liquid.length+" ликвидных пар · найдено "+results.length);
        latestResults=[...results];render();
      }
    }
    latestResults=results;
    const updated=$("pumpHistoryUpdated");
    if(updated)updated.textContent="Обновлено: "+new Date().toLocaleString("ru-RU")+" · оборот от 10 млн USDT · 1H контекст + 5m полочки";
    setStatus("Сканирование завершено · проверено "+completed+" пар · найдено "+results.length+" конструкций");
    render();
  }catch(error){console.error("Historical pump scan failed:",error);setStatus("Ошибка сканирования: "+error.message);}
  finally{scanning=false;render();}
}
function start(list){
  if(started||!Array.isArray(list)||!list.length)return;
  started=true;symbols=[...new Set(list)];
  setStatus("Список пар загружен · открой вкладку для запуска сканирования");
}
window.addEventListener("cryptochart:symbols-ready",event=>start(event.detail?.symbols||[]));
$("pumpHistoryRefresh")?.addEventListener("click",scan);
$("pumpHistorySearch")?.addEventListener("input",render);
$("pumpHistorySort")?.addEventListener("change",render);
document.querySelector('[data-main-tab="pumpHistory"]')?.addEventListener("click",()=>{if(!latestResults.length&&!scanning)scan();});
})();
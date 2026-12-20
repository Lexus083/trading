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
  for(let start=first;start<bars.length-20;start++){
    const base=bars[start].l;
    if(!(base>0)) continue;
    let peak=base, peakIndex=-1;
    for(let end=start+3;end<=Math.min(bars.length-8,start+30);end++){
      if(bars[end].h>peak){peak=bars[end].h;peakIndex=end;}
      const rise=pct(peak,base);
      if(rise<8 || peakIndex<0) continue;
      // A shelf forms after the impulse: compact overlapping candles that hold support.
      for(let len=4;len<=18 && peakIndex+len<bars.length;len++){
        const shelf=bars.slice(peakIndex+1,peakIndex+1+len);
        if(shelf.length!==len) continue;
        const low=Math.min(...shelf.map(x=>x.l)), high=Math.max(...shelf.map(x=>x.h));
        const width=pct(high,low), pullback=(peak-low)/(peak-base);
        if(width>Math.max(1.2,rise*.48) || pullback>.58 || pullback<-.08) continue;
        const tolerance=Math.max((high-low)*.18,low*.0015);
        const tests=shelf.filter(x=>Math.abs(x.l-low)<=tolerance || (x.l<=low+tolerance && x.c>low)).length;
        const overlaps=shelf.slice(1).filter((x,i)=>x.l<=shelf[i].h && x.h>=shelf[i].l).length;
        if(tests<2 || overlaps<Math.max(1,Math.floor(len*.25))) continue;

        const after=bars.slice(peakIndex+1,Math.min(bars.length,peakIndex+1+len));
        const broken=after.filter(x=>x.c<low*(1-.012)).length;
        const deepest=pct(Math.min(...after.map(x=>x.l)),peak)*-1;
        const wickBars=bars.slice(Math.max(0,peakIndex-12),Math.min(bars.length,peakIndex+len+1));
        const extremeWick=wickBars.some(x=>(x.h-x.l)/Math.max(x.o,1e-12)*100>=30);
        const shelfCount=countStairs(bars,start,peakIndex);
        const currentState=currentPrice<low?"Ниже полочки":currentPrice>high?"Выше полочки":"В диапазоне полочки";
        const classic=broken===0 && pullback<=.35 && shelfCount>=1;
        const type=extremeWick?"Экстремальные хвосты · осторожно":broken>=2 || pullback>.45?"Высокая волатильность":classic?"Классический ступенчатый памп":"Памп · полочка";
        const phase=broken>=2?"Реализация / срыв поддержки":currentPrice<low?"Полочка пробита":hourly.label;
        // Score rewards a clean stair-step impulse, repeated support tests and overlap;
        // it penalizes deep retracement, shelf breaks and extreme wicks to avoid score saturation.
        const score=Math.max(0,Math.min(99,Math.round(28+Math.min(24,rise*.55)+Math.min(16,tests*4)+Math.min(12,overlaps*1.5)+Math.min(10,shelfCount*3)-pullback*25-broken*9-(extremeWick?18:0))));
        const item={pumpPercent:rise,shelfLow:low,shelfHigh:high,supportTests:tests,pullbackPercent:pullback*100,
          currentVsShelf:currentState,shelfTime:shelf[shelf.length-1].t,impulseTime:bars[peakIndex].t,
          dailyDistancePercent:daily?.distancePercent??null,score,shelfBars:len,phase,type,stairs:shelfCount,
          hourlyTrendBars:hourly.trendBars,extremeWick,brokenShelves:broken};
        if(!best || item.score>best.score || (item.score===best.score && item.shelfTime>best.shelfTime)) best=item;
      }
    }
  }
  return best;
}

function countStairs(bars,start,end){
  // Count successive rising swing legs separated by pauses; no indicator is used.
  let count=0, legLow=bars[start].l, legHigh=bars[start].h, paused=false;
  for(let i=start+1;i<=end;i++){
    const x=bars[i];
    if(x.h>legHigh){if(paused) count++;legHigh=x.h;paused=false;}
    if(x.c<legHigh*.995) paused=true;
    if(x.l<legLow) legLow=x.l;
  }
  return count;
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
    td.colSpan=8;td.className="volume-empty";
    td.textContent=scanning?"Сканирование продолжается...":"Подходящих конструкций пока не найдено.";
    tr.appendChild(td);body.appendChild(tr);
  }
  for(const x of rows){
    const tr=document.createElement("tr");
    const values=[x.symbol,"+"+formatPercent(x.pumpPercent),formatPrice(x.shelfLow)+" – "+formatPrice(x.shelfHigh)+" · "+x.shelfBars+" свечей",
      x.supportTests+" · ступеней "+x.stairs,formatPercent(x.pullbackPercent),x.dailyDistancePercent==null?"Нет данных":formatPercent(x.dailyDistancePercent),
      x.phase+" · "+x.currentVsShelf,x.type+" · "+x.score+"/99"];
    values.forEach((v,i)=>{const td=document.createElement("td");td.textContent=v;if(i===0)td.style.fontWeight="700";if(i===6||i===7)td.className="pump-state";tr.appendChild(td);});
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
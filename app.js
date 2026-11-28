/* CryptoChart — front-end demo.
   Add your Supabase project URL and anon/publishable key below.
   Never put a Supabase service_role key in browser code. */
const SUPABASE_URL = "https://YOUR-PROJECT.supabase.co";
const SUPABASE_ANON_KEY = "YOUR_SUPABASE_ANON_KEY";

const $ = (id) => document.getElementById(id);
const chartEl = $("chart");
const canvas = $("drawingCanvas");
const ctx = canvas.getContext("2d");
const supabaseConfigured = SUPABASE_URL.startsWith("https://") &&
  !SUPABASE_URL.includes("YOUR-PROJECT") && !SUPABASE_ANON_KEY.includes("YOUR_");
const supabase = supabaseConfigured && window.supabase
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

let symbol = "BTCUSDT", interval = "1d", candles = [], drawings = [];
let activeTool = "cursor", pendingPoint = null, previewPoint = null;
let currentColor = "#f0b90b", user = null, series, volumeSeries, chart;
let saveTimer = null;

const intervalLabels = { "1m":"1м", "5m":"5м", "15m":"15м", "1h":"1ч", "4h":"4ч", "1d":"1Д" };
const names = {BTCUSDT:"Bitcoin / TetherUS",ETHUSDT:"Ethereum / TetherUS",BNBUSDT:"BNB / TetherUS",SOLUSDT:"Solana / TetherUS",XRPUSDT:"XRP / TetherUS",DOGEUSDT:"Dogecoin / TetherUS",ADAUSDT:"Cardano / TetherUS",LINKUSDT:"Chainlink / TetherUS"};

function toast(message) {
  const el = $("toast"); el.textContent = message; el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2600);
}
function setStatus(text, good=false) {
  $("connectionStatus").textContent = text;
  $("connectionStatus").style.color = good ? "#0ecb81" : "#848e9c";
}
function initChart() {
  chart = LightweightCharts.createChart(chartEl, {
    autoSize: true,
    layout: { background: { type: "solid", color: "#0b0e11" }, textColor: "#aeb5c2", fontSize: 11 },
    grid: { vertLines: { color: "#202630" }, horzLines: { color: "#202630" } },
    rightPriceScale: { borderColor: "#303744", scaleMargins: {top:0.08,bottom:0.22} },
    timeScale: { borderColor: "#303744", timeVisible: true, secondsVisible: false, rightOffset: 5 },
    crosshair: { vertLine: { color: "#596273", width: 1, style: 2 }, horzLine: { color: "#596273", width: 1, style: 2 } },
    localization: { locale: "ru-RU" }
  });
  series = chart.addSeries(LightweightCharts.CandlestickSeries, {
    upColor:"#0ecb81", downColor:"#f6465d", borderUpColor:"#0ecb81",
    borderDownColor:"#f6465d", wickUpColor:"#0ecb81", wickDownColor:"#f6465d"
  });
  volumeSeries = chart.addSeries(LightweightCharts.HistogramSeries, {
    priceFormat:{type:"volume"}, priceScaleId:"volume",
    lastValueVisible:false, priceLineVisible:false
  });
  chart.priceScale("volume").applyOptions({scaleMargins:{top:0.82,bottom:0}, visible:false});
  chart.subscribeCrosshairMove(param => {
    if (!param || !param.time || !param.seriesData) return;
    const d = param.seriesData.get(series); if (!d) return;
    $("ohlc").textContent = `О ${fmt(d.open)}  М ${fmt(d.high)}  М ${fmt(d.low)}  З ${fmt(d.close)}`;
  });
  new ResizeObserver(() => resizeCanvas()).observe(chartEl);
  resizeCanvas();
}
function fmt(v) { return Number(v).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2}); }
function resizeCanvas() {
  const rect = chartEl.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1,Math.floor(rect.width*dpr)); canvas.height = Math.max(1,Math.floor(rect.height*dpr));
  canvas.style.width = rect.width+"px"; canvas.style.height = rect.height+"px";
  ctx.setTransform(dpr,0,0,dpr,0,0); drawAll();
}
async function loadMarket() {
  $("chartLoading").classList.remove("hidden");
  try {
    const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=500`;
    const res = await fetch(url); if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
    const raw = await res.json();
    candles = raw.map(k => ({time:Math.floor(k[0]/1000),open:+k[1],high:+k[2],low:+k[3],close:+k[4],volume:+k[5]}));
    series.setData(candles);
    volumeSeries.setData(candles.map(c=>({time:c.time,value:c.volume,color:c.close>=c.open?"#0ecb8155":"#f6465d55"})));
    chart.timeScale().fitContent();
    const last = candles[candles.length-1], first = candles[0];
    $("lastPrice").textContent = fmt(last.close);
    const change = ((last.close-first.open)/first.open*100);
    $("priceChange").textContent = `${change>=0?"+":""}${change.toFixed(2)}%`;
    $("priceChange").style.color = change>=0?"#0ecb81":"#f6465d";
    $("symbolTitle").textContent = symbol; $("chartSymbol").textContent = names[symbol] || symbol;
    $("chartInterval").textContent = intervalLabels[interval];
    $("ohlc").textContent = `О ${fmt(last.open)}  М ${fmt(last.high)}  М ${fmt(last.low)}  З ${fmt(last.close)}`;
    setStatus("Binance подключён",true);
  } catch (e) {
    console.error(e); setStatus("Ошибка загрузки данных");
    toast("Не удалось получить свечи Binance. Проверьте соединение или доступность API.");
  } finally { $("chartLoading").classList.add("hidden"); drawAll(); }
}

function pointFromEvent(e) {
  const r = canvas.getBoundingClientRect(), x=e.clientX-r.left, y=e.clientY-r.top;
  const time = chart.timeScale().coordinateToTime(x);
  const price = series.coordinateToPrice(y);
  if (time == null || price == null) return null;
  return {time: typeof time === "number" ? time : time.timestamp ?? time, price};
}
function xy(point) {
  if (!point) return null;
  const x = chart.timeScale().timeToCoordinate(point.time);
  const y = series.priceToCoordinate(point.price);
  return x == null || y == null ? null : {x,y};
}
function drawLine(a,b,color,width=2,dash=[]) {
  const A=xy(a), B=xy(b); if(!A||!B)return;
  ctx.save();ctx.strokeStyle=color;ctx.lineWidth=width;ctx.setLineDash(dash);
  ctx.beginPath();ctx.moveTo(A.x,A.y);ctx.lineTo(B.x,B.y);ctx.stroke();ctx.restore();
}
function drawOne(d, preview=false) {
  const color=d.color||"#f0b90b"; ctx.save();ctx.strokeStyle=color;ctx.fillStyle=color;
  if(d.type==="horizontal"){
    const p=series.priceToCoordinate(d.a.price); if(p!=null){ctx.lineWidth=1.5;ctx.setLineDash([6,4]);ctx.beginPath();ctx.moveTo(0,p);ctx.lineTo(canvas.clientWidth,p);ctx.stroke();ctx.setLineDash([]);ctx.font="11px Arial";ctx.fillText(d.a.price.toFixed(2),8,p-5);}
  } else if(d.type==="trend") drawLine(d.a,d.b,color,2);
  else if(d.type==="ray"){
    const A=xy(d.a),B=xy(d.b);if(A&&B){const dx=B.x-A.x,dy=B.y-A.y,scale=Math.max(canvas.clientWidth/Math.max(1,Math.abs(dx)),canvas.clientHeight/Math.max(1,Math.abs(dy)));drawLine(d.a,{time:d.a.time+dx*scale,price:d.a.price-dy*scale*0.000001},color);}
    if(A&&B){ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(A.x,A.y);ctx.lineTo(B.x,B.y);ctx.stroke();}
  } else if(d.type==="rectangle"){
    const A=xy(d.a),B=xy(d.b);if(A&&B){ctx.globalAlpha=.13;ctx.fillRect(A.x,A.y,B.x-A.x,B.y-A.y);ctx.globalAlpha=1;ctx.lineWidth=1.5;ctx.strokeRect(A.x,A.y,B.x-A.x,B.y-A.y);}
  }
  ctx.restore();
}
function drawAll() {
  if(!ctx||!chart)return;
  ctx.clearRect(0,0,canvas.clientWidth,canvas.clientHeight);
  drawings.forEach(d=>drawOne(d));
  if(pendingPoint&&previewPoint){
    const d={type:activeTool,a:pendingPoint,b:previewPoint,color:currentColor};
    if(activeTool==="horizontal") drawOne({type:"horizontal",a:pendingPoint,color:currentColor},true);
    else drawOne(d,true);
  }
}
function setTool(tool) {
  activeTool=tool;pendingPoint=null;previewPoint=null;
  document.querySelectorAll(".draw-tool[data-tool]").forEach(b=>b.classList.toggle("active",b.dataset.tool===tool));
  canvas.style.pointerEvents=tool==="cursor"?"none":"auto";
  canvas.style.cursor=tool==="cursor"?"default":"crosshair";drawAll();
}
canvas.addEventListener("pointermove",e=>{if(pendingPoint){previewPoint=pointFromEvent(e);drawAll();}});
canvas.addEventListener("pointerdown",e=>{
  if(activeTool==="cursor")return;
  const p=pointFromEvent(e);if(!p)return;
  if(activeTool==="horizontal"){drawings.push({id:crypto.randomUUID(),type:"horizontal",a:p,color:currentColor});finishDrawing();return;}
  if(!pendingPoint){pendingPoint=p;previewPoint=p;drawAll();}
  else{drawings.push({id:crypto.randomUUID(),type:activeTool,a:pendingPoint,b:p,color:currentColor});finishDrawing();}
});
function finishDrawing(){pendingPoint=null;previewPoint=null;drawAll();renderDrawingList();scheduleSave();}
function renderDrawingList(){
  $("drawingCount").textContent=`Рисунков: ${drawings.length}`;
  const list=$("drawingList");list.innerHTML="";
  if(!drawings.length){list.innerHTML='<p class="muted small">Пока нет рисунков</p>';return;}
  drawings.forEach((d,i)=>{
    const row=document.createElement("div");row.className="drawing-item";
    const sw=document.createElement("span");sw.className="drawing-swatch";sw.style.background=d.color;
    const name=document.createElement("span");name.className="drawing-name";name.textContent=`${i+1}. ${{horizontal:"Горизонтальная",trend:"Трендовая",ray:"Луч",rectangle:"Зона"}[d.type]||d.type}`;
    const del=document.createElement("button");del.className="drawing-delete";del.textContent="×";del.title="Удалить";
    del.onclick=()=>{drawings=drawings.filter(x=>x.id!==d.id);renderDrawingList();drawAll();scheduleSave();};
    row.append(sw,name,del);list.append(row);
  });
}
function scheduleSave(){clearTimeout(saveTimer);saveTimer=setTimeout(()=>saveDrawings(false),900);}
function localKey(){return `cryptochart:${symbol}:${interval}:${user?.id||"guest"}`;}
async function loadDrawings(){
  drawings=[];
  if(supabase&&user){
    const {data,error}=await supabase.from("chart_drawings").select("drawings").eq("user_id",user.id).eq("symbol",symbol).eq("interval",interval).maybeSingle();
    if(error){console.error(error);toast("Не удалось загрузить рисунки из Supabase");}
    else if(data?.drawings) drawings=data.drawings;
  } else {
    try{drawings=JSON.parse(localStorage.getItem(localKey())||"[]");}catch{drawings=[];}
  }
  renderDrawingList();drawAll();
}
async function saveDrawings(showMessage=true){
  if(supabase&&user){
    const {error}=await supabase.from("chart_drawings").upsert({
      user_id:user.id,symbol,interval,drawings,updated_at:new Date().toISOString()
    },{onConflict:"user_id,symbol,interval"});
    if(error){console.error(error);toast("Ошибка сохранения: "+error.message);return;}
    if(showMessage)toast("Рисунки сохранены в Supabase");
  } else {
    localStorage.setItem(localKey(),JSON.stringify(drawings));
    if(showMessage)toast(supabaseConfigured?"Войдите, чтобы сохранить на сервер":"Сохранено локально. Настройте Supabase для облачного хранения.");
  }
}
function openAuth(){ $("authModal").classList.remove("hidden"); }
function closeAuth(){ $("authModal").classList.add("hidden"); }
async function auth(action){
  if(!supabase){$("authMessage").textContent="Сначала укажите SUPABASE_URL и SUPABASE_ANON_KEY в app.js.";return;}
  const email=$("emailInput").value.trim(),password=$("passwordInput").value;
  if(!email||password.length<6){$("authMessage").textContent="Введите email и пароль (не менее 6 символов).";return;}
  const result=action==="login"
    ? await supabase.auth.signInWithPassword({email,password})
    : await supabase.auth.signUp({email,password});
  if(result.error){$("authMessage").textContent=result.error.message;return;}
  user=result.data.user;
  $("authMessage").textContent=action==="signup"&&!result.data.session?"Проверьте почту для подтверждения регистрации.":"Успешно!";
  updateAuthUI();await loadDrawings();setTimeout(closeAuth,700);
}
function updateAuthUI(){
  $("authOpen").textContent=user?"Аккаунт":"Войти";
  setStatus(user?`Вход: ${user.email}`:"Гостевой режим",!!user);
}

$("symbolSelect").addEventListener("change",async e=>{symbol=e.target.value;await loadMarket();await loadDrawings();});
$("timeframes").addEventListener("click",async e=>{const b=e.target.closest("button[data-interval]");if(!b)return;interval=b.dataset.interval;document.querySelectorAll("#timeframes button").forEach(x=>x.classList.toggle("active",x===b));await loadMarket();await loadDrawings();});
document.querySelectorAll(".draw-tool[data-tool]").forEach(b=>b.addEventListener("click",()=>setTool(b.dataset.tool)));
$("drawColor").addEventListener("input",e=>{currentColor=e.target.value;});
$("saveButton").onclick=()=>saveDrawings(true);
$("clearButton").onclick=()=>{if(!confirm("Удалить все рисунки на этом графике?"))return;drawings=[];renderDrawingList();drawAll();scheduleSave();};
$("undoButton").onclick=()=>{drawings.pop();renderDrawingList();drawAll();scheduleSave();};
$("fitButton").onclick=()=>chart.timeScale().fitContent();
$("authOpen").onclick=()=>user?toast(`Вы вошли как ${user.email}`):openAuth();
$("authClose").onclick=closeAuth;
$("authModal").addEventListener("click",e=>{if(e.target===$("authModal"))closeAuth();});
$("loginButton").onclick=()=>auth("login");$("signupButton").onclick=()=>auth("signup");

async function start(){
  initChart();await loadMarket();
  if(supabase){
    const {data}=await supabase.auth.getSession();user=data.session?.user||null;
    supabase.auth.onAuthStateChange(async(_event,session)=>{user=session?.user||null;updateAuthUI();await loadDrawings();});
  }
  updateAuthUI();await loadDrawings();
  // Refresh the currently forming candle without rebuilding the chart.
  setInterval(async()=>{
    try{
      const r=await fetch(`https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=2`);
      const k=await r.json();const last=k[k.length-1];
      const c={time:Math.floor(last[0]/1000),open:+last[1],high:+last[2],low:+last[3],close:+last[4],volume:+last[5]};
      series.update(c);volumeSeries.update({time:c.time,value:c.volume,color:c.close>=c.open?"#0ecb8155":"#f6465d55"});
      $("lastPrice").textContent=fmt(c.close);
    }catch(e){console.debug("Ticker refresh failed",e);}
  },15000);
}
start();

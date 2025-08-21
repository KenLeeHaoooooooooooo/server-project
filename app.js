/* ============================================================
 * Server Room Dashboard - app.js (Ultimate Flagship + NowTiles)
 * - 放大視窗：更細 X/Y 刻度 + 插值推算 + 自訂懸浮提示
 * - 主要圖與小圖全面使用 Chart.js 自適應（不手動寫像素）
 * - 保留：移動平均、異常偵測、警示中心、Now Tiles、匯出
 * ============================================================ */

/* -------------------- 快捷選擇器 -------------------- */
const $  = (s, r=document) => r.querySelector(s);
const $$ = (s, r=document) => Array.from(r.querySelectorAll(s));

/* -------------------- 基本工具 -------------------- */
function parseCSV(text){
  const lines = text.trim().split(/\r?\n/);
  if(lines.length<2) return {headers:[],rows:[]};
  const headers = lines[0].split(',').map(s=>s.trim());
  const rows = lines.slice(1).map(line=>{
    const cells = line.split(',').map(s=>s.trim());
    const o={}; headers.forEach((h,i)=>o[h]=cells[i]??""); return o;
  });
  return {headers, rows};
}
function normalizeRows(rows){
  return rows.map(r=>{
    const o={...r};
    const t=String(o.time||"");
    const d=/T/.test(t)? new Date(t): new Date(t.replace(" ","T"));
    o.time=d;
    Object.keys(o).forEach(k=>{
      if(k!=="time" && o[k]!=="" && !isNaN(o[k])) o[k]=Number(o[k]);
    });
    return o;
  }).filter(r=> r.time instanceof Date && !isNaN(r.time));
}
function detectNumericFields(rows){
  if(!rows.length) return [];
  const keys=Object.keys(rows[0]).filter(k=>k!=="time");
  return keys.filter(k=> rows.some(r=> typeof r[k]==="number" && !isNaN(r[k])));
}
function stats(rows, field){
  const v=rows.map(r=>r[field]).filter(n=> typeof n==="number" && !isNaN(n));
  if(!v.length) return {latest:"Err", min:"Err", max:"Err", avg:"Err"};
  const s=v.reduce((a,b)=>a+b,0);
  return {latest:v.at(-1), min:Math.min(...v), max:Math.max(...v), avg:s/v.length};
}
function fmt(x,d){
  if(x==="Err"||x==null||isNaN(x)) return "Err";
  const digits=typeof d==="number"? d : (Math.abs(x)>=100?0:Math.abs(x)>=10?1:2);
  return Number(x).toFixed(digits);
}
function nowStr(){
  const d=new Date(); const p=n=>String(n).padStart(2,"0");
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function debounce(fn, t=120){ let id=null; return (...args)=>{ clearTimeout(id); id=setTimeout(()=>fn(...args), t); }; }

/* --- 線性插值：游標所在時間的推算值（用於放大視窗懸浮顯示） --- */
function interpolateAt(labels, data, t) {
  if (!labels?.length || !data?.length) return { y: null, exact: false };
  const T = labels.map(d => (d instanceof Date ? d.getTime() : new Date(d).getTime()));
  const target = (t instanceof Date) ? t.getTime() : t;

  if (target <= T[0]) return { y: (data[0] ?? null), exact: target === T[0] };
  if (target >= T[T.length - 1]) {
    const last = data[data.length - 1];
    return { y: (last ?? null), exact: target === T[T.length - 1] };
  }
  let lo = 0, hi = T.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (T[mid] === target) return { y: (data[mid] ?? null), exact: true };
    if (T[mid] < target) lo = mid; else hi = mid;
  }
  const t0 = T[lo], t1 = T[hi];
  const y0 = data[lo], y1 = data[hi];
  if (typeof y0 !== "number" || typeof y1 !== "number" || isNaN(y0) || isNaN(y1)) {
    return { y: null, exact: false };
  }
  const w = (target - t0) / (t1 - t0);
  return { y: y0 + w * (y1 - y0), exact: false };
}

/* -------------------- 顏色（解析 CSS 變數） -------------------- */
function cssVar(name,fallback){ const v=getComputedStyle(document.documentElement).getPropertyValue(name).trim(); return v||fallback; }
const COLORS={ MAIN:"#58ffb5", SUB:"#ff6ac1", BAD:"#ff5c5c", GRID:"#2b324433", TICK:"#a6adbb" };
function refreshColors(){ COLORS.MAIN=cssVar("--line-green",COLORS.MAIN); COLORS.SUB=cssVar("--line-pink",COLORS.SUB); }

/* -------------------- 取消手動像素寫入 -------------------- */
function sizeCanvasToWrapper(_canvas){ /* no-op：交給 Chart.js 自適應 */ }

/* -------------------- 全域狀態 -------------------- */
const ST={
  raw:{}, fields:{}, view:{}, charts:{}, gauges:{},
  kpiEls:{},
  timeWindow: localStorage.getItem("tw") || "24h",
  autoMs: Number(localStorage.getItem("ar")||30000),
  timer:null,
  aggregate: localStorage.getItem("agg") || "none", // none | ma5 | ma15
  outlier: localStorage.getItem("outlier")==="on" ? "on":"off",
  focus:{ id:null, chart:null, yPrec:2, xFmt:"auto", wheelZoom:1.12, panning:false, panStart:null },
  fieldChoice:{},
  alerts:[],
  nowTilesBuilt:false, sparks:{}
};

/* -------------------- Loading / Toast -------------------- */
function showLoading(show=true){
  const el=$("#loading-overlay"); if(!el) return; el.style.display = show? "grid":"none";
}
function toast(msg, type="info", timeout=2200){
  const cont=$("#toast-container"); if(!cont) return;
  const div=document.createElement("div"); div.className=`toast ${type}`; div.textContent=msg; cont.appendChild(div);
  setTimeout(()=>{ div.classList.add("show"); },10);
  setTimeout(()=>{ div.classList.remove("show"); setTimeout(()=>div.remove(),250); }, timeout);
}

/* -------------------- 時間窗/篩選 -------------------- */
function filterWindow(rows){
  if(!rows.length) return [];
  if(ST.timeWindow==="all") return rows;
  const end = rows.at(-1)?.time || new Date();
  let start = new Date(end);
  const map={"1h":1,"6h":6,"24h":24};
  if(map[ST.timeWindow]) start = new Date(end.getTime()-map[ST.timeWindow]*3600*1000);
  else if(ST.timeWindow==="7d") start = new Date(end.getTime()-7*24*3600*1000);
  return rows.filter(r=>r.time>=start && r.time<=end);
}

/* -------------------- 聚合（移動平均） -------------------- */
function movingAverage(rows, field, windowSize){
  if(!rows.length) return rows;
  const out=[]; let sum=0, q=[];
  for(const r of rows){
    const v=typeof r[field]==="number"? r[field]:null;
    q.push(v); if(q.length>windowSize) q.shift();
    if(v==null){ out.push({...r}); continue; }
    sum=q.reduce((a,b)=>a+(b??0),0);
    const cnt=q.filter(x=>x!=null).length;
    out.push({...r, [field]: cnt? sum/cnt : null});
  }
  return out;
}
function applyAggregate(rows, field){
  if(ST.aggregate==="ma5")  return movingAverage(rows, field, 5);
  if(ST.aggregate==="ma15") return movingAverage(rows, field, 15);
  return rows;
}

/* -------------------- Z-Score 異常偵測 -------------------- */
function zOutliers(rows, field, z=3){
  const vals=rows.map(r=>r[field]).filter(v=>typeof v==="number"&&!isNaN(v));
  if(vals.length<5) return new Set();
  const mean=vals.reduce((a,b)=>a+b,0)/vals.length;
  const sd=Math.sqrt(vals.reduce((a,b)=>a+(b-mean)**2,0)/vals.length) || 1;
  const set=new Set();
  rows.forEach((r,i)=>{
    const v=r[field];
    if(typeof v==="number" && Math.abs((v-mean)/sd)>=z) set.add(i);
  });
  return set;
}

/* -------------------- 上下限判斷 -------------------- */
function isOutOfRange(datasetId, value){
  if(value==="Err" || typeof value!=="number" || isNaN(value)) return true;
  if(datasetId===window.LIMIT_TARGET_ID){
    const lo = Number($("#lowerBound")?.value ?? "");
    const hi = Number($("#upperBound")?.value ?? "");
    if(isFinite(lo)&&isFinite(hi)) return value<lo || value>hi;
    return false;
  }
  const cfg = window.DATASETS.find(d=>d.id===datasetId);
  if(cfg && cfg.normal) return value<cfg.normal.min || value>cfg.normal.max;
  return false;
}

/* -------------------- KPI / 警示中心 -------------------- */
function setKPI(id, value, unit){
  const el = ST.kpiEls[id] || (ST.kpiEls[id] = $(`#kpi-${id}`));
  if(!el) return;
  const bad = isOutOfRange(id, value);
  el.textContent = `${(window.DATASETS.find(d=>d.id===id)?.name)||id}：${value==="Err"?"Err":fmt(value,2)+" "+unit}`;
  el.style.borderColor = bad ? COLORS.BAD : "#273044";
  el.style.color = bad ? "#ffd4d4" : "";
  if(bad){ el.classList.add("pulse"); } else { el.classList.remove("pulse"); }
}
function pushAlert(type, message){
  const t=new Date();
  ST.alerts.push({time:t, type, message});
  const tbody=$("#alertsTable"); const empty=$("#noAlerts");
  if(tbody){
    const tr=document.createElement("tr");
    tr.innerHTML=`<td>${t.toLocaleString()}</td><td>${type}</td><td>${message}</td>`;
    tbody.prepend(tr);
  }
  if(empty) empty.classList.add("hide");
}

/* -------------------- Gauges（綠色正常 + 紅針） -------------------- */
function drawGauge(canvasId, value, datasetId){
  const canvas = document.getElementById(canvasId); if(!canvas) return;
  refreshColors();
  if(ST.gauges[canvasId]) ST.gauges[canvasId].destroy();

  let min=0, max=100;
  const cfg=window.DATASETS.find(d=>d.id===datasetId);
  if(datasetId===window.LIMIT_TARGET_ID){
    const lo=Number($("#lowerBound")?.value ?? ""); const hi=Number($("#upperBound")?.value ?? "");
    if(isFinite(lo)&&isFinite(hi)){ min=lo; max=hi; }
  }else if(cfg && cfg.normal){ min=cfg.normal.min; max=cfg.normal.max; }

  let pct=.5;
  if(typeof value==="number" && isFinite(value)) pct=Math.max(0, Math.min(1, (value-min)/(max-min||1)));
  const bad = isOutOfRange(datasetId, value);

  const warnNeedle = {
    id:"warnNeedle",
    afterDatasetsDraw(chart){
      if(!bad) return;
      const {ctx,_metasets}=chart;
      const meta=_metasets[0]; if(!meta) return;
      const rotation = (chart.options.rotation ?? (225*Math.PI/180));
      const circumference = (chart.options.circumference ?? (270*Math.PI/180));
      const angle = rotation + pct*circumference;

      const {x,y} = meta.data[0].getProps(["x","y"],true);
      const outer = meta.data[0].outerRadius, inner=meta.data[0].innerRadius;
      const r1=inner-2, r2=outer+6;
      const x1=x+r1*Math.cos(angle), y1=y+r1*Math.sin(angle);
      const x2=x+r2*Math.cos(angle), y2=y+r2*Math.sin(angle);

      ctx.save();
      ctx.strokeStyle=COLORS.BAD; ctx.lineWidth=3;
      ctx.beginPath(); ctx.moveTo(x1,y1); ctx.lineTo(x2,y2); ctx.stroke();
      ctx.globalAlpha=.85; ctx.setLineDash([6,6]);
      ctx.beginPath(); ctx.arc(x,y,outer+3,0,Math.PI*2);
      ctx.lineWidth=1.5; ctx.stroke(); ctx.restore();
    }
  };

  ST.gauges[canvasId] = new Chart(canvas.getContext("2d"),{
    type:"doughnut",
    data:{datasets:[{data:[pct,1-pct], borderWidth:0, backgroundColor:[COLORS.MAIN, "#2a3347"], cutout:"75%", circumference:270, rotation:225}]},
    options:{
      responsive:true, maintainAspectRatio:false, animation:false,
      plugins:{legend:{display:false}, tooltip:{enabled:false}}
    },
    plugins:[warnNeedle]
  });
}

/* -------------------- 折線圖：主要面板（刻度防擁擠） -------------------- */
function axisTuning(){
  return {
    ticks:{
      color:COLORS.TICK,
      maxRotation:0,
      autoSkip:true,
      autoSkipPadding:12,
      sampleSize:6,
      maxTicksLimit:8
    },
    grid:{ color:COLORS.GRID }
  };
}
function drawLineChart(id, rows, fields, unit){
  const canvas = document.getElementById(`chart-${id}`); if(!canvas) return;
  refreshColors();
  const ctx=canvas.getContext("2d");

  const field = ST.fieldChoice[id] && fields.includes(ST.fieldChoice[id]) ? ST.fieldChoice[id] : (fields[0]||"value");
  ST.fieldChoice[id]=field;

  let series = applyAggregate(rows, field);

  const outIdx = ST.outlier==="on" ? zOutliers(series, field, 3) : new Set();
  const labels = series.map(r=>r.time);
  const mainData = series.map(r=> typeof r[field]==="number"? r[field] : null);
  const outData  = series.map((r,i)=> outIdx.has(i)? (typeof r[field]==="number"? r[field]:null) : null);

  if(ST.charts[id]) ST.charts[id].destroy();
  ST.charts[id] = new Chart(ctx,{
    type:"line",
    data:{
      labels,
      datasets:[
        { label: field, data: mainData, tension:.35, pointRadius:0, borderWidth:2, borderColor: COLORS.MAIN, fill:false },
        ...(ST.outlier==="on" ? [{ label:"Outlier", data: outData, type:"line", pointRadius:3, showLine:false, borderColor: COLORS.BAD, backgroundColor: COLORS.BAD }] : [])
      ]
    },
    options:{
      responsive:true, maintainAspectRatio:false, animation:false,
      interaction:{mode:"index",intersect:false},
      scales:{
        x:{ type:"time", time:{ tooltipFormat:"yyyy-MM-dd HH:mm:ss" }, ...axisTuning() },
        y:{ ...axisTuning() }
      },
      plugins:{ legend:{ display:false }, tooltip:{ callbacks:{ label:c=>`${c.dataset.label}: ${fmt(c.parsed.y)} ${unit}` } } }
    }
  });

  const lg = document.getElementById(`legend-${id}`);
  if(lg){
    lg.innerHTML="";
    const chips = [{label: field, color: COLORS.MAIN}];
    if(ST.outlier==="on") chips.push({label:"Outlier", color: COLORS.BAD});
    for(const ch of chips){
      const span=document.createElement("span");
      span.innerHTML=`<span class="dot" style="background:${ch.color}"></span>${ch.label}`;
      lg.appendChild(span);
    }
  }

  canvas.addEventListener("dblclick", ()=> openFocusModal(id));
}

/* -------------------- 右側 12h 小圖 & 表格 -------------------- */
let last12Chart=null;
function drawLast12h(rows, unit){
  refreshColors();
  const canvas=$("#last12h-temp"); const msg=$("#noData12h");
  if(!canvas) return;
  if(last12Chart){ last12Chart.destroy(); last12Chart=null; }

  if(!rows.length){
    msg?.classList.remove("hide");
    last12Chart=new Chart(canvas.getContext("2d"),{
      type:"line",
      data:{labels:[new Date()],datasets:[{data:[null]}]},
      options:{
        responsive:true, maintainAspectRatio:false, animation:false,
        plugins:{legend:{display:false},tooltip:{enabled:false}},
        scales:{x:{display:false},y:{display:false}}
      }
    });
    return;
  }
  msg?.classList.add("hide");
  const end=rows.at(-1)?.time||new Date(); const twelve=new Date(end.getTime()-12*3600*1000);
  const slice=rows.filter(r=>r.time>=twelve);
  last12Chart=new Chart(canvas.getContext("2d"),{
    type:"line",
    data:{labels:slice.map(r=>r.time),datasets:[{label:"出水溫度",data:slice.map(r=>r.value??r.col3??null),tension:.35,pointRadius:0,borderWidth:2,borderColor:COLORS.MAIN}]},
    options:{
      responsive:true, maintainAspectRatio:false, animation:false, interaction:{mode:"index",intersect:false},
      scales:{x:{type:"time",...axisTuning()},y:{...axisTuning()}},
      plugins:{legend:{display:false},tooltip:{callbacks:{label:c=>`${fmt(c.parsed.y,2)} ${unit}`}}}
    }
  });
}
function renderTempTable(rows, unit){
  const body=$("#tempTableBody"); const noEl=$("#noDataTable");
  if(!body) return; body.innerHTML="";
  if(!rows.length){ noEl?.classList.remove("hide"); return; }
  noEl?.classList.add("hide");
  rows.slice(-20).reverse().forEach(r=>{
    const tr=document.createElement("tr");
    const time=r.time instanceof Date? r.time.toLocaleString(): String(r.time);
    const val=(typeof r.value==="number"? r.value : (typeof r.col3==="number"? r.col3 : null));
    tr.innerHTML=`<td>${time}</td><td>${val==null?"—":fmt(val,2)+" "+unit}</td>`;
    body.appendChild(tr);
  });
}

/* -------------------- 當下數值牆（Now Tiles） -------------------- */
function injectNowTilesCSS(){
  if(document.getElementById("nowTilesStyle")) return;
  const css = `
  .now-grid{ margin-top:10px; display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:12px; }
  @media (max-width:1200px){ .now-grid{ grid-template-columns:repeat(2,minmax(0,1fr)); } }
  @media (max-width:820px){ .now-grid{ grid-template-columns:1fr; } }
  .now-card{ background:#0f1424; border:1px solid #273044; border-radius:14px; padding:10px 12px; position:relative; overflow:hidden; }
  .now-card h5{ margin:0 0 6px; font-size:13px; color:#cbd7f1; font-weight:800 }
  .now-val{ font-size:22px; font-weight:800; letter-spacing:.4px }
  .now-unit{ color:#a2acc2; font-size:12px; margin-left:6px }
  .now-ok{ color:#58ffb5 } .now-bad{ color:#ff8aa5 }
  .spark{ height:56px; margin-top:6px; }
  `;
  const tag=document.createElement("style"); tag.id="nowTilesStyle"; tag.textContent=css; document.head.appendChild(tag);
}
function ensureNowTiles(){
  if(ST.nowTilesBuilt) return;
  injectNowTilesCSS();
  const area = $(".gauges-area"); if(!area) return;
  const grid = document.createElement("div");
  grid.className="now-grid"; grid.id="nowGrid";
  window.DATASETS.forEach(d=>{
    const card=document.createElement("div");
    card.className="now-card";
    card.innerHTML = `
      <h5>${d.name}</h5>
      <div><span class="now-val" id="now-${d.id}">--</span><span class="now-unit">${d.unit}</span></div>
      <div class="spark chart-wrap"><canvas id="spark-${d.id}"></canvas></div>
    `;
    grid.appendChild(card);
  });
  area.appendChild(grid);
  ST.nowTilesBuilt=true;
}
function drawSpark(id, rows, field, unit){
  const canvas = document.getElementById(`spark-${id}`); if(!canvas) return;
  if(ST.sparks[id]){ ST.sparks[id].destroy(); ST.sparks[id]=null; }

  const series = rows.slice(-60);
  const labels = series.length? series.map(r=>r.time) : [new Date()];
  const data   = series.length? series.map(r=> (typeof r[field]==="number"? r[field]:null)) : [null];

  ST.sparks[id] = new Chart(canvas.getContext("2d"),{
    type:"line",
    data:{ labels, datasets:[{ data, borderColor:COLORS.SUB, borderWidth:1.6, tension:.3, pointRadius:0, fill:false }] },
    options:{
      responsive:true, maintainAspectRatio:false, animation:false,
      plugins:{ legend:{display:false}, tooltip:{ enabled:true, callbacks:{ label:c=>fmt(c.parsed.y,2)+" "+unit } } },
      scales:{ x:{ display:false }, y:{ display:false } }
    }
  });
}
function updateNowTileValue(id, value){
  const el = $(`#now-${id}`); if(!el) return;
  el.textContent = value==="Err"?"Err":fmt(value,2);
  const bad = isOutOfRange(id, value);
  el.classList.toggle("now-bad", bad);
  el.classList.toggle("now-ok", !bad);
}

/* -------------------- 資料載入/渲染 -------------------- */
async function loadOne(cfg){
  try{
    const res=await fetch(`./data/${cfg.file}?_=${Date.now()}`);
    if(!res.ok) throw new Error(res.statusText);
    const text=await res.text();
    const rows=normalizeRows(parseCSV(text).rows);
    const fields=detectNumericFields(rows);
    ST.raw[cfg.id]=rows; ST.fields[cfg.id]=fields;
    ensureFieldMenu(cfg.id, fields);
    applyWindow(cfg);
  }catch(e){
    $("#sysStatus").textContent="連線：錯誤";
    console.error("讀取失敗:", cfg.name, e);
  }
}
function applyWindow(cfg){
  const rows=ST.raw[cfg.id]||[];
  const view=filterWindow(rows); ST.view[cfg.id]=view;
  const field=(ST.fields[cfg.id]||[])[0]||"value";
  const base=view.length?view:rows;
  const s=stats(base, field);

  const valEl=$(`#gv-${cfg.id}`); if(valEl) valEl.textContent = s.latest==="Err" ? "Err" : `${fmt(s.latest,2)} ${cfg.unit}`;
  const gId=`g-${cfg.id}`; if(document.getElementById(gId)) drawGauge(gId, s.latest, cfg.id);
  setKPI(cfg.id, s.latest, cfg.unit);

  if(document.getElementById(`chart-${cfg.id}`))
    drawLineChart(cfg.id, base, ST.fields[cfg.id]||[], cfg.unit);

  updateNowTileValue(cfg.id, s.latest);
  const fld = ST.fieldChoice[cfg.id] || field;
  drawSpark(cfg.id, base, fld, cfg.unit);

  if(cfg.id===window.LIMIT_TARGET_ID){
    drawLast12h(base, cfg.unit);
    renderTempTable(base, cfg.unit);
    if(typeof s.latest==="number" && isOutOfRange(cfg.id, s.latest)){
      pushAlert("超限", `出水溫度 ${fmt(s.latest,2)} ${cfg.unit}`);
    }
  }

  $("#sysStatus").textContent="連線：正常";
  $("#lastUpdated").textContent=`上次更新：${nowStr()}`;
}

/* -------------------- 放大視窗（細刻度 + 插值推算 Tooltip） -------------------- */
function openFocusModal(datasetId){
  refreshColors();
  const cfg = window.DATASETS.find(d => d.id === datasetId); if(!cfg) return;
  ST.focus.id = datasetId; ST.focus.yPrec = 2; ST.focus.xFmt = "auto";
  $("#focusTitle").textContent = `${cfg.name}（${cfg.unit}）`;

  const modal = $("#focusModal");
  modal.classList.remove("hide"); modal.setAttribute("aria-hidden","false");

  const canvas = $("#focusCanvas");

  const build = () => {
    if (ST.focus.chart) { ST.focus.chart.destroy(); ST.focus.chart = null; }

    const rows   = ST.view[datasetId] || ST.raw[datasetId] || [];
    const fields = ST.fields[datasetId] || ["value"];
    const field  = ST.fieldChoice[datasetId] && fields.includes(ST.fieldChoice[datasetId]) ? ST.fieldChoice[datasetId] : (fields[0] || "value");
    const series = applyAggregate(rows, field);

    const labels = series.length ? series.map(r => r.time) : [new Date()];
    const data   = series.length ? series.map(r => (typeof r[field] === "number" ? r[field] : null)) : [null];

    const emptyEl = $("#focusEmpty");
    if (!rows.length) emptyEl.classList.remove("hide"); else emptyEl.classList.add("hide");

    // 自動更細 X 軸單位
    let unit = "minute", step = 30;
    if (labels.length > 1) {
      const span = (labels.at(-1) - labels[0]);  // ms
      const H = 3600 * 1000;
      if (span <= 3 * H)       { unit = "minute"; step = 5;  }
      else if (span <= 12 * H) { unit = "minute"; step = 15; }
      else if (span <= 36 * H) { unit = "hour";   step = 1;  }
      else                     { unit = "hour";   step = 2;  }
    }

    // 自繪插值提示（十字線 + 發光點 + 浮動框）
    const hoverState = { t: null, y: null, exact: false, show: false };
    const InterpolateOverlay = {
      id: "InterpolateOverlay",
      afterDatasetsDraw(chart){
        if (!hoverState.show || hoverState.y == null || hoverState.t == null) return;
        const { ctx, chartArea, scales: { x, y } } = chart;
        const px = x.getPixelForValue(hoverState.t);
        const py = y.getPixelForValue(hoverState.y);
        if (isNaN(px) || isNaN(py)) return;

        ctx.save();
        // 十字線（垂直）
        ctx.strokeStyle = "#7fffd4aa";
        ctx.lineWidth = 1;
        ctx.setLineDash([4,4]);
        ctx.beginPath(); ctx.moveTo(px, chartArea.top); ctx.lineTo(px, chartArea.bottom); ctx.stroke();
        ctx.setLineDash([]);
        // 發光圓點
        ctx.fillStyle = "#7fffd4";
        ctx.shadowColor = "#7fffd4"; ctx.shadowBlur = 12;
        ctx.beginPath(); ctx.arc(px, py, 3, 0, Math.PI*2); ctx.fill();

        // 浮動框
        const pad = 8;
        const text1 = hoverState.exact ? "真實值" : "推算值";
        const text2 = `${fmt(hoverState.y, ST.focus.yPrec)} ${cfg.unit}`;
        const dt    = (hoverState.t instanceof Date) ? hoverState.t : new Date(hoverState.t);
        const timeS = dt.toLocaleString([], { hour12:false, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit' });

        ctx.font = "12px Inter, system-ui, sans-serif";
        const w = Math.max(ctx.measureText(text1).width, ctx.measureText(text2).width, ctx.measureText(timeS).width) + pad*2;
        const h = 14*3 + pad*2 + 6;
        let bx = px + 12, by = py - h - 12;
        if (bx + w > chartArea.right)  bx = px - w - 12;
        if (by < chartArea.top)        by = py + 12;

        ctx.fillStyle = "rgba(10,16,30,.92)";
        ctx.strokeStyle = "#2a3757";
        ctx.lineWidth = 1;
        const r = 8;
        ctx.beginPath();
        ctx.moveTo(bx+r,by);
        ctx.arcTo(bx+w,by,bx+w,by+h,r);
        ctx.arcTo(bx+w,by+h,bx,by+h,r);
        ctx.arcTo(bx,by+h,bx,by,r);
        ctx.arcTo(bx,by,bx+w,by,r);
        ctx.closePath(); ctx.fill(); ctx.stroke();

        ctx.fillStyle = "#dfe8ff";
        ctx.fillText(timeS, bx+pad, by+pad+12);
        ctx.fillStyle = hoverState.exact ? "#a8ffd7" : "#ffd6f0";
        ctx.fillText(text1,  bx+pad, by+pad+12+14);
        ctx.fillStyle = "#e8ecf5";
        ctx.fillText(text2,  bx+pad, by+pad+12+14*2);
        ctx.restore();
      }
    };

    ST.focus.chart = new Chart(canvas.getContext("2d"), {
      type: "line",
      data: {
        labels,
        datasets: [
          { label: field, data, tension: .35, pointRadius: 0, borderWidth: 2, borderColor: COLORS.MAIN, fill: false }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'nearest', intersect: false },
        scales: {
          x: {
            type: "time",
            time: { unit, stepSize: step, tooltipFormat: "yyyy-MM-dd HH:mm:ss" },
            ...axisTuning(),
            ticks: {
              ...axisTuning().ticks,
              callback: (v, idx, ticks) => {
                const t = ticks[idx]?.value, d = new Date(t);
                if (ST.focus.xFmt === "hms") {
                  return d.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit",second:"2-digit"});
                } else if (ST.focus.xFmt === "ymdhm") {
                  const p=n=>String(n).padStart(2,"0");
                  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
                }
                const span = labels.length>1 ? (labels.at(-1)-labels[0]) : 0;
                if (span <= 2*3600*1000) return d.toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
                return d.toLocaleDateString([], {month:"2-digit",day:"2-digit"})+" "+d.toLocaleTimeString([], {hour:"2-digit"});
              }
            }
          },
          y: { ...axisTuning(), ticks: { ...axisTuning().ticks, precision: ST.focus.yPrec, callback: v => fmt(Number(v), ST.focus.yPrec) } }
        },
        plugins: {
          legend: { display: true, labels: { color: "#cdd5e6" } },
          tooltip: { // 原生 tooltip 保留（只對真實點觸發）
            callbacks: { label: c => `${c.dataset.label}: ${fmt(c.parsed.y,ST.focus.yPrec)} ${cfg.unit}` }
          }
        }
      },
      plugins: [ InterpolateOverlay ]
    });

    const ch = ST.focus.chart;

    // 滑鼠移動 → 插值 + 自繪提示
    const onMove = (e) => {
      const { x, y } = ch.scales;
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const a = ch.chartArea;
      if (mx < a.left || mx > a.right || my < a.top || my > a.bottom) {
        hoverState.show = false; ch.update('none'); return;
      }
      const t = x.getValueForPixel(mx);
      const { y: vy, exact } = interpolateAt(labels, data, t);
      if (vy == null || isNaN(vy)) { hoverState.show = false; ch.update('none'); return; }
      hoverState.t = (t instanceof Date) ? t : new Date(t);
      hoverState.y = vy;
      hoverState.exact = !!exact;
      hoverState.show = true;
      ch.update('none');
    };
    const onLeave = () => { hoverState.show = false; ch.update('none'); };
    canvas.addEventListener("mousemove", onMove);
    canvas.addEventListener("mouseleave", onLeave);

    // 滾輪縮放 / 拖曳平移（保留舊操作）
    canvas.addEventListener("wheel",(e)=>{
      e.preventDefault();
      const {x,y}=ch.scales;
      const rect=canvas.getBoundingClientRect();
      const mx=e.clientX-rect.left, my=e.clientY-rect.top;
      const factor=(e.deltaY<0)? (1/ST.focus.wheelZoom): ST.focus.wheelZoom;
      const zx = e.shiftKey || (!e.shiftKey && !e.altKey);
      const zy = e.altKey  || (!e.shiftKey && !e.altKey);
      if(zx && x.min!=null && x.max!=null){
        const t=x.getValueForPixel(mx);
        const min=t-(t-x.min)*factor;
        const max=t+(x.max-t)*factor;
        x.options.min=min; x.options.max=max;
      }
      if(zy && y.min!=null && y.max!=null){
        const v=y.getValueForPixel(my);
        const ymin=v-(v-y.min)*factor;
        const ymax=v+(y.max-v)*factor;
        y.options.min=ymin; y.options.max=ymax;
      }
      ch.update("none");
    }, {passive:false});

    canvas.addEventListener("mousedown",(e)=>{ ST.focus.panning=true; ST.focus.panStart={x:e.clientX,y:e.clientY}; });
    window.addEventListener("mouseup",()=>{ ST.focus.panning=false; });
    window.addEventListener("mousemove",(e)=>{
      if(!ST.focus.panning) return;
      const {x,y}=ch.scales;
      const dx=e.movementX, dy=e.movementY;
      if(e.shiftKey || (!e.shiftKey && !e.altKey)){
        const xmin = x.min ?? x.getUserBounds().min;
        const xmax = x.max ?? x.getUserBounds().max;
        const span = xmax - xmin;
        const offset = -dx / x.width * span;
        x.options.min = xmin + offset; x.options.max = xmax + offset;
      }
      if(e.altKey || (!e.shiftKey && !e.altKey)){
        const ymin = y.min ?? y.getUserBounds().min;
        const ymax = y.max ?? y.getUserBounds().max;
        const span = ymax - ymin;
        const offset =  dy / y.height * span;
        y.options.min = ymin + offset; y.options.max = ymax + offset;
      }
      ch.update("none");
    });
  };

  requestAnimationFrame(build);
}
function closeFocusModal(){
  const modal=$("#focusModal");
  modal.classList.add("hide"); modal.setAttribute("aria-hidden","true");
  if(ST.focus.chart){ ST.focus.chart.destroy(); ST.focus.chart=null; }
  ST.focus.id=null;
}

/* -------------------- 匯出 -------------------- */
function exportCurrentCsv(id){
  const rows=ST.view[id]||[];
  const fields=ST.fields[id]||["value"];
  const header=["time",...fields];
  const lines=[header.join(",")];
  rows.forEach(r=>{
    const arr=[(r.time instanceof Date? r.time.toISOString(): r.time), ...fields.map(f=> (r[f]??""))];
    lines.push(arr.join(","));
  });
  const blob=new Blob([lines.join("\n")],{type:"text/csv;charset=utf-8"});
  const url=URL.createObjectURL(blob);
  const a=document.createElement("a"); a.href=url; a.download=`${id}-${ST.timeWindow}.csv`; a.click(); URL.revokeObjectURL(url);
}
function downloadCanvasPNG(canvas, name){
  const link=document.createElement("a");
  link.download = `${name}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
}
window.exportCurrentCsv = exportCurrentCsv;

/* -------------------- Flyout 選單 -------------------- */
const MENU = {
  timeWindow:[
    {label:"最近 1 小時", value:"1h"},
    {label:"最近 6 小時", value:"6h"},
    {label:"最近 24 小時", value:"24h"},
    {label:"最近 7 天", value:"7d"},
    {label:"全部", value:"all"},
  ],
  autoRefresh:[
    {label:"關閉", value:0},
    {label:"每 10 秒", value:10000},
    {label:"每 30 秒", value:30000},
    {label:"每 60 秒", value:60000},
  ],
  aggregate:[
    {label:"無", value:"none"},
    {label:"移動平均 5", value:"ma5"},
    {label:"移動平均 15", value:"ma15"},
  ],
  outlier:[
    {label:"關", value:"off"},
    {label:"開 (Z≥3)", value:"on"},
  ]
};
function openFlyout(anchorEl, type, itemsOverride){
  const fly=$("#flyout"), inner=$("#flyoutInner");
  inner.innerHTML="";
  const items=itemsOverride || MENU[type] || [];
  const title=document.createElement("div");
  title.className="flyout-title";
  title.textContent=({timeWindow:"選擇時間窗",autoRefresh:"選擇自動刷新",aggregate:"選擇聚合",outlier:"異常偵測",fields:"欄位"})[type] || "選單";
  inner.appendChild(title);

  items.forEach(it=>{
    const div=document.createElement("div");
    div.className="flyout-item";
    let active=false;
    if(type==="timeWindow") active=(ST.timeWindow===it.value);
    else if(type==="autoRefresh") active=(ST.autoMs===it.value);
    else if(type==="aggregate") active=(ST.aggregate===it.value);
    else if(type==="outlier") active=(ST.outlier===it.value);
    else if(type.startsWith("fields:")){
      const id=type.split(":")[1];
      active=(ST.fieldChoice[id]===it.value);
    }
    if(active) div.classList.add("active");
    div.innerHTML=`<span>${it.label}</span><small>${active?"已選擇":""}</small>`;
    div.addEventListener("click", ()=>{
      if(type==="timeWindow"){ ST.timeWindow=it.value; localStorage.setItem("tw",ST.timeWindow); updateTopbarText(); window.DATASETS.forEach(applyWindow); }
      else if(type==="autoRefresh"){ ST.autoMs=Number(it.value); localStorage.setItem("ar",ST.autoMs); setupTimer(); updateTopbarText(); }
      else if(type==="aggregate"){ ST.aggregate=it.value; localStorage.setItem("agg",ST.aggregate); window.DATASETS.forEach(applyWindow); }
      else if(type==="outlier"){ ST.outlier=it.value; localStorage.setItem("outlier",ST.outlier); window.DATASETS.forEach(applyWindow); }
      else if(type.startsWith("fields:")){
        const id=type.split(":")[1]; ST.fieldChoice[id]=it.value; applyWindow(window.DATASETS.find(d=>d.id===id));
      }
      closeFlyout();
    });
    inner.appendChild(div);
  });

  const r=anchorEl.getBoundingClientRect();
  fly.classList.remove("hide"); fly.setAttribute("aria-hidden","false");
  const panel=inner.parentElement;
  panel.style.left = r.left+"px";
  panel.style.top  = (r.bottom+6)+"px";
  setTimeout(()=>{ const onDocClick=(e)=>{ if(!fly.contains(e.target)) closeFlyout(); }; document.addEventListener("mousedown", onDocClick, {once:true}); },0);
}
function closeFlyout(){ const fly=$("#flyout"); fly.classList.add("hide"); fly.setAttribute("aria-hidden","true"); }
function updateTopbarText(){
  const mapTW={ "1h":"最近 1 小時","6h":"最近 6 小時","24h":"最近 24 小時","7d":"最近 7 天","all":"全部" };
  const mapAR={ 0:"關閉",10000:"每 10 秒",30000:"每 30 秒",60000:"每 60 秒" };
  $("#twText").textContent = mapTW[ST.timeWindow] || "—";
  $("#arText").textContent = mapAR[ST.autoMs] || "—";
}

/* 欄位選單（每個圖） */
function ensureFieldMenu(id, fields){
  const trigger = $(`[data-menu="field-${id}"]`);
  if(!trigger) return;
  trigger.onclick = (e)=>{
    const items = fields.map(f=>({label:f, value:f}));
    openFlyout(e.currentTarget, `fields:${id}`, items);
  };
}

/* -------------------- 綁定控制 -------------------- */
function wireControls(){
  $("#twLink")?.addEventListener("click",(e)=>openFlyout(e.currentTarget,"timeWindow"));
  $("#arLink")?.addEventListener("click",(e)=>openFlyout(e.currentTarget,"autoRefresh"));
  $("#refreshLink")?.addEventListener("click", ()=>{ toast("資料更新中…"); refreshAll(); });
  $("#aggLink")?.addEventListener("click",(e)=>openFlyout(e.currentTarget,"aggregate"));
  $("#outlierLink")?.addEventListener("click",(e)=>openFlyout(e.currentTarget,"outlier"));
  $("#helpLink")?.addEventListener("click", ()=>{ const m=$("#helpModal"); if(m){ m.classList.remove("hide"); m.setAttribute("aria-hidden","false"); }});
  $("#helpClose")?.addEventListener("click", ()=>{ const m=$("#helpModal"); if(m){ m.classList.add("hide"); m.setAttribute("aria-hidden","true"); }});
  $$(".iconbtn[data-zoom]").forEach(btn=>{ btn.addEventListener("click", ()=> openFocusModal(btn.getAttribute("data-zoom"))); });
  $("#focusClose")?.addEventListener("click", closeFocusModal);
  $("#focusModal .modal-backdrop")?.addEventListener("click", closeFocusModal);
  window.addEventListener("keydown",(e)=>{ if(e.key==="Escape"){ closeFocusModal(); closeFlyout(); } });
  $("#precSelect")?.addEventListener("change", e=>{
    ST.focus.yPrec = Number(e.target.value);
    if(ST.focus.chart){ ST.focus.chart.options.scales.y.ticks.precision=ST.focus.yPrec; ST.focus.chart.update("none"); }
  });
  $("#timeFmtSelect")?.addEventListener("change", e=>{
    ST.focus.xFmt = e.target.value; if(ST.focus.chart){ ST.focus.chart.update("none"); }
  });
}

/* -------------------- 啟動/刷新 -------------------- */
async function refreshAll(){
  showLoading(true);
  ensureNowTiles();
  await Promise.all(window.DATASETS.map(loadOne));
  showLoading(false);
  toast("資料已更新","success");
}
function setupTimer(){ if(ST.timer){ clearInterval(ST.timer); ST.timer=null; } if(!ST.autoMs) return; ST.timer=setInterval(refreshAll, ST.autoMs); }

/* 窗口改變時：交給 chart.resize() */
window.addEventListener("resize", debounce(()=>{
  Object.values(ST.charts).forEach(ch=>{ if(ch?.resize) ch.resize(); });
  Object.values(ST.gauges).forEach(g=>{ if(g?.resize) g.resize(); });
  if(last12Chart?.resize) last12Chart.resize();
  if(ST.focus.chart?.resize) ST.focus.chart.resize();
  window.DATASETS?.forEach(d=>{ const spark=ST.sparks[d.id]; if(spark?.resize) spark.resize(); });
},120));

/* -------------------- DOM Ready -------------------- */
window.addEventListener("DOMContentLoaded", async ()=>{
  document.querySelectorAll('.no-data').forEach(el=> el.classList.remove('show'));
  refreshColors();
  wireControls();
  updateTopbarText();
  const lo = localStorage.getItem("lowerBound"); const hi = localStorage.getItem("upperBound");
  if($("#lowerBound") && lo!=null) $("#lowerBound").value = lo;
  if($("#upperBound") && hi!=null) $("#upperBound").value = hi;
  $("#lowerBound")?.addEventListener("change", e=> localStorage.setItem("lowerBound", e.target.value));
  $("#upperBound")?.addEventListener("change", e=> localStorage.setItem("upperBound", e.target.value));
  await refreshAll();
  setupTimer();
});

/* -------------------- 安全版 ResizeObserver：容器改變 → chart.resize() -------------------- */
(function(){
  const ro = new ResizeObserver((entries)=>{
    for(const entry of entries){
      const wrap = entry.target;
      const canvas = wrap.querySelector('canvas');
      if(!canvas) continue;
      try{
        const inst = Chart.getChart(canvas);
        if(inst?.resize) inst.resize();
      }catch(e){}
    }
  });
  const observeAll = ()=>{ document.querySelectorAll('.chart-wrap').forEach(wrap=> ro.observe(wrap)); };
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', observeAll);
  else observeAll();
})();

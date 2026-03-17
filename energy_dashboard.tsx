import { useState, useEffect, useMemo } from "react";
import Papa from "papaparse";
import {
  ComposedChart, Line, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer, Brush, ReferenceLine
} from "recharts";

// ── Timestamp Parsers ─────────────────────────────────────────────
function pvgisTs(s) {
  s = String(s).trim();
  const Y=s.slice(0,4),M=s.slice(4,6),D=s.slice(6,8),h=s.slice(9,11),m=s.slice(11,13);
  return Date.UTC(+Y,+M-1,+D,+h,+m||0);
}

function tryDate(s) {
  if (!s) return null;
  s = String(s).trim();
  let m;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (m) return Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5]);
  m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})\s*(\d{2}):(\d{2})/);
  if (m) return Date.UTC(+m[3],+m[2]-1,+m[1],+m[4],+m[5]);
  const d = Date.parse(s);
  return isNaN(d) ? null : d;
}

// ── CSV Parsers ───────────────────────────────────────────────────
function parsePrice(csv) {
  const lines = csv.split('\n').filter(l => l.trim() && !l.trim().startsWith('#'));
  const res = Papa.parse(lines.join('\n'), {
    header: true, dynamicTyping: false, skipEmptyLines: true,
    delimitersToGuess: [';',',','\t']
  });
  const rows = res.data;
  if (!rows.length) return [];
  const cols = Object.keys(rows[0]);
  // Spalte A = Datum, Spalte B = Preis (Deutschland)
  const dateCol  = cols[0];
  const priceCol = cols[1];

  return rows.flatMap(r => {
    const ts = tryDate(r[dateCol]);
    const price = parseFloat(String(r[priceCol]??'').replace(',','.'));
    return ts !== null && !isNaN(price) ? [{ ts, price }] : [];
  });
}

function parsePVGIS(csv) {
  const lines = csv.split('\n');
  let start = lines.findIndex(l => /^\d{8}/.test(l.trim()));
  if (start < 0) return [];
  const header = lines[start-1]?.trim() || 'time,P,H_sun,T2m,WS10m,Int';
  const body = lines.slice(start).filter(l=>l.trim()).join('\n');
  const res = Papa.parse(header + '\n' + body, {
    header: true, dynamicTyping: true, skipEmptyLines: true,
    delimitersToGuess: [',',';','\t']
  });
  return res.data
    .filter(r => r.time && /^\d{8}/.test(String(r.time)))
    .map(r => ({ ts: pvgisTs(r.time), power: r.P ?? r.p ?? 0 }));
}

// ── Deterministic noise (reproducible across renders) ─────────────
function deterministicNoise(ts) {
  const x = ((ts / 3600000) % 9973) / 9973;
  return 0.97 + x * 0.06;
}

// ── Extrapolate PV to target years ────────────────────────────────
function extrapolatePV(pvRows, targetYears) {
  if (!pvRows.length) return [];
  // Build hour-of-year profile from available PV data
  const profile = new Map();
  for (const r of pvRows) {
    const d = new Date(r.ts);
    const yearStart = Date.UTC(d.getUTCFullYear(),0,1);
    const hoy = Math.floor((r.ts - yearStart) / 3600000);
    if (!profile.has(hoy)) profile.set(hoy, r.power);
  }
  const pvYear = new Date(pvRows[0].ts).getUTCFullYear();
  const result = [];

  for (const yr of targetYears) {
    const yearStart = Date.UTC(yr,0,1);
    const yearEnd   = Date.UTC(yr+1,0,1);
    const isActual  = yr === pvYear;
    for (const [hoy, power] of profile) {
      const ts = yearStart + hoy * 3600000;
      if (ts >= yearEnd) continue;
      const p = isActual ? power : power * deterministicNoise(ts);
      result.push({ ts, power: p, modeled: !isActual });
    }
  }
  return result.sort((a,b)=>a.ts-b.ts);
}

// ── Aggregation ───────────────────────────────────────────────────
function aggregate(hourly, mode) {
  if (mode === 'hourly') return hourly;
  const buckets = new Map();
  for (const r of hourly) {
    const d = new Date(r.ts);
    let key;
    if (mode==='daily')   key = Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate());
    else if (mode==='monthly') key = Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),1);
    else                  key = Date.UTC(d.getUTCFullYear(),0,1);
    if (!buckets.has(key)) buckets.set(key, {sp:0,npr:0,ss:0,nss:0});
    const b = buckets.get(key);
    b.sp  += r.power??0; b.npr++;
    if (r.price!=null){ b.ss+=r.price; b.nss++; }
  }
  return [...buckets.entries()].sort((a,b)=>a[0]-b[0]).map(([ts,b])=>({
    ts, power: b.npr?b.sp/b.npr:null, price: b.nss?b.ss/b.nss:null
  }));
}

function fmtDate(ts, mode) {
  const d = new Date(ts);
  const y=d.getUTCFullYear(), mo=String(d.getUTCMonth()+1).padStart(2,'0'), dd=String(d.getUTCDate()).padStart(2,'0'), hh=String(d.getUTCHours()).padStart(2,'0');
  if (mode==='hourly')   return `${y}-${mo}-${dd} ${hh}:00`;
  if (mode==='daily')    return `${y}-${mo}-${dd}`;
  if (mode==='monthly')  return `${y}-${mo}`;
  return String(y);
}

const ACCENT = { price:'#f5a623', power:'#4ecdc4', neg:'#e74c3c' };

// ── Component ─────────────────────────────────────────────────────
export default function App() {
  const [priceRows, setPriceRows] = useState([]);
  const [pvRows,    setPvRows]    = useState([]);
  const [loading, setLoading]     = useState(true);
  const [error,   setError]       = useState('');
  const [view,    setView]        = useState('daily');
  const [yearFilter, setYearFilter] = useState('all');

  useEffect(() => {
    (async () => {
      try {
        const [pCsv, pvCsv] = await Promise.all([
          window.fs.readFile('Großhandelspreise.csv',{encoding:'utf8'}),
          window.fs.readFile('pvgis_timeseries.csv', {encoding:'utf8'})
        ]);
        setPriceRows(parsePrice(pCsv));
        setPvRows(parsePVGIS(pvCsv));
      } catch(e) { setError(e.message); }
      setLoading(false);
    })();
  }, []);

  const priceYears = useMemo(()=>[...new Set(priceRows.map(r=>new Date(r.ts).getUTCFullYear()))].sort(),[priceRows]);

  const allHourly = useMemo(()=>{
    if (!priceRows.length||!pvRows.length) return [];
    const extPV = extrapolatePV(pvRows, priceYears);
    const priceMap = new Map();
    for (const r of priceRows) priceMap.set(Math.floor(r.ts/3600000)*3600000, r.price);
    return extPV.map(r => {
      const hk = Math.floor(r.ts/3600000)*3600000;
      return { ts:r.ts, power:r.power, price: priceMap.get(hk)??null, modeled:r.modeled };
    });
  },[priceRows,pvRows,priceYears]);

  const filtered = useMemo(()=>
    yearFilter==='all' ? allHourly : allHourly.filter(r=>new Date(r.ts).getUTCFullYear()===+yearFilter)
  ,[allHourly,yearFilter]);

  const chartData = useMemo(()=>{
    const agg = aggregate(filtered, view);
    return agg.map(r=>({ label:fmtDate(r.ts,view), ts:r.ts, power:r.power!=null?+r.power.toFixed(1):null, price:r.price!=null?+r.price.toFixed(2):null }));
  },[filtered,view]);

  const stats = useMemo(()=>{
    const pr = chartData.filter(r=>r.price!=null).map(r=>r.price);
    const po = chartData.filter(r=>r.power!=null).map(r=>r.power);
    if (!pr.length) return null;
    return {
      avgPrice: (pr.reduce((s,v)=>s+v,0)/pr.length).toFixed(1),
      maxPrice: Math.max(...pr).toFixed(1),
      minPrice: Math.min(...pr).toFixed(1),
      negCount: pr.filter(v=>v<0).length,
      avgPower: po.length?(po.reduce((s,v)=>s+v,0)/po.length).toFixed(0):'–',
      maxPower: po.length?Math.max(...po).toFixed(0):'–',
    };
  },[chartData]);

  const pvYear = useMemo(()=>pvRows.length?new Date(pvRows[0].ts).getUTCFullYear():null,[pvRows]);
  const modeledYears = useMemo(()=>priceYears.filter(y=>y!==pvYear),[priceYears,pvYear]);

  const [showDebug, setShowDebug] = useState(false);
  const [rawSample, setRawSample] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const pCsv = await window.fs.readFile('Großhandelspreise.csv',{encoding:'utf8'});
        const lines = pCsv.split('\n').filter(l=>l.trim());
        setRawSample(lines.slice(0,8).join('\n'));
      } catch(e) {}
    })();
  }, []);

  if (loading) return <div style={{padding:40,textAlign:'center',color:'#888',fontFamily:'sans-serif'}}>Lade Daten …</div>;
  if (error)   return <div style={{padding:40,color:'#e74c3c',fontFamily:'sans-serif'}}>Fehler beim Laden:<br/>{error}</div>;
  if (!chartData.length) return <div style={{padding:40,color:'#888',fontFamily:'sans-serif'}}>Keine Daten gefunden. Bitte CSV-Format prüfen.</div>;

  const ctrlBtn = (val,label) => (
    <button key={val} onClick={()=>setView(val)} style={{
      padding:'4px 12px',fontSize:12,borderRadius:4,border:'none',cursor:'pointer',
      background:view===val?'#4a90e2':'#1e2230',color:view===val?'#fff':'#aaa',transition:'all .15s'
    }}>{label}</button>
  );

  const statCard = (label,val,color,sub) => (
    <div key={label} style={{background:'#1a1d27',borderRadius:8,padding:'10px 14px',minWidth:120}}>
      <div style={{fontSize:11,color:'#666',marginBottom:2}}>{label}</div>
      <div style={{fontSize:18,fontWeight:700,color}}>{val}</div>
      {sub&&<div style={{fontSize:10,color:'#555',marginTop:2}}>{sub}</div>}
    </div>
  );

  return (
    <div style={{fontFamily:'system-ui,sans-serif',padding:'16px',background:'#0d0f1a',color:'#e8eaf0',minHeight:'100vh',boxSizing:'border-box'}}>
      <div style={{marginBottom:14}}>
        <div style={{fontSize:17,fontWeight:700,color:'#fff'}}>⚡ Großhandelspreise vs. PV-Einspeisung</div>
        <div style={{fontSize:11,color:'#555',marginTop:2}}>Deutschland · Day-Ahead EPEX vs. PVGIS-Modell {pvYear&&`(Basis: ${pvYear}, modelliert: ${modeledYears.join(', ')||'–'})`}</div>
      </div>

      {/* Controls */}
      <div style={{display:'flex',gap:10,flexWrap:'wrap',alignItems:'center',marginBottom:14}}>
        <div style={{display:'flex',alignItems:'center',gap:6}}>
          <span style={{fontSize:12,color:'#666'}}>Jahr:</span>
          <select value={yearFilter} onChange={e=>setYearFilter(e.target.value)}
            style={{background:'#1e2230',color:'#e8eaf0',border:'1px solid #2a2d3a',borderRadius:4,padding:'4px 8px',fontSize:12}}>
            <option value="all">Alle</option>
            {priceYears.map(y=><option key={y} value={y}>{y}{y===pvYear?' (PVGIS)':' ✦'}</option>)}
          </select>
        </div>
        <div style={{display:'flex',gap:4}}>
          {ctrlBtn('hourly','Stündlich')}
          {ctrlBtn('daily','Täglich')}
          {ctrlBtn('monthly','Monatlich')}
        </div>
        {view==='hourly'&&yearFilter==='all'&&
          <span style={{fontSize:11,color:'#e74c3c'}}>⚠ Stündlich nur für ein Jahr empfohlen</span>}
      </div>

      {/* Chart */}
      <div style={{background:'#13162100',borderRadius:10,padding:'12px 4px 0',marginBottom:14,border:'1px solid #1e2230'}}>
        <ResponsiveContainer width="100%" height={360}>
          <ComposedChart data={chartData} margin={{top:8,right:64,bottom:44,left:8}}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1e2230" />
            <XAxis dataKey="label" tick={{fontSize:9,fill:'#555'}} interval="preserveStartEnd" angle={-35} textAnchor="end" height={50}/>
            <YAxis yAxisId="pr" orientation="left" tick={{fontSize:10,fill:ACCENT.price}}
              label={{value:'€/MWh',angle:-90,position:'insideLeft',fill:ACCENT.price,fontSize:10,dx:-2,dy:30}}/>
            <YAxis yAxisId="po" orientation="right" tick={{fontSize:10,fill:ACCENT.power}}
              label={{value:'Einspeisung W',angle:90,position:'insideRight',fill:ACCENT.power,fontSize:10,dx:14,dy:-30}}/>
            <ReferenceLine yAxisId="pr" y={0} stroke="#333" strokeDasharray="4 2"/>
            <Tooltip
              contentStyle={{background:'#1a1d27',border:'1px solid #2a2d3a',borderRadius:6,fontSize:11}}
              labelStyle={{color:'#fff',fontWeight:700,marginBottom:3}}
              formatter={(v,n)=>n==='price'?[`${v} €/MWh`,'Preis']:[`${v} W`,'Einspeisung']}
            />
            <Legend wrapperStyle={{fontSize:11,paddingTop:4}}
              formatter={v=>v==='price'?'Großhandelspreis (€/MWh)':'PV-Einspeisung (W, modelliert ✦)'}/>
            <Bar  yAxisId="po" dataKey="power" fill={ACCENT.power} opacity={0.45} name="power" maxBarSize={8}/>
            <Line yAxisId="pr" type="monotone" dataKey="price" stroke={ACCENT.price} dot={false} strokeWidth={1.5} name="price" connectNulls/>
            <Brush dataKey="label" height={22} stroke="#1e2230" fill="#0d0f1a" travellerWidth={7}
              startIndex={0} endIndex={Math.min(chartData.length-1, view==='hourly'?167:view==='daily'?89:23)}/>
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {/* Stats */}
      {stats&&(
        <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
          {statCard('Ø Preis',`${stats.avgPrice} €/MWh`,ACCENT.price)}
          {statCard('Max Preis',`${stats.maxPrice} €/MWh`,'#e67e22')}
          {statCard('Min Preis',`${stats.minPrice} €/MWh`,'#2ecc71',stats.minPrice<0?'Negativpreis!':'')}
          {statCard('Negativpreise',`${stats.negCount}x`,'#e74c3c',`von ${chartData.filter(r=>r.price!=null).length} Werten`)}
          {statCard('Ø Einspeisung',`${stats.avgPower} W`,ACCENT.power)}
          {statCard('Peak Einspeisung',`${stats.maxPower} W`,ACCENT.power)}
        </div>
      )}

      <div style={{marginTop:12,fontSize:10,color:'#3a3d4a'}}>
        ✦ Modellierte Jahre basieren auf dem PVGIS-Profil ({pvYear}) mit ±3% deterministischer Variation.
        Brush-Slider nutzen, um Zeitbereich zu zoomen.
      </div>

      {/* Debug Panel */}
      <div style={{marginTop:16}}>
        <button onClick={()=>setShowDebug(v=>!v)} style={{fontSize:11,background:'#1e2230',border:'1px solid #2a2d3a',color:'#aaa',borderRadius:4,padding:'4px 10px',cursor:'pointer'}}>
          {showDebug?'▲ Debug ausblenden':'▼ CSV-Debug anzeigen'}
        </button>
        {showDebug && (
          <div style={{marginTop:8,background:'#111318',border:'1px solid #2a2d3a',borderRadius:6,padding:12}}>
            <div style={{fontSize:11,color:'#666',marginBottom:6}}>Erste 8 Zeilen — Großhandelspreise.csv (roh):</div>
            <pre style={{fontSize:10,color:'#a0c4ff',margin:0,overflowX:'auto',whiteSpace:'pre-wrap'}}>{rawSample}</pre>
            <div style={{fontSize:11,color:'#666',marginTop:10,marginBottom:4}}>Erste 5 geparste Preisdatenpunkte:</div>
            <pre style={{fontSize:10,color:'#f5a623',margin:0}}>{priceRows.slice(0,5).map(r=>`${new Date(r.ts).toISOString()}  →  ${r.price} €/MWh`).join('\n')}</pre>
          </div>
        )}
      </div>
    </div>
  );
}

import { useMemo, useRef, useState } from 'react';
import type { Figure } from '../solver/types';
import { fmtEng } from '../model/units';

const zig = (x: number, y: number, len: number, vertical = false) => {
  const pts: string[] = [];
  const n = 6;
  for (let i = 0; i <= n + 1; i++) {
    const t = i === 0 ? 0 : i === n + 1 ? len : ((i - 0.5) * len) / n;
    const o = i === 0 || i === n + 1 ? 0 : i % 2 ? -7 : 7;
    pts.push(vertical ? `${x + o},${y + t}` : `${x + t},${y + o}`);
  }
  return pts.join(' ');
};

/** Figure dispatcher: equivalent circuits or a plot. */
export function EquivFigure({ f }: { f: Figure }) {
  if (f.type === 'plot') return <PlotFigure f={f} />;
  return <EquivCircuit f={f} />;
}

type EqFig = Exclude<Figure, { type: 'plot' }>;

/** Tiny drawing of the Thevenin / Norton equivalent with the load. */
function EquivCircuit({ f }: { f: EqFig }) {
  const hasLoad = f.rl !== undefined;
  const Z = f.z ? 'Z' : 'R';
  const w = hasLoad ? 360 : 280;
  return (
    <svg className="equiv" viewBox={`0 0 ${w} 150`} width={w} height={150}>
      {f.type === 'thevenin' ? (
        <>
          {/* source on the left */}
          <line x1={40} y1={30} x2={40} y2={58} />
          <circle cx={40} cy={75} r={17} className="body" />
          <text x={40} y={70} className="sgn">+</text>
          <text x={40} y={86} className="sgn">−</text>
          <line x1={40} y1={92} x2={40} y2={120} />
          <text x={4} y={78} className="lbl">V<tspan baselineShift="sub" fontSize="9">th</tspan></text>
          <text x={8} y={142} className="val">{f.vthText ?? fmtEng(f.vth, 'V')}</text>
          <line x1={40} y1={30} x2={80} y2={30} />
          <polyline points={zig(80, 30, 60)} />
          <text x={110} y={16} className="lbl" textAnchor="middle">{Z}<tspan baselineShift="sub" fontSize="9">th</tspan> = {f.rthText ?? fmtEng(f.rth, 'Ω')}</text>
          <line x1={140} y1={30} x2={200} y2={30} />
          <line x1={40} y1={120} x2={200} y2={120} />
        </>
      ) : (
        <>
          <line x1={60} y1={30} x2={60} y2={58} />
          <circle cx={60} cy={75} r={17} className="body" />
          <line x1={60} y1={86} x2={60} y2={66} />
          <polygon points="60,62 55,70 65,70" className="arrow" />
          <line x1={60} y1={92} x2={60} y2={120} />
          <text x={6} y={70} className="lbl">I<tspan baselineShift="sub" fontSize="9">N</tspan></text>
          <text x={4} y={142} className="val">{f.inText ?? fmtEng(f.in, 'A')}</text>
          <line x1={60} y1={30} x2={200} y2={30} />
          <line x1={60} y1={120} x2={200} y2={120} />
          <line x1={130} y1={30} x2={130} y2={45} />
          <polyline points={zig(130, 45, 60, true)} />
          <line x1={130} y1={105} x2={130} y2={120} />
          <text x={140} y={80} className="lbl">{Z}<tspan baselineShift="sub" fontSize="9">N</tspan> = {f.rnText ?? fmtEng(f.rn, 'Ω')}</text>
        </>
      )}
      <circle cx={200} cy={30} r={4} className="term" />
      <circle cx={200} cy={120} r={4} className="term" />
      <text x={207} y={26} className="lbl">a</text>
      <text x={207} y={134} className="lbl">b</text>
      {hasLoad && (
        <>
          <line x1={200} y1={30} x2={270} y2={30} strokeDasharray="4 3" />
          <line x1={200} y1={120} x2={270} y2={120} strokeDasharray="4 3" />
          <line x1={270} y1={30} x2={270} y2={45} />
          <polyline points={zig(270, 45, 60, true)} />
          <line x1={270} y1={105} x2={270} y2={120} />
          <text x={280} y={72} className="lbl">{f.loadLabel}</text>
          <text x={280} y={88} className="val">{f.rlText ?? fmtEng(f.rl!, 'Ω')}</text>
        </>
      )}
    </svg>
  );
}

/* ------------------------------------------------------------------ line plot */

function niceTicks(lo: number, hi: number, n = 5): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

type PlotFig = Extract<Figure, { type: 'plot' }>;

/** Decade ticks (1, 10, 100…) for a log axis; adds 2 and 5 when the range is short. */
function logTicks(x0: number, x1: number): number[] {
  const out: number[] = [];
  const k0 = Math.floor(Math.log10(x0)), k1 = Math.ceil(Math.log10(x1));
  const mults = k1 - k0 <= 2 ? [1, 2, 5] : [1];
  for (let k = k0; k <= k1; k++) for (const m of mults) {
    const v = m * Math.pow(10, k);
    if (v >= x0 * 0.999 && v <= x1 * 1.001) out.push(Number(v.toPrecision(6)));
  }
  const step = Math.ceil(out.length / 7);
  return out.filter((_, i) => i % step === 0);
}

/** Single-series line chart with axes, key points and a hover crosshair + tooltip. */
function PlotFigure({ f }: { f: PlotFig }) {
  const W = 420, H = 230, ml = 58, mr = 16, mt = 14, mb = 38;
  const s = f.series[0];
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const geo = useMemo(() => {
    const x0 = Math.min(...s.xs), x1 = Math.max(...s.xs);
    let y0 = Math.min(...s.ys, ...(f.marks ?? []).map((m) => m.y)), y1 = Math.max(...s.ys, ...(f.marks ?? []).map((m) => m.y));
    if (y0 > 0 && y0 < 0.35 * y1) y0 = 0;
    if (y1 < 0 && y1 > 0.35 * y0) y1 = 0;
    if (y1 - y0 < 1e-12 * Math.max(1, Math.abs(y1))) {
      y0 -= Math.abs(y0) * 0.1 + 1e-9;
      y1 += Math.abs(y1) * 0.1 + 1e-9;
    }
    const pad = (y1 - y0) * 0.08;
    y0 -= y0 === 0 ? 0 : pad;
    y1 += pad;
    const lg = !!f.logX && x0 > 0;
    const tx = (x: number) => (lg ? Math.log10(x) : x);
    const X = (x: number) => ml + ((tx(x) - tx(x0)) / (tx(x1) - tx(x0) || 1)) * (W - ml - mr);
    const Y = (y: number) => mt + (1 - (y - y0) / (y1 - y0)) * (H - mt - mb);
    const d = s.xs.map((x, i) => `${i ? 'L' : 'M'}${X(x).toFixed(1)},${Y(s.ys[i]).toFixed(1)}`).join(' ');
    return { x0, x1, y0, y1, X, Y, d, xt: lg ? logTicks(x0, x1) : niceTicks(x0, x1, 5), yt: niceTicks(y0, y1, 4) };
  }, [s, f.marks, f.logX]);
  const fmtTick = (v: number, u: string) => fmtEng(v, u).replace(/ (\S*)$/, '\u2009$1');
  const onMove = (ev: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    if (px < ml || px > W - mr) return setHover(null);
    let best = 0;
    for (let i = 0; i < s.xs.length; i++) if (Math.abs(geo.X(s.xs[i]) - px) < Math.abs(geo.X(s.xs[best]) - px)) best = i;
    setHover(best);
  };
  const hx = hover !== null ? geo.X(s.xs[hover]) : 0, hy = hover !== null ? geo.Y(s.ys[hover]) : 0;
  return (
    <figure className="plot">
      <figcaption>{f.title}</figcaption>
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} onPointerMove={onMove} onPointerLeave={() => setHover(null)} role="img" aria-label={f.title}>
        {geo.yt.map((v) => (
          <g key={`y${v}`}>
            <line x1={ml} x2={W - mr} y1={geo.Y(v)} y2={geo.Y(v)} className={v === 0 ? 'zero' : 'grid'} />
            <text x={ml - 6} y={geo.Y(v)} className="tick" textAnchor="end" dominantBaseline="middle">
              {fmtTick(v, f.yUnit)}
            </text>
          </g>
        ))}
        {geo.xt.map((v) => (
          <text key={`x${v}`} x={geo.X(v)} y={H - mb + 15} className="tick" textAnchor="middle">
            {fmtTick(v, f.xUnit)}
          </text>
        ))}
        <line x1={ml} x2={W - mr} y1={H - mb} y2={H - mb} className="axis" />
        {f.logX && geo.xt.map((v) => <line key={`gx${v}`} x1={geo.X(v)} x2={geo.X(v)} y1={mt} y2={H - mb} className="grid" />)}
        {geo.x0 < 0 && <line x1={geo.X(0)} x2={geo.X(0)} y1={mt} y2={H - mb} className="grid t0" />}
        <text x={(ml + W - mr) / 2} y={H - 6} className="axlabel" textAnchor="middle">
          {f.xLabel} ({f.xUnit})
        </text>
        <path d={geo.d} className="series" />
        {f.marks?.map((m, i) => (
          <g key={i} className="pmark">
            <circle cx={geo.X(m.x)} cy={geo.Y(m.y)} r={4.5} />
            <text x={Math.min(W - mr - 4, geo.X(m.x) + 8)} y={geo.Y(m.y) - 9} textAnchor={geo.X(m.x) > W * 0.7 ? 'end' : 'start'}>
              {m.label}
            </text>
          </g>
        ))}
        {hover !== null && (
          <g className="crosshair">
            <line x1={hx} x2={hx} y1={mt} y2={H - mb} />
            <circle cx={hx} cy={hy} r={4.5} />
          </g>
        )}
        <rect x={ml} y={mt} width={W - ml - mr} height={H - mt - mb} fill="transparent" />
      </svg>
      {hover !== null && (
        <div className="plot-tip" style={{ left: `${(hx / W) * 100}%` }}>
          {f.xLabel} = {fmtEng(s.xs[hover], f.xUnit)} · {f.yLabel} = <strong>{fmtEng(s.ys[hover], f.yUnit)}</strong>
        </div>
      )}
    </figure>
  );
}

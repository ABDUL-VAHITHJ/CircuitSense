import type { Element, ElementType, Pt } from '../model/types';
import { fmtEng } from '../model/units';

export const G = 40; // pixels per grid unit

export const toPx = (p: Pt) => ({ x: p.x * G, y: p.y * G });

interface Props {
  e: Element;
  selected?: boolean;
  highlighted?: boolean;
  dim?: boolean;
  preview?: boolean;
  /** draw without label / hit area (palette icons) */
  icon?: boolean;
  /** label of the controlling element (dependent sources) */
  ctrlLabel?: string;
}

const zig = (half: number) => {
  const n = 6;
  const pts: string[] = [`${-half},0`];
  for (let i = 0; i < n; i++) pts.push(`${-half + ((i + 0.5) * 2 * half) / n},${i % 2 ? 8 : -8}`);
  pts.push(`${half},0`);
  return pts.join(' ');
};

/** Coil of `n` humps along x from -half to half, bulging toward -y. */
const coil = (half: number, n = 4) => {
  const w = (2 * half) / n;
  let d = `M${-half},0`;
  for (let i = 0; i < n; i++) d += ` a${w / 2},${w / 2} 0 0 1 ${w},0`;
  return d;
};

const DEP: Partial<Record<ElementType, string>> = { E: 'v', G: 'v', H: 'i', F: 'i' };

/** Text shown next to a part: "4.7 kΩ", "2·v(R2)", "10 V ∠30°"… */
export function valueText(e: Element, ctrlLabel?: string): string {
  switch (e.type) {
    case 'R':
      return fmtEng(e.value, 'Ω');
    case 'C':
      return fmtEng(e.value, 'F');
    case 'L':
      return fmtEng(e.value, 'H');
    case 'V':
    case 'I': {
      const base = fmtEng(e.value, e.type === 'V' ? 'V' : 'A');
      const extra = [e.phase ? `∠${e.phase}°` : '', e.freq !== undefined ? (e.freq === 0 ? 'DC' : `${fmtEng(e.freq, 'Hz')}`) : '', e.step ? 'u(t)' : ''].filter(Boolean).join(' ');
      return extra ? `${base} ${extra}` : base;
    }
    case 'E':
    case 'G':
    case 'H':
    case 'F':
      return `${Number(e.value.toPrecision(4))}·${DEP[e.type]}(${ctrlLabel ?? '?'})`;
    case 'D':
      return e.value ? `${e.value} V` : '';
    case 'XF':
      return (e.xmode ?? 'ideal') === 'ideal' ? `${Number(e.value.toPrecision(4))} : 1` : `L₁ ${fmtEng(e.value, 'H')} · L₂ ${fmtEng(e.L2 ?? 0, 'H')} · M ${fmtEng(e.M ?? 0, 'H')}`;
    default:
      return '';
  }
}

/** Draws one schematic element in pixel coordinates. */
export function ElementShape({ e, selected, highlighted, dim, preview, icon, ctrlLabel }: Props) {
  const cls = ['el', `el-${e.type}`, selected && 'sel', highlighted && 'hl', dim && 'dim', preview && 'preview'].filter(Boolean).join(' ');
  const a = toPx(e.a);
  if (e.type === 'GND') {
    return (
      <g className={cls}>
        <line x1={a.x} y1={a.y} x2={a.x} y2={a.y + 12} />
        <line x1={a.x - 12} y1={a.y + 12} x2={a.x + 12} y2={a.y + 12} />
        <line x1={a.x - 8} y1={a.y + 17} x2={a.x + 8} y2={a.y + 17} />
        <line x1={a.x - 4} y1={a.y + 22} x2={a.x + 4} y2={a.y + 22} />
        {!icon && <rect className="hit" x={a.x - 14} y={a.y - 4} width={28} height={30} />}
      </g>
    );
  }
  if (e.type === 'OA') return <OpAmpShape e={e} cls={cls} icon={icon} preview={preview} />;
  if (e.type === 'XF') return <XfShape e={e} cls={cls} icon={icon} preview={preview} />;
  const b = toPx(e.b);
  const dx = b.x - a.x, dy = b.y - a.y;
  const L = Math.hypot(dx, dy);
  if (L < 1) return null;
  const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (e.type === 'W') {
    return (
      <g className={cls}>
        <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
        {!icon && <line className="hit" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />}
      </g>
    );
  }
  const wantHalf: Partial<Record<ElementType, number>> = { R: 24, C: 6, L: 24, D: 9, SW: 18, SC: 10, OC: 10, E: 17, G: 17, H: 17, F: 17 };
  const want = wantHalf[e.type] ?? 17;
  const half = Math.min(want, L / 2 - 2);
  const mid = L / 2;
  const ux = dx / L, uy = dy / L;
  const cx = a.x + ux * mid, cy = a.y + uy * mid;
  // label position: above horizontal parts, right of vertical ones
  let nx = -uy, ny = ux;
  if (ny > 0.01 || (Math.abs(ny) <= 0.01 && nx < 0)) {
    nx = -nx;
    ny = -ny;
  }
  const vertical = Math.abs(nx) > Math.abs(ny);
  const offs: Partial<Record<ElementType, number>> = { R: 20, C: 22, L: 20, D: 22, SW: 24, SC: 14, OC: 16 };
  const off = offs[e.type] ?? 30;
  const lx = cx + nx * off, ly = cy + ny * off;
  const vt = valueText(e, ctrlLabel);
  const diamond = e.type === 'E' || e.type === 'G' || e.type === 'H' || e.type === 'F';
  const vSigns = e.type === 'V' || e.type === 'E' || e.type === 'H';
  const arrow = e.type === 'I' || e.type === 'G' || e.type === 'F';
  const acts = e.type === 'SW' && e.before !== undefined && !!e.before !== !!e.closed;
  const closedNow = !!e.closed;
  return (
    <g className={cls}>
      <g transform={`translate(${a.x},${a.y}) rotate(${ang})`}>
        <line x1={0} y1={0} x2={mid - half} y2={0} />
        <line x1={mid + half} y1={0} x2={L} y2={0} />
        <g transform={`translate(${mid},0)`}>
          {e.type === 'R' && <polyline points={zig(half)} />}
          {e.type === 'C' && (
            <>
              <line x1={-half} y1={-13} x2={-half} y2={13} className="plate" />
              <line x1={half} y1={-13} x2={half} y2={13} className="plate" />
            </>
          )}
          {e.type === 'L' && <path d={coil(half)} />}
          {(e.type === 'V' || e.type === 'I') && <circle r={half} className="body" />}
          {diamond && <polygon points={`${-half},0 0,${-half} ${half},0 0,${half}`} className="body" />}
          {arrow && (
            <>
              <line x1={half * 0.6} y1={0} x2={-half * 0.45} y2={0} />
              <polygon points={`${-half * 0.65},0 ${-half * 0.2},-5 ${-half * 0.2},5`} className="arrow" />
            </>
          )}
          {e.type === 'D' && (
            <>
              <polygon points={`${-half},-9 ${-half},9 ${half},0`} className="body diode" />
              <line x1={half} y1={-9} x2={half} y2={9} />
            </>
          )}
          {e.type === 'SW' && (
            <>
              <circle cx={-half} cy={0} r={3} className="pin" />
              <circle cx={half} cy={0} r={3} className="pin" />
              {closedNow ? <line x1={-half} y1={0} x2={half} y2={0} /> : <line x1={-half} y1={0} x2={half * 0.85} y2={-14} />}
              {acts && <path d={closedNow ? 'M-6,-22 A16,16 0 0 1 12,-10' : 'M12,-8 A16,16 0 0 0 -6,-22'} className="act" />}
            </>
          )}
          {e.type === 'SC' && <line x1={-half} y1={0} x2={half} y2={0} className="short" />}
          {e.type === 'OC' && (
            <>
              <circle cx={-half} cy={0} r={3} className="pin" />
              <circle cx={half} cy={0} r={3} className="pin" />
            </>
          )}
        </g>
        {!icon && <line className="hit" x1={0} y1={0} x2={L} y2={0} />}
      </g>
      {vSigns && (
        <g className="sign">
          {/* + near terminal a, − near terminal b, drawn upright */}
          <line x1={cx - ux * 8 - 3.5} y1={cy - uy * 8} x2={cx - ux * 8 + 3.5} y2={cy - uy * 8} />
          <line x1={cx - ux * 8} y1={cy - uy * 8 - 3.5} x2={cx - ux * 8} y2={cy - uy * 8 + 3.5} />
          <line x1={cx + ux * 8 - 3.5} y1={cy + uy * 8} x2={cx + ux * 8 + 3.5} y2={cy + uy * 8} />
        </g>
      )}
      {!preview && !icon && (
        <text className="label" x={lx} y={ly} textAnchor={vertical ? 'start' : 'middle'} dominantBaseline="middle">
          <tspan className="lab">{e.label}</tspan>
          {vt && (
            <tspan className="val" dx={6}>
              {vt}
            </tspan>
          )}
          {acts && (
            <tspan className="val act-t" dx={6}>
              t=0
            </tspan>
          )}
        </text>
      )}
    </g>
  );
}

/** Ideal op-amp: a = inverting (−) input, b = non-inverting (+) input, c = output. */
function OpAmpShape({ e, cls, icon, preview }: { e: Element; cls: string; icon?: boolean; preview?: boolean }) {
  const A = toPx(e.a), B = toPx(e.b), C = toPx(e.c ?? e.a);
  const m = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
  const L = Math.hypot(C.x - m.x, C.y - m.y);
  if (L < 1) return null;
  const u = { x: (C.x - m.x) / L, y: (C.y - m.y) / L };
  const n = { x: -u.y, y: u.x };
  const ang = (Math.atan2(u.y, u.x) * 180) / Math.PI;
  const ya = (A.x - m.x) * n.x + (A.y - m.y) * n.y;
  const yb = (B.x - m.x) * n.x + (B.y - m.y) * n.y;
  const x0 = 0.6 * G, x1 = L - 0.6 * G, h = 1.6 * G;
  const at = (lx: number, ly: number) => ({ x: m.x + u.x * lx + n.x * ly, y: m.y + u.y * lx + n.y * ly });
  const sa = at(x0 + 11, ya), sb = at(x0 + 11, yb);
  const lab = at((x0 + x1) / 2 - 4, 0);
  return (
    <g className={cls}>
      <g transform={`translate(${m.x},${m.y}) rotate(${ang})`}>
        <line x1={0} y1={ya} x2={x0} y2={ya} />
        <line x1={0} y1={yb} x2={x0} y2={yb} />
        <line x1={x1} y1={0} x2={L} y2={0} />
        <polygon points={`${x0},${-h} ${x0},${h} ${x1},0`} className="body" />
        {!icon && <polygon points={`${x0},${-h} ${x0},${h} ${x1},0`} className="hit" />}
      </g>
      <g className="sign">
        <line x1={sa.x - 4} y1={sa.y} x2={sa.x + 4} y2={sa.y} />
        <line x1={sb.x - 4} y1={sb.y} x2={sb.x + 4} y2={sb.y} />
        <line x1={sb.x} y1={sb.y - 4} x2={sb.x} y2={sb.y + 4} />
      </g>
      {!preview && !icon && (
        <text className="label" x={lab.x} y={lab.y} textAnchor="middle" dominantBaseline="middle">
          <tspan className="lab">{e.label}</tspan>
        </text>
      )}
    </g>
  );
}

/** Transformer: primary a (dot) – b, secondary c (dot) – d. */
function XfShape({ e, cls, icon, preview }: { e: Element; cls: string; icon?: boolean; preview?: boolean }) {
  const A = toPx(e.a), B = toPx(e.b), C = toPx(e.c ?? e.a), D = toPx(e.d ?? e.b);
  const w = Math.hypot(C.x - A.x, C.y - A.y);
  if (w < 1) return null;
  const u = { x: (C.x - A.x) / w, y: (C.y - A.y) / w };
  const n = { x: -u.y, y: u.x };
  const ang = (Math.atan2(u.y, u.x) * 180) / Math.PI;
  const yb = (B.x - A.x) * n.x + (B.y - A.y) * n.y;
  const yd = (D.x - A.x) * n.x + (D.y - A.y) * n.y;
  const s = Math.sign(yb) || 1;
  const xp = 0.95 * G, xs = w - 0.95 * G;
  const top = 0.2 * yb, bot = 0.8 * yb;
  const half = Math.abs(bot - top) / 2;
  const ideal = (e.xmode ?? 'ideal') === 'ideal';
  const secDotTop = Math.abs(yd) > Math.abs(yb) / 2; // c is the dotted secondary terminal; it is at the top when d is below
  const at = (lx: number, ly: number) => ({ x: A.x + u.x * lx + n.x * ly, y: A.y + u.y * lx + n.y * ly });
  const lab = at(w / 2, -s * 16);
  // c, d positions in local frame (c at y = 0 normally)
  return (
    <g className={cls}>
      <g transform={`translate(${A.x},${A.y}) rotate(${ang})`}>
        <polyline points={`0,0 ${xp},0 ${xp},${top}`} />
        <g transform={`translate(${xp},${(top + bot) / 2}) rotate(${s > 0 ? 90 : -90})`}>
          <path d={coil(half)} />
        </g>
        <polyline points={`${xp},${bot} ${xp},${yb} 0,${yb}`} />
        <polyline points={`${w},0 ${xs},0 ${xs},${top}`} />
        <g transform={`translate(${xs},${(top + bot) / 2}) rotate(${s > 0 ? -90 : 90})`}>
          <path d={coil(half)} />
        </g>
        <polyline points={`${xs},${bot} ${xs},${yd} ${w},${yd}`} />
        {ideal ? (
          <>
            <line x1={w / 2 - 3} y1={top} x2={w / 2 - 3} y2={bot} className="core" />
            <line x1={w / 2 + 3} y1={top} x2={w / 2 + 3} y2={bot} className="core" />
          </>
        ) : (
          <line x1={w / 2} y1={top} x2={w / 2} y2={bot} className="core air" />
        )}
        <circle cx={xp - 12} cy={top + 4 * s} r={3.2} className="dot" />
        <circle cx={xs + 12} cy={secDotTop ? top + 4 * s : bot - 4 * s} r={3.2} className="dot" />
        {!icon && <rect className="hit" x={0} y={Math.min(0, yb)} width={w} height={Math.abs(yb)} />}
      </g>
      {!preview && !icon && (
        <text className="label" x={lab.x} y={lab.y} textAnchor="middle" dominantBaseline="middle">
          <tspan className="lab">{e.label}</tspan>
          <tspan className="val" dx={6}>
            {valueText(e)}
          </tspan>
        </text>
      )}
    </g>
  );
}

/** Small palette icon for a tool. */
export function ToolIcon({ type }: { type: ElementType | 'select' | 'delete' | 'box' | 'pan' }) {
  if (type === 'box')
    return (
      <svg viewBox="0 0 24 24" className="ticon">
        <rect x="3" y="4" width="15" height="12" rx="1.5" className="strokeink" strokeDasharray="3 2.4" />
        <path d="M13 11l8 6-4 .6 2 4-1.6.7-2-4-2.4 2.7z" className="fillink" />
      </svg>
    );
  if (type === 'pan')
    return (
      <svg viewBox="0 0 24 24" className="ticon">
        <path d="M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3" className="strokeink" />
      </svg>
    );
  if (type === 'select')
    return (
      <svg viewBox="0 0 24 24" className="ticon">
        <path d="M6 3l12 9-6 1 3 6-2.5 1-3-6-3.5 4z" className="fillink" />
      </svg>
    );
  if (type === 'delete')
    return (
      <svg viewBox="0 0 24 24" className="ticon">
        <path d="M6 6l12 12M18 6L6 18" className="strokeink" />
      </svg>
    );
  const e: Element = { id: 'icon', type, label: '', value: 2, a: { x: 0, y: 0 }, b: { x: 2, y: 0 }, closed: false };
  let vb = '-6 -24 92 48';
  if (type === 'GND') {
    e.a = { x: 1, y: 0 };
    vb = '20 -8 40 40';
  } else if (type === 'OA') {
    e.a = { x: 0, y: -1 };
    e.b = { x: 0, y: 1 };
    e.c = { x: 4, y: 0 };
    vb = '-6 -76 172 152';
  } else if (type === 'XF') {
    e.b = { x: 0, y: 3 };
    e.c = { x: 3, y: 0 };
    e.d = { x: 3, y: 3 };
    e.xmode = 'ideal';
    vb = '-8 -8 136 136';
  }
  return (
    <svg viewBox={vb} className="ticon">
      <ElementShape e={e} icon />
    </svg>
  );
}

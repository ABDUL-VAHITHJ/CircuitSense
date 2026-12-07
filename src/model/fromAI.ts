import type { AnalysisSettings, Circuit, Domain, Element, ElementType, Method, Pt, Target } from './types';
import { newId } from './examples';
import { key } from './netlist';

/** Shape returned by /api/interpret (mirrors server/ai.ts InterpretSchema). */
export interface Interpretation {
  description: string;
  points: { id: string; x: number; y: number }[];
  components: {
    kind: keyof typeof KIND;
    label: string;
    value: number | null;
    from: string;
    to: string;
    pin3?: string | null;
    pin4?: string | null;
    control_label?: string | null;
    phase_deg?: number | null;
    switch_closed?: boolean | null;
    switch_before?: boolean | null;
  }[];
  terminal_labels: { point: string; label: string }[];
  unsupported: string[];
  uncertain: string[];
  question: string | null;
  suggested_target: { kind: Target['kind']; element_label: string | null; point1: string | null; point2: string | null } | null;
  suggested_method: Method | null;
  suggested_analysis?: Domain | null;
  frequency_hz?: number | null;
}

export interface ImportResult {
  circuit: Circuit;
  notes: string[];
  target: Target | null;
  method: Method | null;
  terminals: { at: Pt; label: string }[];
  analysis?: Partial<AnalysisSettings>;
}

const KIND = {
  resistor: 'R', capacitor: 'C', inductor: 'L', voltage_source: 'V', current_source: 'I',
  vcvs: 'E', vccs: 'G', ccvs: 'H', cccs: 'F', diode: 'D', switch: 'SW', short: 'SC', opamp: 'OA', transformer: 'XF', wire: 'W', ground: 'GND',
} as const satisfies Record<string, ElementType>;
const DEFAULT: Partial<Record<ElementType, number>> = { R: 1, C: 1e-6, L: 1e-3, V: 1, I: 1, E: 1, G: 1, H: 1, F: 1, D: 0, SW: 0, SC: 0, OA: 0, XF: 1 };
const UNIT: Partial<Record<ElementType, string>> = { R: 'Ω', C: 'F', L: 'H', V: 'V', I: 'A' };
const NEEDS_VALUE: ElementType[] = ['R', 'C', 'L', 'V', 'I', 'E', 'G', 'H', 'F', 'XF'];

/** Turn Claude's reading of the image into editor elements, tidying the layout. */
export function fromInterpretation(it: Interpretation): ImportResult {
  const notes: string[] = [];
  const raw = new Map(it.points.map((p) => [p.id, { x: Math.round(p.x), y: Math.round(p.y) }]));
  const comps = it.components.filter(
    (c) => c.kind in KIND && raw.has(c.from) && (c.kind === 'ground' || raw.has(c.to)) && (c.kind !== 'opamp' || raw.has(c.pin3 ?? '')) && (c.kind !== 'transformer' || (raw.has(c.pin3 ?? '') && raw.has(c.pin4 ?? ''))),
  );
  const dropped = it.components.length - comps.length;
  if (dropped) notes.push(`${dropped} part(s) referred to unknown points and were skipped. Please check the drawing.`);

  // normalise: move to the top-left and make every component at least 3 grid units long
  const ps = [...raw.values()];
  const minX = Math.min(...ps.map((p) => p.x)), minY = Math.min(...ps.map((p) => p.y));
  let minLen = Infinity;
  for (const c of comps) {
    if (c.kind === 'wire' || c.kind === 'ground') continue;
    const a = raw.get(c.from)!, b = raw.get(c.to)!;
    const len = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    if (len > 0) minLen = Math.min(minLen, len);
  }
  const k = isFinite(minLen) && minLen < 3 ? Math.min(4, Math.ceil(3 / minLen)) : 1;
  const P = (id: string): Pt => {
    const p = raw.get(id)!;
    return { x: (p.x - minX) * k + 2, y: (p.y - minY) * k + 2 };
  };

  const elements: Element[] = [];
  const used = new Set<string>();
  const counters: Partial<Record<ElementType, number>> = {};
  const prefix: Partial<Record<ElementType, string>> = { R: 'R', C: 'C', L: 'L', V: 'Vs', I: 'Is', E: 'E', G: 'G', H: 'H', F: 'F', D: 'D', SW: 'S', SC: 'SC', OA: 'U', XF: 'T' };
  const ctrlWanted: [Element, string][] = [];
  for (const c of comps) {
    const t = KIND[c.kind];
    const a = P(c.from);
    if (t === 'GND') {
      elements.push({ id: newId(), type: 'GND', label: '', value: 0, a, b: a });
      continue;
    }
    const b = P(c.to);
    if (a.x === b.x && a.y === b.y) continue;
    if (t === 'W') {
      elements.push({ id: newId(), type: 'W', label: '', value: 0, a, b });
      continue;
    }
    let label = (c.label || '').replace(/\s+/g, '');
    if (!label || used.has(label)) {
      do label = `${prefix[t]}${(counters[t] = (counters[t] ?? 0) + 1)}`;
      while (used.has(label));
    }
    used.add(label);
    let value = c.value;
    if (value === null || !isFinite(value) || ((t === 'R' || t === 'C' || t === 'L' || t === 'XF') && value <= 0)) {
      if (NEEDS_VALUE.includes(t)) notes.push(`The value of ${label} was not readable, so it was set to ${DEFAULT[t]} ${UNIT[t] ?? ''}. Click it and type the right value.`);
      value = DEFAULT[t] ?? 0;
    }
    const e: Element = { id: newId(), type: t, label, value, a, b };
    if (t === 'OA') e.c = P(c.pin3!);
    if (t === 'XF') {
      e.c = P(c.pin3!);
      e.d = P(c.pin4!);
      e.xmode = 'ideal';
    }
    if ((t === 'V' || t === 'I') && c.phase_deg) e.phase = c.phase_deg;
    if (t === 'SW') {
      e.closed = c.switch_closed ?? true;
      if (c.switch_before !== null && c.switch_before !== undefined) e.before = c.switch_before;
    }
    if ((t === 'E' || t === 'G' || t === 'H' || t === 'F') && c.control_label) ctrlWanted.push([e, c.control_label]);
    elements.push(e);
  }
  for (const [e, l] of ctrlWanted) {
    const ctl = elements.find((x) => x.label.toLowerCase() === l.replace(/\s+/g, '').toLowerCase());
    if (ctl) e.ctrl = ctl.id;
    else notes.push(`${e.label}: could not find its controlling element "${l}". Click it and choose one.`);
  }

  const byLabel = (l: string | null) => (l ? elements.find((e) => e.label.toLowerCase() === l.replace(/\s+/g, '').toLowerCase()) : undefined);
  const ptKey = (id: string | null) => (id && raw.has(id) ? key(P(id)) : undefined);
  let target: Target | null = null;
  const st = it.suggested_target;
  if (st) {
    const el = byLabel(st.element_label)?.id;
    const p1 = ptKey(st.point1), p2 = ptKey(st.point2);
    switch (st.kind) {
      case 'current':
      case 'voltage':
      case 'power':
        if (el) target = { kind: st.kind, el };
        break;
      case 'nodeVoltage':
        if (p1) target = { kind: 'nodeVoltage', node: p1 };
        break;
      case 'thevenin':
      case 'norton':
      case 'maxpower':
        if (el) target = { kind: st.kind, el };
        else if (p1 && p2) target = { kind: st.kind, p: p1, q: p2 };
        break;
      case 'req':
        if (p1 && p2) target = { kind: 'req', p: p1, q: p2 };
        break;
      case 'all':
        target = { kind: 'all' };
    }
  }
  const terminals = it.terminal_labels.filter((t) => raw.has(t.point)).map((t) => ({ at: P(t.point), label: t.label }));
  const analysis: Partial<AnalysisSettings> | undefined = it.suggested_analysis
    ? { domain: it.suggested_analysis, ...(it.frequency_hz ? { freq: Number(it.frequency_hz.toPrecision(6)), freqUnit: 'Hz' as const } : {}) }
    : undefined;
  return { circuit: { elements }, notes, target, method: it.suggested_method, terminals, analysis };
}

/** Downscale an image file to a data URL that is light enough to send. */
export async function prepareImage(file: Blob, maxSide = 1600): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('Could not open that image.'));
      i.src = url;
    });
    const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * s);
    c.height = Math.round(img.naturalHeight * s);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.92);
  } finally {
    URL.revokeObjectURL(url);
  }
}

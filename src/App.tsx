import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, type Tool } from './components/Canvas';
import { ToolIcon } from './components/symbols';
import { Chat, type ChatMsg } from './components/Chat';
import { ExamplePicker, Inspector, IssuesList, PartsList, TargetPicker } from './components/LeftPanel';
import { renamePart } from './model/labels';
import { SolutionPanel } from './components/SolutionPanel';
import * as api from './api';
import { EXAMPLES } from './model/examples';
import { describeCircuit, describeSettings, describeSolution } from './model/describe';
import { fromInterpretation, prepareImage, type Interpretation } from './model/fromAI';
import { buildNetlist } from './model/netlist';
import { DEFAULT_ANALYSIS, DOMAIN_INFO, type AnalysisSettings, type Circuit, type Method, type Pt, type Target } from './model/types';
import { analyze } from './solver/analyze';
import { STANDALONE } from './config';
import type { Solution, Step } from './solver/types';

const STORE = 'circuitsense.v1';

interface Saved {
  circuit: Circuit;
  target: Target;
  method: Method;
  analysis?: AnalysisSettings;
}

type Theme = 'light' | 'dark';
const THEME_KEY = 'circuitsense.theme';
function initialTheme(): Theme {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === 'light' || t === 'dark') return t;
  } catch {
    /* ignore */
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function loadSaved(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? '');
    if (s?.circuit?.elements) return s;
  } catch {
    /* first visit */
  }
  const c = EXAMPLES[0].build();
  const r2 = c.elements.find((e) => e.label === 'R2')!;
  return { circuit: c, target: { kind: 'current', el: r2.id }, method: 'auto' };
}

interface ToolDef {
  t: Tool;
  label: string;
  key?: string;
  title: string;
  hint?: string;
}
const TOOL_GROUPS: { name: string; tools: ToolDef[] }[] = [
  {
    name: 'Edit',
    tools: [
      { t: 'select', label: 'Select', key: 'S', title: 'Click a part to edit it, double-click to rename it, drag empty space to move around (S)' },
      { t: 'box', label: 'Box select', key: 'B', title: 'Drag a box around several parts, then delete or move them together (B)', hint: 'Drag a box over the parts you want. Click the red ✕ (or press Delete) to remove them, or drag them to move them. Shift adds more.' },
      { t: 'pan', label: 'Pan', key: 'H', title: 'Drag to move around the canvas (H). With any tool: hold Space or the middle mouse button and drag', hint: 'Drag to move around the canvas. With any tool you can also hold Space (or the middle mouse button) and drag. Mouse wheel zooms.' },
      { t: 'W', label: 'Wire', key: 'W', title: 'Draw wires: click start, click end, keeps going. Right-click / Esc to stop (W)', hint: 'Click to start a wire, click again to bend/finish. Right-click or Esc to stop.' },
      { t: 'GND', label: 'Ground', key: 'G', title: 'Ground / reference node (G)', hint: 'Click a point to place the ground (reference) symbol.' },
      { t: 'delete', label: 'Erase', key: 'X', title: 'Click parts to delete them (X)' },
    ],
  },
  {
    name: 'Passive',
    tools: [
      { t: 'R', label: 'Resistor', key: 'R', title: 'Resistor: click both ends (R)', hint: 'Click one end, then the other end of the resistor.' },
      { t: 'C', label: 'Capacitor', key: 'C', title: 'Capacitor: click both ends (C)', hint: 'Click one end, then the other end of the capacitor.' },
      { t: 'L', label: 'Inductor', key: 'L', title: 'Inductor: click both ends (L)', hint: 'Click one end, then the other end of the inductor.' },
    ],
  },
  {
    name: 'Sources',
    tools: [
      { t: 'V', label: 'V source', key: 'V', title: 'Independent voltage source: click the − end, then the + end (V)', hint: 'Click the − end first, then the + end.' },
      { t: 'I', label: 'I source', key: 'I', title: 'Independent current source: click the tail, then the arrow end (I)', hint: 'Click the tail first, then where the arrow points.' },
      { t: 'E', label: 'VCVS', title: 'Voltage-controlled voltage source (μ·v): click −, then +', hint: 'VCVS: click the − end first, then the + end. Then pick the controlling element.' },
      { t: 'G', label: 'VCCS', title: 'Voltage-controlled current source (gₘ·v): click the tail, then the arrow end', hint: 'VCCS: click the tail first, then the arrow end. Then pick the controlling element.' },
      { t: 'H', label: 'CCVS', title: 'Current-controlled voltage source (r·i): click −, then +', hint: 'CCVS: click the − end first, then the + end. Then pick the controlling element.' },
      { t: 'F', label: 'CCCS', title: 'Current-controlled current source (β·i): click the tail, then the arrow end', hint: 'CCCS: click the tail first, then the arrow end. Then pick the controlling element.' },
    ],
  },
  {
    name: 'Devices',
    tools: [
      { t: 'D', label: 'Diode', key: 'D', title: 'Ideal diode: click the anode, then the cathode (D)', hint: 'Click the anode (+) first, then the cathode.' },
      { t: 'SW', label: 'Switch', key: 'K', title: 'Switch (open/closed, can act at t = 0) (K)', hint: 'Click both ends of the switch. Set its position (and what it does at t = 0) in the panel.' },
      { t: 'OA', label: 'Op-amp', key: 'O', title: 'Ideal op-amp: one click places it (O)', hint: 'Click to place the op-amp (− input on top, + input below, output on the right).' },
      { t: 'XF', label: 'Transformer', key: 'T', title: 'Transformer / coupled coils: one click places it (T)', hint: 'Click to place the transformer (primary on the left, secondary on the right).' },
      { t: 'SC', label: 'Short', title: 'Short circuit (0 Ω link, acts like an ammeter)', hint: 'Click both ends of the short circuit.' },
      { t: 'OC', label: 'Open', title: 'Open circuit (a pair of open terminals, acts like a voltmeter)', hint: 'Click both ends of the open terminals.' },
    ],
  },
];
const TOOLS = TOOL_GROUPS.flatMap((g) => g.tools);

/** Panel layout (collapsed / width), remembered between visits. */
interface Layout {
  palette: boolean;
  left: boolean;
  right: boolean;
  leftW: number;
  rightW: number;
}
const LAYOUT_KEY = 'circuitsense.layout';
const DEFAULT_LAYOUT: Layout = { palette: true, left: true, right: true, leftW: 310, rightW: 440 };
function loadLayout(): Layout {
  try {
    return { ...DEFAULT_LAYOUT, ...JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '{}') };
  } catch {
    return DEFAULT_LAYOUT;
  }
}
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

export default function App() {
  const saved = useRef(loadSaved()).current;
  // ---- circuit + undo history
  const [circuit, setCircuit] = useState<Circuit>(saved.circuit);
  const committed = useRef<Circuit>(saved.circuit);
  const [past, setPast] = useState<Circuit[]>([]);
  const [future, setFuture] = useState<Circuit[]>([]);
  const onChange = useCallback((c: Circuit, commit: boolean) => {
    setCircuit(c);
    if (commit && c !== committed.current) {
      const prev = committed.current;
      setPast((p) => [...p.slice(-80), prev]);
      setFuture([]);
      committed.current = c;
    }
  }, []);
  const undo = () => {
    if (!past.length) return;
    setToast(null);
    const prev = past[past.length - 1];
    setPast(past.slice(0, -1));
    setFuture((f) => [committed.current, ...f]);
    committed.current = prev;
    setCircuit(prev);
  };
  const redo = () => {
    if (!future.length) return;
    const nxt = future[0];
    setFuture(future.slice(1));
    setPast((p) => [...p, committed.current]);
    committed.current = nxt;
    setCircuit(nxt);
  };

  const [tool, setTool] = useState<Tool>('select');
  const [selectedId, setSelected] = useState<string | null>(null);
  const [multi, setMulti] = useState<string[]>([]);
  const [layout, setLayout] = useState<Layout>(loadLayout);
  const [toast, setToast] = useState<{ text: string; undo?: boolean } | null>(null);
  const [partsOpen, setPartsOpen] = useState(false);
  // palette: one row that scrolls sideways when the canvas column is narrow
  const paletteRef = useRef<HTMLDivElement>(null);
  const [palScroll, setPalScroll] = useState({ l: false, r: false });
  const updatePalScroll = useCallback(() => {
    const el = paletteRef.current;
    if (!el) return;
    setPalScroll({ l: el.scrollLeft > 2, r: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
  }, []);
  useEffect(() => {
    updatePalScroll();
    const el = paletteRef.current;
    if (!el) return;
    const ro = new ResizeObserver(updatePalScroll);
    ro.observe(el);
    return () => ro.disconnect();
  });
  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch {
      /* ignore */
    }
  }, [layout]);
  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(h);
  }, [toast]);
  useEffect(() => {
    if (tool !== 'select' && tool !== 'box') setMulti([]);
  }, [tool]);
  const [target, setTarget] = useState<Target>(saved.target);
  const [method, setMethod] = useState<Method>(saved.method);
  const [analysis, setAnalysis] = useState<AnalysisSettings>({ ...DEFAULT_ANALYSIS, ...(saved.analysis ?? {}) });
  const [theme, setTheme] = useState<Theme>(initialTheme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* ignore */
    }
  }, [theme]);
  const [solution, setSolution] = useState<Solution | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [solvedKey, setSolvedKey] = useState('');
  const [highlight, setHighlight] = useState<Set<string>>(new Set());
  const [showNodes, setShowNodes] = useState(true);
  const [fitSignal, setFitSignal] = useState(0);
  const [refImage, setRefImage] = useState<string | null>(null);
  const [refOpen, setRefOpen] = useState(true);
  const [aiReady, setAiReady] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [reading, setReading] = useState<Interpretation | null>(null);
  const [importNotes, setImportNotes] = useState<string[]>([]);
  const [marks, setMarks] = useState<{ at: Pt; label: string }[]>([]);
  const [describeOpen, setDescribeOpen] = useState(false);
  const [describeText, setDescribeText] = useState('');
  const [chatMsgs, setChatMsgs] = useState<ChatMsg[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const netlist = useMemo(() => buildNetlist(circuit), [circuit]);
  const settingsKey = JSON.stringify([circuit, target, method, analysis]);
  const stale = !!solution && solvedKey !== settingsKey;

  useEffect(() => {
    if (!STANDALONE) api.aiStatus().then(setAiReady);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(STORE, JSON.stringify({ circuit, target, method, analysis }));
    } catch {
      /* storage full: ignore */
    }
  }, [circuit, target, method, analysis]);

  // ---- solve
  const runWith = useCallback((c: Circuit, t: Target, m: Method, a: AnalysisSettings) => {
    let res;
    try {
      res = analyze(c, t, m, a);
    } catch (e) {
      res = { error: `Something went wrong while solving: ${(e as Error).message}. Please check the circuit.` };
    }
    setHighlight(new Set());
    setSolvedKey(JSON.stringify([c, t, m, a]));
    if (res.error) {
      setSolution(null);
      setError(res.error);
    } else {
      setSolution(res.solution!);
      setError(null);
    }
  }, []);
  const run = () => runWith(circuit, target, method, analysis);

  // ---- editing helpers
  const renameEl = (id: string, text: string): string | null => {
    const r = renamePart(circuit, id, text);
    if (r.error) return r.error;
    onChange(r.circuit!, true);
    return null;
  };
  const updateEl = (e: import('./model/types').Element) => onChange({ elements: circuit.elements.map((x) => (x.id === e.id ? e : x)) }, true);
  const deleteMany = (ids: string[]) => {
    if (!ids.length) return;
    const set = new Set(ids);
    onChange({ elements: circuit.elements.filter((e) => !set.has(e.id)) }, true);
    setMulti([]);
    if (selectedId && set.has(selectedId)) setSelected(null);
    setToast({ text: `Deleted ${ids.length} part${ids.length > 1 ? 's' : ''}.`, undo: true });
  };
  const clearAll = () => {
    if (!circuit.elements.length) return;
    onChange({ elements: [] }, true);
    setSelected(null);
    setMulti([]);
    setSolution(null);
    setError(null);
    setReading(null);
    setImportNotes([]);
    setMarks([]);
    setToast({ text: 'Canvas cleared.', undo: true });
  };
  const setL = (patch: Partial<Layout>) => setLayout((l) => ({ ...l, ...patch }));
  const focusMode = !layout.palette && !layout.left && !layout.right;
  const toggleFocus = () => {
    setL(focusMode ? { palette: true, left: true, right: true } : { palette: false, left: false, right: false });
    setTimeout(() => setFitSignal((x) => x + 1), 60);
  };
  const startResize = (side: 'left' | 'right') => (ev: React.PointerEvent) => {
    ev.preventDefault();
    const x0 = ev.clientX, w0 = side === 'left' ? layout.leftW : layout.rightW;
    const move = (e: PointerEvent) => {
      const dx = e.clientX - x0;
      if (side === 'left') setL({ leftW: clamp(w0 + dx, 240, 560) });
      else setL({ rightW: clamp(w0 - dx, 320, Math.max(360, window.innerWidth * 0.6)) });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---- examples
  const loadExample = (i: number) => {
    const ex = EXAMPLES[i];
    const c = ex.build();
    onChange(c, true);
    setSelected(null);
    setSolution(null);
    setError(null);
    setReading(null);
    setImportNotes([]);
    setMarks([]);
    if (ex.suggest) {
      const el = c.elements.find((e) => e.label === ex.suggest!.label);
      setTarget(ex.suggest.kind === 'all' || !el ? { kind: 'all' } : ({ kind: ex.suggest.kind, el: el.id } as Target));
      setMethod(ex.suggest.method);
    }
    const a: AnalysisSettings = { ...DEFAULT_ANALYSIS, ...(ex.analysis ?? {}) };
    if (ex.ports) {
      const k = (p: [number, number]) => `${p[0]},${p[1]}`;
      a.port = { p1: k(ex.ports[0]), q1: k(ex.ports[1]), p2: k(ex.ports[2]), q2: k(ex.ports[3]) };
    }
    setAnalysis(a);
    setFitSignal((x) => x + 1);
  };

  // ---- image / description -> circuit
  const applyInterpretation = (it: Interpretation) => {
    const r = fromInterpretation(it);
    onChange(r.circuit, true);
    setReading(it);
    setImportNotes(r.notes);
    setMarks(r.terminals);
    setSelected(null);
    setSolution(null);
    setError(null);
    if (r.target) setTarget(r.target);
    else setTarget({ kind: 'all' });
    if (r.method) setMethod(r.method);
    if (r.analysis) setAnalysis({ ...analysis, ...r.analysis });
    setPartsOpen(true);
    setL({ left: true });
    setTool('select');
    setTimeout(() => setFitSignal((x) => x + 1), 30);
  };
  const handleImage = async (file: Blob) => {
    try {
      const data = await prepareImage(file);
      setRefImage(data);
      setRefOpen(true);
      if (!aiReady) {
        setImportNotes([
          STANDALONE
            ? 'Your picture is shown on the canvas for reference. Trace the circuit with the tools above (the offline version cannot read images automatically), then press Run.'
            : 'AI reading is off (no API key), so the picture is shown for reference. Draw the circuit with the tools above, then press Run.',
        ]);
        return;
      }
      setBusy('Reading your circuit… this can take up to a minute.');
      applyInterpretation(await api.interpret(data, null));
    } catch (e) {
      setImportNotes([`Could not read the circuit: ${(e as Error).message}`]);
    } finally {
      setBusy(null);
    }
  };
  const handleDescribe = async () => {
    if (!describeText.trim()) return;
    try {
      setBusy('Building the circuit from your description…');
      applyInterpretation(await api.interpret(null, describeText));
      setDescribeOpen(false);
    } catch (e) {
      setImportNotes([`Could not build the circuit: ${(e as Error).message}`]);
    } finally {
      setBusy(null);
    }
  };

  // paste an image anywhere
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      const f = item?.getAsFile();
      if (f) {
        e.preventDefault();
        handleImage(f);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  // ---- keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setTool('box');
        setSelected(null);
        setMulti(circuit.elements.map((x) => x.id));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && multi.length) {
        e.preventDefault();
        deleteMany(multi);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        onChange({ elements: circuit.elements.filter((x) => x.id !== selectedId) }, true);
        setSelected(null);
        return;
      }
      if (e.key === 'Escape') {
        setTool('select');
        setSelected(null);
        setMulti([]);
        return;
      }
      const t = TOOLS.find((x) => x.key && x.key.toLowerCase() === e.key.toLowerCase());
      if (t) setTool(t.t);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---- chat
  const sendChat = async (text: string) => {
    const history = chatMsgs.filter((m) => !m.error).map(({ role, content }) => ({ role, content }));
    setChatMsgs((m) => [...m, { role: 'user', content: text }]);
    setChatBusy(true);
    try {
      const r = await api.chat({
        message: text,
        history,
        circuit: describeCircuit(circuit, netlist),
        settings: describeSettings(target, method, circuit, netlist, analysis),
        solution: solution && !stale ? describeSolution(solution) : null,
      });
      const applied = applyActions(r.actions);
      setChatMsgs((m) => [...m, { role: 'assistant', content: r.reply + (applied ? `\n\n*${applied}*` : '') }]);
    } catch (e) {
      setChatMsgs((m) => [...m, { role: 'assistant', content: (e as Error).message, error: true }]);
    } finally {
      setChatBusy(false);
    }
  };

  const applyActions = (actions: api.ChatAction[]): string => {
    let c = circuit, t = target, m = method, an = analysis;
    let doRun = false;
    const done: string[] = [];
    const findEl = (l: string | null) => (l ? c.elements.find((e) => e.label.toLowerCase() === l.replace(/\s+/g, '').toLowerCase()) : undefined);
    const nodeKeyByName = (n: string | null) => {
      if (!n) return undefined;
      const s = n.trim().toUpperCase().replace(/^NODE\s*/, '');
      const ni = netlist.nodeInfo.find((x) => x.name.toUpperCase() === s || (x.isRef && ['0', 'GND', 'GROUND', 'REF'].includes(s)));
      return ni?.keys[0];
    };
    for (const a of actions) {
      if (a.type === 'set_method' && a.method) {
        m = a.method;
        done.push(`method → ${a.method}`);
      } else if (a.type === 'set_value') {
        const el = findEl(a.element_label);
        if (el && a.value !== null && isFinite(a.value)) {
          c = { elements: c.elements.map((e) => (e.id === el.id ? { ...e, value: a.value! } : e)) };
          done.push(`${el.label} = ${a.value}`);
        }
      } else if (a.type === 'remove_element') {
        const el = findEl(a.element_label);
        if (el) {
          c = { elements: c.elements.filter((e) => e.id !== el.id) };
          done.push(`removed ${el.label}`);
        }
      } else if (a.type === 'set_target' && a.target_kind) {
        const el = findEl(a.element_label);
        const n1 = nodeKeyByName(a.node1), n2 = nodeKeyByName(a.node2);
        let nt: Target | null = null;
        switch (a.target_kind) {
          case 'all':
            nt = { kind: 'all' };
            break;
          case 'current':
          case 'voltage':
          case 'power':
            if (el) nt = { kind: a.target_kind, el: el.id };
            break;
          case 'nodeVoltage':
            if (n1) nt = { kind: 'nodeVoltage', node: n1 };
            break;
          case 'thevenin':
          case 'norton':
          case 'maxpower':
            if (el) nt = { kind: a.target_kind, el: el.id };
            else if (n1 && n2) nt = { kind: a.target_kind, p: n1, q: n2 };
            break;
          case 'req':
            if (n1 && n2) nt = { kind: 'req', p: n1, q: n2 };
        }
        if (nt) {
          t = nt;
          done.push('target updated');
        }
      } else if (a.type === 'set_analysis' && a.analysis) {
        an = { ...an, domain: a.analysis, ...(a.frequency_hz ? { freq: a.frequency_hz, freqUnit: 'Hz' as const } : {}) };
        done.push(`analysis → ${DOMAIN_INFO[a.analysis].short}`);
      } else if (a.type === 'run') doRun = true;
    }
    if (c !== circuit) onChange(c, true);
    setTarget(t);
    setMethod(m);
    setAnalysis(an);
    if (doRun) {
      runWith(c, t, m, an);
      done.push('solved');
    }
    return done.length ? `Done: ${done.join(', ')}.` : '';
  };

  const explainStep = (s: Step, i: number) => sendChat(`Please explain step ${i + 1} ("${s.title.replace(/\$/g, '')}") in simpler words.`);

  const selected = circuit.elements.find((e) => e.id === selectedId);
  const showMeshes = solution && !stale ? solution.meshes : undefined;

  return (
    <div
      className={`app ${layout.left ? '' : 'no-left'} ${layout.right ? '' : 'no-right'}`}
      style={{ ['--left-w' as string]: `${layout.left ? layout.leftW : 0}px`, ['--right-w' as string]: `${layout.right ? layout.rightW : 0}px` }}
    >
      <header>
        <div className="brand">
          <svg viewBox="0 0 32 32" width="28" height="28">
            <defs>
              <linearGradient id="brandgrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#14b8a6" />
                <stop offset="1" stopColor="#0ea5e9" />
              </linearGradient>
            </defs>
            <rect width="32" height="32" rx="8" fill="url(#brandgrad)" />
            <path d="M4 16h5l2-5 4 10 4-10 2 5h7" stroke="white" strokeWidth="2.4" fill="none" strokeLinejoin="round" />
          </svg>
          <span>CircuitSense</span>
          <small>see it · fix it · understand it</small>
        </div>
        <div className="head-right">
          <span className="domain-pill" title={DOMAIN_INFO[analysis.domain].help}>
            {DOMAIN_INFO[analysis.domain].name}
          </span>
          {STANDALONE ? (
            <div className="ai-pill" title="Everything runs inside this file. Image reading and the tutor chat need the full app (npm run dev).">
              Offline version
            </div>
          ) : (
            <div className={`ai-pill ${aiReady ? 'on' : ''}`} title={aiReady ? 'Image reading and chat are available' : 'Add ANTHROPIC_API_KEY to .env.local and restart to enable image reading and chat'}>
              {aiReady ? '● AI ready' : '○ AI off (no API key)'}
            </div>
          )}
          <button
            className="theme-toggle"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          >
            <span className="knob">{theme === 'dark' ? '☾' : '☀'}</span>
          </button>
        </div>
      </header>

      <aside className="left">
        <section>
          <h4>
            <span className="num">1</span> Circuit
          </h4>
          <button className="primary wide" onClick={() => fileRef.current?.click()} disabled={!!busy}>
            📷 {STANDALONE ? 'Add a circuit picture to trace' : 'Upload circuit image'}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleImage(f);
              e.target.value = '';
            }}
          />
          <p className="muted small center">or paste a screenshot (Ctrl+V), or drop it on the canvas</p>
          {STANDALONE ? (
            <ExamplePicker onPick={loadExample} />
          ) : (
            <div className="row2">
              <ExamplePicker onPick={loadExample} />
              <button onClick={() => setDescribeOpen(!describeOpen)} disabled={!aiReady} title={aiReady ? 'Type the circuit in words' : 'Needs an API key'}>
                ✎ Describe
              </button>
            </div>
          )}
          {describeOpen && (
            <div className="describe">
              <textarea
                rows={4}
                value={describeText}
                onChange={(e) => setDescribeText(e.target.value)}
                placeholder="e.g. A 12 V battery in series with 4 Ω, then 6 Ω and 3 Ω in parallel back to the battery."
              />
              <button className="primary" onClick={handleDescribe} disabled={!!busy}>
                Build circuit
              </button>
            </div>
          )}
          {(reading || importNotes.length > 0) && (
            <div className="reading">
              {reading && (
                <>
                  <div className="reading-title">What I read from the picture</div>
                  <p>{reading.description}</p>
                  {reading.question && (
                    <p>
                      <strong>Question:</strong> {reading.question}
                    </p>
                  )}
                  {reading.uncertain.length > 0 && (
                    <ul className="unsure">
                      {reading.uncertain.map((u, i) => (
                        <li key={i}>❓ {u}</li>
                      ))}
                    </ul>
                  )}
                  {reading.unsupported.length > 0 && (
                    <ul className="unsure">
                      {reading.unsupported.map((u, i) => (
                        <li key={i}>🚧 Not supported yet, left out: {u}</li>
                      ))}
                    </ul>
                  )}
                  <p className="check-note">👀 Compare the drawing with your picture and fix anything that's off before you press Run.</p>
                </>
              )}
              {importNotes.map((n, i) => (
                <p key={i} className="small">
                  {n}
                </p>
              ))}
            </div>
          )}
          {multi.length > 0 && (
            <div className="multi-card">
              <span>
                <strong>{multi.length}</strong> part{multi.length > 1 ? 's' : ''} selected
              </span>
              <button className="danger" onClick={() => deleteMany(multi)}>
                🗑 Delete selected
              </button>
              <button className="link" onClick={() => setMulti([])}>
                Clear selection
              </button>
            </div>
          )}
          {selected && <Inspector el={selected} circuit={circuit} onUpdate={updateEl} onRename={renameEl} onDelete={() => (onChange({ elements: circuit.elements.filter((x) => x.id !== selected.id) }, true), setSelected(null))} />}
          {circuit.elements.some((e) => e.type !== 'W' && e.type !== 'GND') && (
            <details className="parts" open={partsOpen} onToggle={(e) => setPartsOpen((e.target as HTMLDetailsElement).open)}>
              <summary>
                🏷 Parts &amp; labels <span className="muted small">rename or fix values</span>
              </summary>
              <PartsList circuit={circuit} selectedId={selectedId} onSelect={(id) => (setTool('select'), setMulti([]), setSelected(id))} onRename={renameEl} onUpdate={updateEl} />
              <p className="muted small">Tip: double-click a part on the canvas to rename it there.</p>
            </details>
          )}
        </section>
        <TargetPicker circuit={circuit} netlist={netlist} target={target} setTarget={setTarget} method={method} setMethod={setMethod} analysis={analysis} setAnalysis={setAnalysis} />
        <IssuesList issues={netlist.issues} />
        <div className="run-bar">
          <button className="run" onClick={run}>
            ▶ Run
          </button>
        </div>
      </aside>

      <main
        className="center"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
          if (f) handleImage(f);
        }}
      >
        <div className={`toolbar ${layout.palette ? '' : 'collapsed'}`}>
          <button
            className="collapse-btn"
            onClick={() => setL({ palette: !layout.palette })}
            title={layout.palette ? 'Shrink the parts toolbar to one slim row to get more room' : 'Show all parts with their names'}
            aria-expanded={layout.palette}
          >
            {layout.palette ? '▴' : '▾'}
            <span>{layout.palette ? 'Less' : 'All'}</span>
          </button>
          <div className="palette-wrap">
          {palScroll.l && (
            <button className="pal-scroll left" onClick={() => paletteRef.current?.scrollBy({ left: -260, behavior: 'smooth' })} title="Scroll the parts left">
              ‹
            </button>
          )}
          <div
            className="palette"
            ref={paletteRef}
            onScroll={updatePalScroll}
            onWheel={(e) => {
              if (paletteRef.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) paletteRef.current.scrollLeft += e.deltaY;
            }}
          >
            {TOOL_GROUPS.map((g) => (
              <div className="tgroup" key={g.name}>
                <div className="tgroup-name">{g.name}</div>
                <div className="tgroup-tools">
                  {g.tools.map((x) => (
                    <button key={x.t} className={`tool ${tool === x.t ? 'on' : ''}`} onClick={() => setTool(x.t)} title={x.title}>
                      <ToolIcon type={x.t} />
                      <span>{x.label}</span>
                      {x.key && <kbd>{x.key}</kbd>}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {palScroll.r && (
            <button className="pal-scroll right" onClick={() => paletteRef.current?.scrollBy({ left: 260, behavior: 'smooth' })} title="Scroll to more parts">
              ›
            </button>
          )}
          </div>
          <div className="toolbar-actions">
          <button onClick={undo} disabled={!past.length} title="Undo (Ctrl+Z)">
            ↶
          </button>
          <button onClick={redo} disabled={!future.length} title="Redo (Ctrl+Y)">
            ↷
          </button>
          <button onClick={() => setFitSignal((x) => x + 1)} title="Fit the circuit to the screen">
            ⤢<span className="txt"> Fit</span>
          </button>
          <label className="toggle" title="Show node names (A, B, 0 …)">
            <input type="checkbox" checked={showNodes} onChange={(e) => setShowNodes(e.target.checked)} /> <span className="txt">Nodes</span>
          </label>
          <button onClick={toggleFocus} className={focusMode ? 'on' : ''} title={focusMode ? 'Show the panels again' : 'Hide the toolbar and both side panels to give the circuit the whole screen'}>
            {focusMode ? '⤡' : '⛶'}
            <span className="txt">{focusMode ? ' Panels' : ' Focus'}</span>
          </button>
          <button className="danger-text" onClick={clearAll} disabled={!circuit.elements.length} title="Delete the whole circuit (you can undo with Ctrl+Z)">
            🗑<span className="txt"> Clear all</span>
          </button>
          </div>
        </div>
        {layout.left && <div className="resizer left" onPointerDown={startResize('left')} title="Drag to resize the left panel" />}
        {layout.right && <div className="resizer right" onPointerDown={startResize('right')} title="Drag to resize the solution panel" />}
        <div className="canvas-wrap">
          <Canvas
            circuit={circuit}
            onChange={onChange}
            tool={tool}
            setTool={setTool}
            selectedId={selectedId}
            setSelected={setSelected}
            netlist={netlist}
            highlight={highlight}
            meshes={showMeshes}
            showNodes={showNodes}
            fitSignal={fitSignal}
            marks={marks}
            multi={multi}
            setMulti={setMulti}
            onDeleteMany={deleteMany}
            onRename={renameEl}
          />
          <button className={`edge-tab left ${layout.left ? '' : 'closed'}`} onClick={() => setL({ left: !layout.left })} title={layout.left ? 'Hide the left panel' : 'Show the left panel'}>
            {layout.left ? '‹' : '›'}
          </button>
          <button className={`edge-tab right ${layout.right ? '' : 'closed'}`} onClick={() => setL({ right: !layout.right })} title={layout.right ? 'Hide the solution panel' : 'Show the solution panel'}>
            {layout.right ? '›' : '‹'}
          </button>
          {toast && (
            <div className="toast">
              {toast.text}
              {toast.undo && (
                <button
                  className="link"
                  onClick={() => {
                    undo();
                    setToast(null);
                  }}
                >
                  Undo
                </button>
              )}
            </div>
          )}
          {TOOLS.find((x) => x.t === tool)?.hint && <div className="hint">{TOOLS.find((x) => x.t === tool)!.hint}</div>}
          {refImage && (
            <div className={`refimg ${refOpen ? '' : 'closed'}`}>
              <div className="refimg-head">
                <span>Your picture</span>
                <button className="link" onClick={() => setRefOpen(!refOpen)}>
                  {refOpen ? 'hide' : 'show'}
                </button>
                <button className="link" onClick={() => setRefImage(null)} title="Remove">
                  ✕
                </button>
              </div>
              {refOpen && <img src={refImage} alt="Uploaded circuit" />}
            </div>
          )}
          {busy && (
            <div className="busy">
              <div className="spinner" />
              {busy}
            </div>
          )}
        </div>
      </main>

      <aside className="right">
        <SolutionPanel solution={solution} error={error} stale={stale} onHighlight={(ids) => setHighlight(new Set(ids))} onExplain={explainStep} aiReady={aiReady} />
        {!STANDALONE && <Chat messages={chatMsgs} busy={chatBusy} aiReady={aiReady} onSend={sendChat} />}
      </aside>
    </div>
  );
}

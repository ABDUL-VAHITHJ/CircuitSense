import { useEffect, useState } from 'react';
import type { AnalysisSettings, Circuit, Domain, Element, Method, Target, TargetKind } from '../model/types';
import { DOMAIN_INFO, METHOD_INFO, TARGET_INFO, TYPE_NAME, isComp } from '../model/types';
import type { Netlist, Issue } from '../model/netlist';
import { fmtEng, parseValue } from '../model/units';
import { EXAMPLES } from '../model/examples';
import { valueText } from './symbols';

const METHOD_HELP: Record<Method, string> = {
  auto: 'Picks the method with the fewest equations and tells you why.',
  nodal: 'KCL at each unknown node (modified nodal analysis for dependent sources, op-amps, phasors…).',
  mesh: 'KVL around each window (mesh) of the circuit. Resistor circuits only.',
  thevenin: 'Replace everything except the load with V_th in series with R_th (or Z_th).',
  norton: 'Replace everything except the load with I_N in parallel with R_N (or Z_N).',
  superposition: 'One independent source at a time, then add the results.',
  'series-parallel': 'Combine resistors (or capacitors), then split back with divider rules (one source only).',
  millman: 'Two main nodes only: one formula gives the voltage between them.',
};

/* ------------------------------------------------------------------ small inputs */

function NumField({ label, value, unit, onCommit, title, allowEmpty }: { label: string; value: number | undefined; unit?: string; onCommit: (v: number | undefined) => void; title?: string; allowEmpty?: boolean }) {
  const [text, setText] = useState('');
  useEffect(() => setText(value === undefined ? '' : fmtEng(value, '').trim()), [value]);
  const parsed = text.trim() === '' ? undefined : parseValue(text);
  const bad = text.trim() !== '' && isNaN(parsed!);
  const commit = () => {
    if (parsed === undefined) {
      if (allowEmpty && value !== undefined) onCommit(undefined);
      return;
    }
    if (!isNaN(parsed) && parsed !== value) onCommit(parsed);
  };
  return (
    <>
      {label && <label>{label}</label>}
      <div className="with-unit">
        <input
          className={bad ? 'bad' : ''}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          title={title ?? 'You can type 4.7k, 10m, 2.2meg, 100u …'}
          placeholder={allowEmpty ? 'same as analysis' : undefined}
        />
        {unit && <span>{unit}</span>}
      </div>
    </>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: { v: T; label: string; title?: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map((o) => (
        <button key={o.v} className={value === o.v ? 'on' : ''} onClick={() => onChange(o.v)} title={o.title}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ inspector */

const VALUE_UNIT: Partial<Record<Element['type'], [string, string]>> = {
  R: ['Resistance', 'Ω'],
  C: ['Capacitance', 'F'],
  L: ['Inductance', 'H'],
  V: ['Voltage', 'V'],
  I: ['Current', 'A'],
  E: ['Gain μ', 'V/V'],
  G: ['Gain gₘ', 'A/V'],
  H: ['Gain r', 'V/A'],
  F: ['Gain β', 'A/A'],
  D: ['Forward drop', 'V'],
};

/** Label box that checks the new name (non-empty, unique) before applying it. */
export function LabelInput({ el, onRename, compact }: { el: Element; onRename: (id: string, label: string) => string | null; compact?: boolean }) {
  const [label, setLabel] = useState(el.label);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setLabel(el.label);
    setErr(null);
  }, [el.id, el.label]);
  const commit = () => {
    if (label.trim() === el.label) return setErr(null);
    const e = onRename(el.id, label);
    setErr(e);
  };
  return (
    <div className={`label-input ${err ? 'bad' : ''} ${compact ? 'compact' : ''}`}>
      <input
        value={label}
        aria-label={`Label of ${el.label}`}
        onChange={(e) => {
          setLabel(e.target.value);
          setErr(null);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setLabel(el.label);
            setErr(null);
          }
        }}
      />
      {err && <div className="field-err">{err}</div>}
    </div>
  );
}

const SHORT_NAME: Partial<Record<Element['type'], string>> = { V: 'V source', I: 'I source', E: 'VCVS', G: 'VCCS', H: 'CCVS', F: 'CCCS', SC: 'Short', OC: 'Open', OA: 'Op-amp', XF: 'Transformer' };

/** Every part in one list, so labels (and values) read wrongly from a picture can be fixed quickly. */
export function PartsList({ circuit, selectedId, onSelect, onRename, onUpdate }: { circuit: Circuit; selectedId: string | null; onSelect: (id: string) => void; onRename: (id: string, label: string) => string | null; onUpdate: (e: Element) => void }) {
  const parts = circuit.elements.filter((e) => isComp(e.type));
  if (!parts.length) return null;
  return (
    <div className="parts-list">
      <div className="parts-head">
        <span>Part</span>
        <span>Label</span>
        <span>Value</span>
      </div>
      {parts.map((e) => {
        const vu = VALUE_UNIT[e.type];
        return (
          <div key={e.id} className={`parts-row ${e.id === selectedId ? 'on' : ''}`}>
            <button className="link part-type" onClick={() => onSelect(e.id)} title="Select it on the canvas">
              {SHORT_NAME[e.type] ?? TYPE_NAME[e.type]}
            </button>
            <LabelInput el={e} onRename={onRename} compact />
            {vu ? <NumField label="" value={e.value} unit={vu[1]} onCommit={(v) => v !== undefined && onUpdate({ ...e, value: v })} /> : <span className="muted small">{e.type === 'XF' ? (e.xmode === 'coupled' ? 'coupled' : `n = ${e.value}`) : e.type === 'SW' ? (e.closed ? 'closed' : 'open') : '—'}</span>}
          </div>
        );
      })}
    </div>
  );
}

export function Inspector({ el, circuit, onUpdate, onDelete, onRename }: { el: Element; circuit: Circuit; onUpdate: (e: Element) => void; onDelete: () => void; onRename: (id: string, label: string) => string | null }) {
  const rotate = () => {
    const ps = [el.a, el.b, el.c, el.d].filter(Boolean) as { x: number; y: number }[];
    const xs = ps.map((p) => p.x), ys = ps.map((p) => p.y);
    const mx = (Math.min(...xs) + Math.max(...xs)) / 2, my = (Math.min(...ys) + Math.max(...ys)) / 2;
    const r = (p?: { x: number; y: number }) => (p ? { x: Math.round(mx - (p.y - my)), y: Math.round(my + (p.x - mx)) } : undefined);
    onUpdate({ ...el, a: r(el.a)!, b: r(el.b)!, ...(el.c ? { c: r(el.c) } : {}), ...(el.d ? { d: r(el.d) } : {}) });
  };
  const set = (patch: Partial<Element>) => onUpdate({ ...el, ...patch });
  const vu = VALUE_UNIT[el.type];
  const dep = el.type === 'E' || el.type === 'G' || el.type === 'H' || el.type === 'F';
  const ctrlChoices = circuit.elements.filter((x) => isComp(x.type) && x.type !== 'OA' && x.type !== 'XF' && x.id !== el.id);
  const ctrl = circuit.elements.find((x) => x.id === el.ctrl);
  const voltageCtrl = el.type === 'E' || el.type === 'G';
  const acts = el.before !== undefined && !!el.before !== !!el.closed;
  return (
    <div className="inspector">
      <div className="insp-title">
        <span>{TYPE_NAME[el.type]}</span>
        {el.label && <span className="chip-lab">{el.label}</span>}
      </div>
      {isComp(el.type) && (
        <div className="insp-grid">
          <label>Label</label>
          <LabelInput el={el} onRename={onRename} />
          {vu && <NumField label={vu[0]} value={el.value} unit={vu[1]} onCommit={(v) => v !== undefined && set({ value: v })} />}
          {(el.type === 'V' || el.type === 'I') && (
            <>
              <NumField label="AC phase" value={el.phase ?? 0} unit="°" onCommit={(v) => set({ phase: v || undefined })} title="Phase angle used in AC analysis (degrees)" />
              <NumField label="Own freq." value={el.freq} unit="Hz" allowEmpty onCommit={(v) => set({ freq: v })} title="Leave empty to use the analysis frequency. 0 = a DC source in AC analysis (superposition)." />
            </>
          )}
          {dep && (
            <>
              <label>Controlled by</label>
              <select value={el.ctrl ?? ''} onChange={(e) => set({ ctrl: e.target.value || undefined })}>
                <option value="">choose…</option>
                {ctrlChoices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {voltageCtrl ? 'voltage across' : 'current through'} {c.label}
                  </option>
                ))}
              </select>
            </>
          )}
          {el.type === 'XF' && (
            <>
              <label>Model</label>
              <Seg
                value={el.xmode ?? 'ideal'}
                options={[
                  { v: 'ideal', label: 'Ideal', title: 'Ideal transformer: V1 = n V2, I1 = −I2/n' },
                  { v: 'coupled', label: 'Coupled', title: 'Mutual inductance: L1, L2, M' },
                ]}
                onChange={(m) => set(m === 'coupled' ? { xmode: m, value: el.xmode === 'coupled' ? el.value : 0.1, L2: el.L2 ?? 0.1, M: el.M ?? 0.05 } : { xmode: m, value: el.xmode === 'ideal' ? el.value : 2 })}
              />
              {(el.xmode ?? 'ideal') === 'ideal' ? (
                <NumField label="Turns ratio" value={el.value} unit=": 1" onCommit={(v) => v !== undefined && set({ value: v })} title="n = N1/N2" />
              ) : (
                <>
                  <NumField label="L1" value={el.value} unit="H" onCommit={(v) => v !== undefined && set({ value: v })} />
                  <NumField label="L2" value={el.L2} unit="H" onCommit={(v) => v !== undefined && set({ L2: v })} />
                  <NumField label="M" value={el.M} unit="H" onCommit={(v) => v !== undefined && set({ M: v })} />
                </>
              )}
            </>
          )}
          {el.type === 'SW' && (
            <>
              <label>Now (t ≥ 0)</label>
              <Seg value={el.closed ? 'c' : 'o'} options={[{ v: 'o', label: 'Open' }, { v: 'c', label: 'Closed' }]} onChange={(v) => set({ closed: v === 'c' })} />
              <label>Before t = 0</label>
              <Seg
                value={el.before === undefined ? 'same' : el.before ? 'c' : 'o'}
                options={[{ v: 'same', label: 'Same' }, { v: 'o', label: 'Open' }, { v: 'c', label: 'Closed' }]}
                onChange={(v) => set({ before: v === 'same' ? undefined : v === 'c' })}
              />
            </>
          )}
        </div>
      )}
      {(el.type === 'V' || el.type === 'I') && (
        <label className="check">
          <input type="checkbox" checked={!!el.step} onChange={(e) => set({ step: e.target.checked || undefined })} /> Turns on at t = 0 (step input, transient analysis)
        </label>
      )}
      {el.type === 'V' && <p className="muted small">+ terminal is marked on the symbol. Use Flip to swap polarity.</p>}
      {el.type === 'I' && <p className="muted small">The arrow shows the current direction. Use Flip to reverse it.</p>}
      {dep && (
        <p className="muted small">
          {ctrl
            ? `${el.label} = ${Number(el.value.toPrecision(4))} × ${voltageCtrl ? `v(${ctrl.label})` : `i(${ctrl.label})`}. ${voltageCtrl ? `The + sign on the canvas shows how v(${ctrl.label}) is measured.` : `The arrow on the canvas shows the direction of i(${ctrl.label}).`} Rotate ${ctrl.label} twice to reverse it.`
            : 'Choose the element whose voltage or current controls this source.'}
        </p>
      )}
      {el.type === 'D' && <p className="muted small">The triangle points from anode to cathode. Forward drop 0 = ideal diode; 0.7 = constant-voltage model.</p>}
      {el.type === 'SW' && acts && <p className="muted small">This switch {el.closed ? 'closes' : 'opens'} at t = 0. Use Transient analysis to see the response.</p>}
      {el.type === 'OA' && <p className="muted small">Ideal op-amp: no input current and V₊ = V₋ (virtual short) with negative feedback. The output is measured to ground.</p>}
      {el.type === 'XF' && (
        <p className="muted small">
          Dots mark the start of each winding; currents into the dots are positive.
          {el.xmode === 'coupled' && el.L2 && el.value ? ` Coupling k = M/√(L1·L2) = ${(Number(el.M ?? 0) / Math.sqrt(el.value * el.L2)).toFixed(3)}.` : ''}
        </p>
      )}
      {el.type === 'SC' && <p className="muted small">A zero-resistance link. Ask for its current to measure a short-circuit current (like an ammeter).</p>}
      {el.type === 'OC' && <p className="muted small">An open gap between two terminals (like a voltmeter). Ask for its voltage, or use its ends as Thevenin / two-port terminals.</p>}
      <div className="insp-actions">
        {el.type !== 'GND' && <button onClick={rotate}>⟳ Rotate</button>}
        {(['V', 'I', 'E', 'G', 'H', 'F', 'D'] as Element['type'][]).includes(el.type) && <button onClick={() => onUpdate({ ...el, a: el.b, b: el.a })}>⇅ Flip</button>}
        {el.type === 'OA' && <button onClick={() => onUpdate({ ...el, a: el.b, b: el.a })}>⇅ Swap + / −</button>}
        {el.type === 'XF' && <button onClick={() => onUpdate({ ...el, c: el.d, d: el.c })}>⇅ Flip secondary</button>}
        <button className="danger" onClick={onDelete}>
          Delete
        </button>
      </div>
      <p className="muted small">Drag the part to move it{el.type === 'OA' || el.type === 'XF' ? '' : ', or drag its round end handles to stretch or reconnect it'}.</p>
    </div>
  );
}

/* ------------------------------------------------------------------ analysis, target, method */

interface TargetProps {
  circuit: Circuit;
  netlist: Netlist;
  target: Target;
  setTarget: (t: Target) => void;
  method: Method;
  setMethod: (m: Method) => void;
  analysis: AnalysisSettings;
  setAnalysis: (a: AnalysisSettings) => void;
}

const DOMAIN_TARGETS: Record<Domain, TargetKind[]> = {
  auto: ['all', 'current', 'voltage', 'power', 'nodeVoltage', 'thevenin', 'norton', 'maxpower', 'req'],
  dc: ['all', 'current', 'voltage', 'power', 'nodeVoltage', 'thevenin', 'norton', 'maxpower', 'req'],
  ac: ['all', 'current', 'voltage', 'power', 'nodeVoltage', 'thevenin', 'norton', 'maxpower', 'req'],
  transient: ['all', 'current', 'voltage'],
  twoport: [],
};

const TRANSIENT_LABEL: Partial<Record<TargetKind, string>> = { all: 'Capacitor voltages / inductor currents', current: 'Current through an element, i(t)', voltage: 'Voltage across an element, v(t)' };

export function TargetPicker({ circuit, netlist, target, setTarget, method, setMethod, analysis, setAnalysis }: TargetProps) {
  const comps = circuit.elements.filter((e) => isComp(e.type));
  const loads = comps.filter((e) => e.type === 'R' || ((analysis.domain === 'ac' || analysis.domain === 'auto') && (e.type === 'C' || e.type === 'L')));
  const nodes = netlist.nodeInfo;
  const nodeKey = (id: string) => nodes.find((n) => n.id === id)?.keys[0] ?? '';
  const nodeOfKey = (k?: string) => (k ? netlist.pointToNode.get(k) ?? '' : '');
  const nonRef = nodes.filter((n) => !n.isRef);
  const refKey = () => (nodes.find((n) => n.isRef) ? nodeKey(nodes.find((n) => n.isRef)!.id) : '');
  const ctrlLabel = (id?: string) => circuit.elements.find((x) => x.id === id)?.label;
  const dom = analysis.domain;
  const kinds = DOMAIN_TARGETS[dom];

  const changeKind = (k: TargetKind) => {
    const firstR = loads[0]?.id ?? comps[0]?.id ?? '';
    switch (k) {
      case 'all':
        return setTarget({ kind: 'all' });
      case 'current':
      case 'voltage':
      case 'power':
        return setTarget({ kind: k, el: 'el' in target && target.el ? target.el : firstR });
      case 'nodeVoltage':
        return setTarget({ kind: 'nodeVoltage', node: nonRef[0] ? nodeKey(nonRef[0].id) : '' });
      case 'thevenin':
      case 'norton':
      case 'maxpower':
        return setTarget({ kind: k, el: loads[0]?.id });
      case 'req':
        return setTarget({ kind: 'req', p: nonRef[0] ? nodeKey(nonRef[0].id) : '', q: refKey() });
    }
  };
  const setDomain = (d: Domain) => {
    const next = { ...analysis, domain: d };
    if (d === 'twoport' && !next.port?.p1) {
      const outer = nonRef.slice().sort((x, y) => x.anchor.x - y.anchor.x);
      next.port = { p1: outer[0] ? nodeKey(outer[0].id) : '', q1: refKey(), p2: outer.length > 1 ? nodeKey(outer[outer.length - 1].id) : '', q2: refKey() };
    }
    setAnalysis(next);
    if (!DOMAIN_TARGETS[d].includes(target.kind) && DOMAIN_TARGETS[d].length) changeKind(d === 'transient' && 'el' in target && target.el ? 'voltage' : 'all');
  };

  const nodeSelect = (value: string | undefined, onChange: (k: string) => void, label: string) => (
    <label className="field">
      <span>{label}</span>
      <select value={nodeOfKey(value)} onChange={(e) => onChange(nodeKey(e.target.value))}>
        <option value="">choose…</option>
        {nodes.map((n) => (
          <option key={n.id} value={n.id}>
            {n.isRef ? '0 (ground)' : `Node ${n.name}`}
          </option>
        ))}
      </select>
    </label>
  );

  const theveninMode = (target.kind === 'thevenin' || target.kind === 'norton' || target.kind === 'maxpower') && (target.el ? 'load' : 'nodes');
  const showMethods = dom === 'dc' || dom === 'ac' || dom === 'auto';
  const methodList: Method[] = dom === 'ac' ? ['auto', 'nodal', 'thevenin', 'norton', 'superposition'] : (Object.keys(METHOD_INFO) as Method[]).filter((m) => m !== 'millman'); // Millman is picked automatically
  const port = analysis.port ?? {};

  return (
    <>
      <section>
        <h4>
          <span className="num">2</span> Analysis
        </h4>
        <div className="domains">
          {(Object.keys(DOMAIN_INFO) as Domain[]).map((d) => (
            <button key={d} className={dom === d ? 'on' : ''} onClick={() => setDomain(d)} title={DOMAIN_INFO[d].help}>
              {DOMAIN_INFO[d].short}
            </button>
          ))}
        </div>
        <p className="muted small">{DOMAIN_INFO[dom].help}</p>
        {(dom === 'ac' || dom === 'twoport' || dom === 'auto') && (
          <div className="freq">
            <label className="field">
              <span>Frequency{dom === 'twoport' ? ' (used only if there is an L or C)' : dom === 'auto' ? ' (if a source is AC)' : ''}</span>
              <div className="with-unit">
                <FreqInput value={analysis.freq} onCommit={(v) => setAnalysis({ ...analysis, freq: v })} />
                <select value={analysis.freqUnit} onChange={(e) => setAnalysis({ ...analysis, freqUnit: e.target.value as 'Hz' | 'rad/s' })}>
                  <option value="Hz">Hz (f)</option>
                  <option value="rad/s">rad/s (ω)</option>
                </select>
              </div>
            </label>
            {(dom === 'ac' || dom === 'auto') && (
              <label className="field">
                <span>Source values are</span>
                <Seg value={analysis.rms ? 'rms' : 'peak'} options={[{ v: 'peak', label: 'Peak' }, { v: 'rms', label: 'RMS' }]} onChange={(v) => setAnalysis({ ...analysis, rms: v === 'rms' })} />
              </label>
            )}
          </div>
        )}
      </section>
      <section>
        <h4>
          <span className="num">3</span> What to find
        </h4>
        {dom === 'twoport' ? (
          <>
            <p className="muted small">Mark the two ports. Tip: an open-circuit element from the palette is a neat way to draw port terminals.</p>
            <div className="row2">
              {nodeSelect(port.p1, (k) => setAnalysis({ ...analysis, port: { ...port, p1: k } }), 'Port 1 +')}
              {nodeSelect(port.q1, (k) => setAnalysis({ ...analysis, port: { ...port, q1: k } }), 'Port 1 −')}
            </div>
            <div className="row2">
              {nodeSelect(port.p2, (k) => setAnalysis({ ...analysis, port: { ...port, p2: k } }), 'Port 2 +')}
              {nodeSelect(port.q2, (k) => setAnalysis({ ...analysis, port: { ...port, q2: k } }), 'Port 2 −')}
            </div>
          </>
        ) : (
          <>
            <select value={kinds.includes(target.kind) ? target.kind : kinds[0]} onChange={(e) => changeKind(e.target.value as TargetKind)}>
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {(dom === 'transient' && TRANSIENT_LABEL[k]) || (dom === 'ac' && k === 'req' ? 'Equivalent impedance between two nodes' : TARGET_INFO[k])}
                </option>
              ))}
            </select>
            {(target.kind === 'current' || target.kind === 'voltage' || target.kind === 'power') && (
              <label className="field">
                <span>Element</span>
                <select value={target.el} onChange={(e) => setTarget({ ...target, el: e.target.value })}>
                  <option value="">choose…</option>
                  {comps.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.label} ({valueText(e, ctrlLabel(e.ctrl)) || TYPE_NAME[e.type].toLowerCase()})
                    </option>
                  ))}
                </select>
              </label>
            )}
            {target.kind === 'nodeVoltage' && nodeSelect(target.node, (k) => setTarget({ kind: 'nodeVoltage', node: k }), 'Node')}
            {target.kind === 'req' && (
              <div className="row2">
                {nodeSelect(target.p, (k) => setTarget({ ...target, p: k }), 'Between')}
                {nodeSelect(target.q, (k) => setTarget({ ...target, q: k }), 'and')}
              </div>
            )}
            {(target.kind === 'thevenin' || target.kind === 'norton' || target.kind === 'maxpower') && (
              <>
                <Seg
                  value={theveninMode || 'load'}
                  options={[
                    { v: 'load', label: target.kind === 'maxpower' ? 'To a load' : 'Across a load' },
                    { v: 'nodes', label: 'Between two nodes' },
                  ]}
                  onChange={(v) => (v === 'load' ? setTarget({ kind: target.kind, el: loads[0]?.id }) : setTarget({ kind: target.kind, p: nonRef[0] ? nodeKey(nonRef[0].id) : '', q: refKey() }))}
                />
                {theveninMode === 'load' ? (
                  <label className="field">
                    <span>Load</span>
                    <select value={target.el} onChange={(e) => setTarget({ kind: target.kind, el: e.target.value })}>
                      {loads.map((e) => (
                        <option key={e.id} value={e.id}>
                          {e.label} ({valueText(e)})
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <div className="row2">
                    {nodeSelect(target.p, (k) => setTarget({ ...target, el: undefined, p: k }), 'a =')}
                    {nodeSelect(target.q, (k) => setTarget({ ...target, el: undefined, q: k }), 'b =')}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </section>
      {showMethods && (
        <section>
          <h4>
            <span className="num">4</span> Method
          </h4>
          <div className="methods">
            {methodList.map((m) => (
              <label key={m} className={`method ${method === m ? 'on' : ''}`} title={METHOD_HELP[m]}>
                <input type="radio" name="method" checked={method === m} onChange={() => setMethod(m)} />
                <span>
                  <strong>{METHOD_INFO[m].name}</strong>
                  <small>{METHOD_HELP[m]}</small>
                </span>
              </label>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function FreqInput({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [t, setT] = useState(String(value));
  useEffect(() => setT(fmtEng(value, '').trim()), [value]);
  const v = parseValue(t);
  return (
    <input
      className={isNaN(v) || v <= 0 ? 'bad' : ''}
      value={t}
      onChange={(e) => setT(e.target.value)}
      onBlur={() => !isNaN(v) && v > 0 && v !== value && onCommit(v)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

export function IssuesList({ issues }: { issues: Issue[] }) {
  if (!issues.length) return null;
  return (
    <div className="issues">
      {issues.map((i, k) => (
        <div key={k} className={`issue ${i.level}`}>
          {i.level === 'error' ? '⛔' : '⚠️'} {i.text}
        </div>
      ))}
    </div>
  );
}

export function ExamplePicker({ onPick }: { onPick: (i: number) => void }) {
  const groups = [...new Set(EXAMPLES.map((e) => e.group ?? 'DC resistor circuits'))];
  return (
    <select
      value=""
      onChange={(e) => {
        if (e.target.value !== '') onPick(Number(e.target.value));
      }}
    >
      <option value="">Load an example…</option>
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {EXAMPLES.map((ex, i) =>
            (ex.group ?? 'DC resistor circuits') === g ? (
              <option key={i} value={i} title={ex.description}>
                {ex.name}
              </option>
            ) : null,
          )}
        </optgroup>
      ))}
    </select>
  );
}

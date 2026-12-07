import { buildNetlist, type Netlist, type Network } from '../model/netlist';
import { DEFAULT_ANALYSIS, DOMAIN_INFO, METHOD_INFO, type AnalysisSettings, type Domain, type Circuit, type Method, type Target } from '../model/types';
import { cx } from './complex';
import { isClassic } from './general';
import { analyzeGeneral, maxPowerSteps } from './generalAnalyze';
import { analyzeTransient } from './transient';
import { analyzeTwoPort } from './twoport';
import { fmtNum, texEng } from '../model/units';
import { elementFromNodeVoltages, flowText, type Want } from './elementSteps';
import { buildMeshModel, elementFromMesh, meshSteps, meshUnknownCount, type MeshModel } from './mesh';
import { solveMna, UnsolvableError, type MnaResult } from './mna';
import { nodalSteps, nodalUnknownCount } from './nodal';
import { expandTree, leafFlows, reduceSP } from './seriesParallel';
import { superpositionSteps } from './superposition';
import { millmanInfo, millmanSteps } from './millman';
import { theveninSteps } from './thevenin';
import type { Answer, Solution, Step, TableRow } from './types';

export interface AnalyzeResult {
  solution?: Solution;
  error?: string;
  netlist: Netlist;
}

const wantFor = (t: Target): Want[] =>
  t.kind === 'current' ? ['current'] : t.kind === 'voltage' ? ['voltage'] : t.kind === 'power' ? ['power', 'current'] : ['current', 'voltage'];

/** Can the circuit be solved by series-parallel reduction from its single source? */
function spInfo(net: Network) {
  const sources = net.branches.filter((b) => b.type !== 'R');
  if (sources.length !== 1) return null;
  const s = sources[0];
  const sp = reduceSP(net.branches.filter((b) => b.type === 'R'), s.n1, s.n2, net.names);
  if (sp.req === null || !sp.tree || !isFinite(sp.req) || sp.req <= 0) return null;
  return { s, sp };
}

/** "Auto" analysis: recognise what kind of problem the drawing is and pick DC, AC or transient. */
export function pickDomain(net: Network, target: Target, settings: AnalysisSettings): { domain: Domain; settings: AnalysisSettings; reason: string } {
  const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  const storage = net.branches.filter((b) => b.type === 'C' || b.type === 'L' || (b.type === 'XF' && (b.el?.xmode ?? 'ideal') !== 'ideal'));
  const moving = net.branches.filter((b) => b.type === 'SW' && b.el?.before !== undefined && !!b.el.before !== !!b.el.closed);
  const stepped = net.branches.filter((b) => (b.type === 'V' || b.type === 'I') && b.el?.step);
  const transientOk = target.kind === 'all' || target.kind === 'current' || target.kind === 'voltage';
  const events = [...moving.map((b) => `switch ${b.label} ${b.el?.closed ? 'closes' : 'opens'}`), ...stepped.map((b) => `source ${b.label} turns on`)];
  const notes: string[] = [];
  if (events.length && storage.length) {
    const why = `At t = 0 ${list(events)}, and ${list(storage.map((b) => b.label))} store${storage.length === 1 ? 's' : ''} energy, so the answer changes with time: this is a **transient** (${storage.length === 1 ? (storage[0].type === 'C' ? 'RC' : 'RL') : 'RC / RL / RLC'}) problem.`;
    if (transientOk) return { domain: 'transient', settings: { ...settings, domain: 'transient' }, reason: why };
    notes.push(`${why} A transient answer is given for currents and voltages only, so here the circuit is solved **after the switching, in steady state**.`);
  } else if (events.length) notes.push(`${list(events)} at t = 0, but there is no capacitor or inductor, so nothing changes gradually: the circuit is solved **after the switching**.`);
  const srcs = net.branches.filter((b) => b.type === 'V' || b.type === 'I');
  const acSrc = srcs.filter((b) => (b.el?.freq ?? 0) > 0 || (b.el?.freq === undefined && (b.el?.phase ?? 0) !== 0));
  const xf = net.branches.filter((b) => b.type === 'XF');
  if (acSrc.length || xf.length) {
    const fs = [...new Set(acSrc.map((b) => b.el?.freq).filter((f): f is number => f !== undefined && f > 0))];
    const next: AnalysisSettings = { ...settings, domain: 'ac' };
    let fWhy = `at the analysis frequency ${fmtNum(settings.freq)} ${settings.freqUnit}`;
    if (fs.length === 1 && !acSrc.some((b) => b.el?.freq === undefined)) {
      next.freq = fs[0];
      next.freqUnit = 'Hz';
      fWhy = `at ${fmtNum(fs[0])} Hz`;
    }
    const what = acSrc.length
      ? `${list(acSrc.map((b) => b.label))} ${acSrc.length === 1 ? 'is a sinusoidal source' : 'are sinusoidal sources'} (${acSrc.some((b) => (b.el?.freq ?? 0) > 0) ? 'own frequency' : 'phase angle'} given)`
      : `${list(xf.map((b) => b.label))} ${xf.length === 1 ? 'is a transformer, which only works' : 'are transformers, which only work'} with AC`;
    return { domain: 'ac', settings: next, reason: `${notes.join(' ')} ${what}, so this is an **AC steady-state (phasor)** problem, solved ${fWhy}.`.trim() };
  }
  const L = net.branches.some((b) => b.type === 'L'), C = net.branches.some((b) => b.type === 'C');
  const store = C && L ? 'capacitors act as open circuits and inductors as short circuits' : C ? 'capacitors act as open circuits (they only hold charge)' : L ? 'inductors act as short circuits' : '';
  const hint = C || L ? ' If a source is really AC, give it a frequency (“Own freq.”) or choose AC.' : '';
  return { domain: 'dc', settings: { ...settings, domain: 'dc' }, reason: `${notes.join(' ')} All sources are constant, so this is a **DC** problem${store ? `: ${store}` : ''}.${hint}`.trim() };
}

export function analyze(circuit: Circuit, target: Target, method: Method, settings: AnalysisSettings = DEFAULT_ANALYSIS): AnalyzeResult {
  const netlist = buildNetlist(circuit);
  const errors = netlist.issues.filter((i) => i.level === 'error');
  if (errors.length) return { netlist, error: errors.map((e) => e.text).join('\n') };
  const net = netlist.network;
  if (settings.domain === 'auto') {
    const pick = pickDomain(net, target, settings);
    const res = analyze(circuit, target, method, pick.settings);
    const tag = `Auto → ${DOMAIN_INFO[pick.domain].short}`;
    if (res.solution) {
      res.solution.why = `**${tag}:** ${pick.reason}\n\n${res.solution.why}`;
      res.solution.domainLabel = `Auto → ${res.solution.domainLabel ?? DOMAIN_INFO[pick.domain].short}`;
    } else if (res.error) res.error = `${tag}: ${pick.reason.replace(/\*\*/g, '')}\n\n${res.error}`;
    return res;
  }
  const nodeOfKey = (k?: string) => (k ? netlist.pointToNode.get(k) : undefined);
  if (settings.domain === 'twoport') return { netlist, ...analyzeTwoPort(netlist, settings, nodeOfKey) };
  if (settings.domain === 'transient') return { netlist, ...analyzeTransient(netlist, target, settings) };
  if (settings.domain === 'ac' || !isClassic(net)) {
    if (target.kind === 'req' && (!nodeOfKey(target.p) || !nodeOfKey(target.q))) return { netlist, error: 'Choose the two nodes for the equivalent resistance / impedance.' };
    return { netlist, ...analyzeGeneral({ netlist, target, method, settings, nodeOf: nodeOfKey }) };
  }
  let mna: MnaResult;
  try {
    mna = solveMna(net);
  } catch (e) {
    if (e instanceof UnsolvableError) return { netlist, error: e.message };
    throw e;
  }
  const warnings = netlist.issues.filter((i) => i.level === 'warning').map((i) => i.text);
  const nodeOf = (k?: string) => (k ? netlist.pointToNode.get(k) : undefined);
  const branch = (id?: string) => net.branches.find((b) => b.id === id);
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);

  // ---- validate target
  if ('el' in target && target.el && !branch(target.el)) return { netlist, error: 'The selected element no longer exists. Pick it again in "What to find".' };
  if ((target.kind === 'current' || target.kind === 'voltage' || target.kind === 'power') && !target.el)
    return { netlist, error: 'Choose which element in "What to find".' };
  if (target.kind === 'nodeVoltage' && !nodeOf(target.node)) return { netlist, error: 'Choose a node in "What to find".' };
  if (target.kind === 'req' && (!nodeOf(target.p) || !nodeOf(target.q))) return { netlist, error: 'Choose the two nodes for the equivalent resistance.' };
  if ((target.kind === 'thevenin' || target.kind === 'norton' || target.kind === 'maxpower') && !target.el && (!nodeOf(target.p) || !nodeOf(target.q)))
    return { netlist, error: 'Choose a load resistor, or two terminal nodes, for the Thevenin/Norton equivalent.' };

  // ---- mesh model (needs the drawing)
  const meshModel = buildMeshModel(circuit);
  const meshOk = !('error' in meshModel);
  const nodalN = nodalUnknownCount(net);
  const meshN = meshOk ? meshUnknownCount(meshModel as MeshModel) : Infinity;

  // ---- choose method
  let m: Method = method;
  let why = '';
  const notes: string[] = [];
  const elTarget = target.kind === 'current' || target.kind === 'voltage' || target.kind === 'power' ? branch(target.el) : undefined;
  const single = spInfo(net);

  if (target.kind === 'maxpower') {
    m = 'thevenin';
    why = 'Maximum power transfer is found from the Thevenin equivalent seen by the load.';
  } else if (target.kind === 'thevenin' || target.kind === 'norton') {
    if (m !== target.kind) {
      if (m !== 'auto') notes.push(`A ${target.kind === 'thevenin' ? 'Thevenin' : 'Norton'} equivalent is found with ${target.kind === 'thevenin' ? "Thevenin's" : "Norton's"} theorem itself (nodal analysis is used inside it for V_th).`);
      m = target.kind;
    }
    why = `You asked for the ${target.kind === 'thevenin' ? 'Thevenin' : 'Norton'} equivalent, so we follow the standard 3-step recipe.`;
  } else if (target.kind === 'req') {
    m = 'series-parallel';
    why = 'Equivalent resistance is found by combining resistors in series and parallel step by step.';
  } else {
    if ((m === 'thevenin' || m === 'norton') && !(elTarget && elTarget.type === 'R')) {
      notes.push(`${METHOD_INFO[m].short} needs a load resistor: choose "Current/Voltage/Power" of a resistor. Switched to Auto.`);
      m = 'auto';
    }
    if (m === 'mesh' && !meshOk) {
      notes.push(`Mesh analysis is not possible here: ${(meshModel as { error: string }).error} Using nodal analysis instead.`);
      m = 'nodal';
    }
    if (m === 'series-parallel' && !single) {
      notes.push(
        net.branches.filter((b) => b.type !== 'R').length > 1
          ? 'Series-parallel reduction alone only works with one source. Superposition is the series-parallel-friendly way to handle several sources; switched to Auto.'
          : 'This network cannot be reduced by series/parallel steps alone (it has a bridge). Switched to Auto.',
      );
      m = 'auto';
    }
    if (m === 'series-parallel' && target.kind === 'nodeVoltage') {
      notes.push('Series-parallel reduction gives element currents and voltages; for a node voltage nodal analysis is the direct way.');
      m = 'nodal';
    }
    if (m === 'superposition') {
      if (target.kind === 'all') {
        notes.push('Superposition finds one quantity at a time. Pick a specific current, voltage or node. Switched to Auto for "everything".');
        m = 'auto';
      } else if (elTarget && elTarget.type !== 'R') {
        notes.push('Superposition is shown for resistor currents/voltages and node voltages. Switched to Auto.');
        m = 'auto';
      } else if (net.branches.filter((b) => b.type !== 'R').length < 2) {
        notes.push('There is only one source, so superposition is just the ordinary solution. Switched to Auto.');
        m = 'auto';
      }
    }
    const mill = millmanInfo(net);
    if (m === 'auto' && mill && !single && (target.kind !== 'nodeVoltage' || [mill.A, mill.B].includes(nodeOf(target.node)!))) {
      m = 'millman';
      why = `There are only **two main nodes** (${nm(mill.A)} and ${nm(mill.B)}) with ${mill.branches.length} branches between them, so **Millman's theorem** gives the voltage between them in a single formula; every branch current then follows from Ohm's law.`;
    } else if (m === 'auto') {
      if (single && target.kind !== 'nodeVoltage') {
        m = 'series-parallel';
        why = 'There is only one source and the resistors combine neatly in series/parallel, so the easiest path is: find the equivalent resistance, the total current, and then split it back with divider rules. No simultaneous equations needed!';
      } else if (meshOk && meshN < nodalN) {
        m = 'mesh';
        why = `Mesh analysis has **${meshN}** unknown mesh current${meshN === 1 ? '' : 's'} while nodal analysis would have **${nodalN}** unknown node voltage${nodalN === 1 ? '' : 's'}. Fewer unknowns = less work, so we use mesh analysis.`;
      } else {
        m = 'nodal';
        why = meshOk
          ? `Nodal analysis has **${nodalN}** unknown node voltage${nodalN === 1 ? '' : 's'} (mesh would have ${meshN} unknown mesh current${meshN === 1 ? '' : 's'}). ${nodalN === meshN ? 'Both are equal, and nodal is usually the safer general choice.' : 'Fewer unknowns = less work.'}`
          : `Nodal analysis works for any circuit and has ${nodalN} unknown node voltage${nodalN === 1 ? '' : 's'} here.`;
      }
    } else if (!why) {
      why =
        `You chose ${METHOD_INFO[m].name}.` +
        (m === 'nodal'
          ? ` It has ${nodalN} unknown node voltage${nodalN === 1 ? '' : 's'} here${meshOk ? ` (mesh would have ${meshN} unknown mesh current${meshN === 1 ? '' : 's'})` : ''}.`
          : m === 'mesh'
            ? ` It has ${meshN} unknown mesh current${meshN === 1 ? '' : 's'} here (nodal would have ${nodalN} unknown node voltage${nodalN === 1 ? '' : 's'}).`
            : '');
    }
  }

  // ---- generate steps
  let steps: Step[] = [];
  let answers: Answer[] = [];
  const want = wantFor(target);
  const ids = target.kind === 'all' ? net.branches.map((b) => b.id) : elTarget ? [elTarget.id] : [];

  const compactAll = (s: Step[]): Step[] =>
    target.kind === 'all' && s.length > 1
      ? [{ title: 'Current, voltage and power of every element', text: 'Use Ohm\'s law (and KCL for sources) on each branch.', math: s.flatMap((x) => x.math ?? []), highlight: s.flatMap((x) => x.highlight ?? []) }]
      : s;

  if (m === 'nodal') {
    const out = nodalSteps(net, { refNote: netlist.refFromGround ? undefined : 'No ground symbol was drawn, so we picked the node with the most connections as the reference (you can add a ground symbol to choose another).' });
    steps = out.steps;
    if (ids.length) {
      const e = elementFromNodeVoltages(net, out.v, mna, ids, want);
      steps.push(...compactAll(e.steps));
      answers = e.answers;
    }
    if (target.kind === 'nodeVoltage') {
      const n = nodeOf(target.node)!;
      answers = [{ label: `V_{${nm(n)}}`, value: out.v[n] ?? 0, unit: 'V', note: 'measured from the reference node 0' }];
    }
    if (target.kind === 'all') answers = [];
  } else if (m === 'mesh') {
    const model = meshModel as MeshModel;
    const out = meshSteps(model);
    steps = out.steps;
    if (ids.length) {
      const e = elementFromMesh(netlist, model, out, mna.vab, ids, want);
      steps.push(...compactAll(e.steps));
      answers = e.answers;
    }
    if (target.kind === 'nodeVoltage') {
      const n = nodeOf(target.node)!;
      steps.push({
        title: `Voltage at node ${nm(n)}`,
        text: 'Start at the reference node (0 V) and walk to the node through known elements, adding each voltage rise (resistor drop = I × R from the branch currents).',
        math: [`V_{${nm(n)}} = ${texEng(mna.v[n], 'V')}`],
      });
      answers = [{ label: `V_{${nm(n)}}`, value: mna.v[n], unit: 'V' }];
    }
    if (target.kind === 'all') answers = [];
  } else if (m === 'series-parallel') {
    if (target.kind === 'req') {
      const P = nodeOf(target.p)!, Q = nodeOf(target.q)!;
      const sp = reduceSP(net.branches.filter((b) => b.type === 'R'), P, Q, net.names, { deltaY: true });
      steps.push({
        title: 'Look only at the resistors',
        text: `To find the resistance between node ${nm(P)} and node ${nm(Q)}, we ignore the sources and combine resistors step by step.` +
          (net.branches.some((b) => b.type !== 'R') ? ' (If you want the resistance *seen by a load* with sources turned off, use the Thevenin option: it shorts voltage sources and opens current sources first.)' : ''),
      });
      steps.push(...sp.steps);
      let req = sp.req;
      if (req === null) {
        // bridge: test source
        const test: Network = { ...net, branches: [...net.branches.filter((b) => b.type === 'R'), { id: '__t', label: 'Itest', type: 'I', value: 1, n1: P, n2: Q }] };
        const nod = nodalSteps(test);
        const s = solveMna(test);
        req = s.v[P] - s.v[Q];
        steps.push({ title: 'Bridge network: use a 1 A test source', text: 'The remaining resistors are not simply in series or parallel. Inject 1 A between the two nodes and find the voltage; $R_{eq} = V/1\\,\\text{A}$.', sub: nod.steps, math: [`R_{eq} = ${texEng(req, 'Ω')}`] });
      }
      answers = [{ label: `R_{${nm(P)}${nm(Q)}}`, value: req, unit: 'Ω' }];
    } else {
      const { s, sp } = single!;
      steps.push({
        title: 'Plan',
        text: `There is one source (${s.label}). We (1) combine all resistors into one equivalent $R_{eq}$ seen by the source, (2) find the source ${s.type === 'V' ? 'current' : 'voltage'}, (3) work backwards with the voltage-divider and current-divider rules.`,
        highlight: [s.id],
      });
      steps.push(...sp.steps);
      const total = s.type === 'V' ? { v: s.value, i: s.value / sp.req! } : { i: s.value, v: s.value * sp.req! };
      steps.push({
        title: s.type === 'V' ? 'Total current from the source' : 'Voltage across the current source',
        text: s.type === 'V' ? 'The source now sees just one resistor, so Ohm\'s law gives the total current.' : 'The source pushes its current through one equivalent resistor: V = I × R.',
        math: [s.type === 'V' ? `I_{total} = \\frac{${fmtNum(s.value)}}{R_{eq}} = \\frac{${fmtNum(s.value)}}{${fmtNum(sp.req!)}} = ${texEng(total.i, 'A')}` : `V = ${fmtNum(s.value)} \\times ${fmtNum(sp.req!)} = ${texEng(total.v, 'V')}`],
        highlight: [s.id],
      });
      const needed = target.kind === 'all' ? ('all' as const) : new Set(ids);
      const ex = expandTree(sp.tree!, total, needed);
      steps.push(...ex.steps);
      const flows = leafFlows(ex.flows);
      const zeroIds = new Set(sp.zeroCurrent.map((z) => z.id));
      const list = target.kind === 'all' ? net.branches.filter((b) => b.type === 'R').map((b) => b.id) : ids;
      for (const id of list) {
        const b = branch(id)!;
        if (b.type !== 'R') {
          const e = elementFromNodeVoltages(net, mna.v, mna, [id], want);
          steps.push(...e.steps);
          answers.push(...e.answers);
          continue;
        }
        const f = flows.get(id) ?? (zeroIds.has(id) ? { i: 0, v: 0 } : undefined);
        const iab = mna.i[id];
        const i = Math.abs(f?.i ?? iab), v = Math.abs(f?.v ?? mna.vab[id]);
        if (want.includes('current')) answers.push({ label: `I_{${b.label}}`, value: i, unit: 'A', note: flowText(net, b, iab) });
        if (want.includes('voltage')) answers.push({ label: `V_{${b.label}}`, value: v, unit: 'V' });
        if (want.includes('power')) {
          steps.push({ title: `Power in ${b.label}`, math: [`P = I^2 R = (${fmtNum(i)})^2 \\times ${fmtNum(b.value)} = ${texEng(i * i * b.value, 'W')}`], highlight: [id] });
          answers.push({ label: `P_{${b.label}}`, value: i * i * b.value, unit: 'W', note: 'absorbed' });
        }
      }
      if (sp.zeroCurrent.length) notes.push(`No current flows in: ${sp.zeroCurrent.map((z) => `${branch(z.id)?.label} (${z.why})`).join(', ')}.`);
      if (target.kind === 'all') answers = [];
    }
  } else if (m === 'thevenin' || m === 'norton') {
    let P: string, Q: string, load: string | undefined;
    const tTh = target.kind === 'thevenin' || target.kind === 'norton' || target.kind === 'maxpower';
    if (tTh && !target.el) {
      P = nodeOf(target.p)!;
      Q = nodeOf(target.q)!;
    } else {
      const b = branch(tTh ? target.el : elTarget!.id)!;
      if (b.type !== 'R') return { netlist, error: 'The load for Thevenin/Norton must be a resistor.' };
      P = b.n1;
      Q = b.n2;
      load = b.id;
    }
    const out = theveninSteps(net, P, Q, load, m === 'norton');
    if (out.error && elTarget) {
      // Thevenin does not fit this load: explain and fall back to the automatic choice
      const alt = analyze(circuit, target, 'auto', settings);
      if (alt.solution) alt.solution.warnings.unshift(`${METHOD_INFO[m].short} is not suitable here: ${out.error} Switched to Auto.`);
      return alt;
    }
    if (out.error) return { netlist, error: out.error };
    steps = out.steps;
    answers = out.answers;
    if (target.kind === 'maxpower') {
      const keep = answers.filter((a) => a.label === 'V_{th}' || a.label === 'R_{th}');
      steps = steps.filter((s) => !s.title.startsWith('Step 3'));
      steps.push(...maxPowerSteps(cx(out.vth), cx(out.rth), load ? branch(load) : undefined, { mode: 'dc' }, keep));
      answers = keep;
    }
    if (elTarget && target.kind === 'voltage') answers = answers.map((a) => a).concat([{ label: `V_{${elTarget.label}}`, value: Math.abs(mna.vab[elTarget.id]), unit: 'V' }]);
    if (elTarget && target.kind === 'power') answers.push({ label: `P_{${elTarget.label}}`, value: mna.p[elTarget.id], unit: 'W', note: 'absorbed' });
  } else if (m === 'millman') {
    const out = millmanSteps(net, millmanInfo(net)!);
    steps = out.steps;
    if (ids.length) {
      const e = elementFromNodeVoltages(net, mna.v, mna, ids, want);
      steps.push(...compactAll(e.steps));
      answers = e.answers;
    }
    if (target.kind === 'nodeVoltage') {
      const n = nodeOf(target.node)!;
      answers = [{ label: `V_{${nm(n)}}`, value: mna.v[n], unit: 'V', note: 'measured from the reference node 0' }];
    }
    if (target.kind === 'all') answers = [];
  } else if (m === 'superposition') {
    const t =
      target.kind === 'nodeVoltage'
        ? { kind: 'nodeVoltage' as const, node: nodeOf(target.node)! }
        : { kind: target.kind as 'current' | 'voltage' | 'power', el: (target as { el: string }).el };
    const out = superpositionSteps(net, t);
    if (out.error) return { netlist, error: out.error };
    steps = out.steps;
    answers = out.answers;
  }

  // ---- check step (power balance)
  const absorbed = net.branches.filter((b) => mna.p[b.id] > 1e-12).reduce((s, b) => s + mna.p[b.id], 0);
  const delivered = -net.branches.filter((b) => mna.p[b.id] < -1e-12).reduce((s, b) => s + mna.p[b.id], 0);
  if (target.kind !== 'req' && (absorbed > 1e-12 || delivered > 1e-12)) {
    steps.push({
      title: 'Check: power balance',
      kind: 'check',
      text: 'A quick way to catch mistakes: the power delivered by the sources must equal the power absorbed by everything else.',
      math: [`P_{delivered} = ${texEng(delivered, 'W')} \\qquad P_{absorbed} = ${texEng(absorbed, 'W')} \\qquad ${Math.abs(delivered - absorbed) < 1e-6 * Math.max(1, delivered) ? '\\checkmark' : '\\times'}`],
    });
  }

  // ---- results table from the exact solver
  const table: TableRow[] = net.branches.map((b) => ({
    id: b.id,
    label: b.label,
    type: b.type,
    value: b.value,
    from: nm(b.n1),
    to: nm(b.n2),
    voltage: mna.vab[b.id],
    current: mna.i[b.id],
    power: mna.p[b.id],
  }));
  const nodeVoltages = netlist.nodeInfo.filter((n) => !n.isRef).map((n) => ({ name: n.name, value: mna.v[n.id] }));

  return {
    netlist,
    solution: {
      method: m,
      methodName: target.kind === 'maxpower' ? 'Maximum power transfer (via Thevenin)' : METHOD_INFO[m].name,
      why,
      domainLabel: 'DC',
      steps,
      answers,
      table,
      nodeVoltages,
      warnings: [...notes, ...warnings],
      meshes: m === 'mesh' && meshOk ? (meshModel as MeshModel).overlays : undefined,
    },
  };
}

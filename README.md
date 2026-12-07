# CircuitSense

**See it · fix it · understand it.**

CircuitSense is a circuit analysis tool for engineering students. Upload a picture of a circuit (or draw one), check and correct the schematic it builds, pick what to find and which method to use, and get a beginner-friendly, step-by-step textbook solution.

### The problem it solves

When students get stuck on a circuit, they usually paste a screenshot into an AI chatbot. The AI often misreads the picture: it misses a wire, swaps a value or invents a part. Then it solves the wrong circuit and gives a confident wrong answer, with no easy way to see where it went wrong.

CircuitSense fixes that by putting the student in control:

- **You see what the AI read.** The picture becomes an editable schematic, shown next to your original image so you can compare.
- **You fix it in seconds.** Drag, add, delete, rename or re-value any part before solving. A misread is a quick correction, not a wrong answer.
- **The math isn't left to AI.** A built-in exact solver does every calculation, so the numbers are always worked out from the circuit you confirmed.
- **You learn the method.** The solution is written the way a textbook would (nodal, mesh, Thevenin and more), step by step, so you understand how to get the answer and not just what it is.

> 🚧 **Work in progress.** CircuitSense is still under active development (current version: v1.6). The solver and editor work and are covered by tests, but expect rough edges, missing features and changes between versions. See [Project status](#project-status) for what works today and what isn't done yet. Bug reports and suggestions are welcome.

## How it works

1. **Read.** Claude Opus 5.5 looks at your photo or screenshot and turns it into an editable schematic. Any question printed with the circuit ("find the current in the 6 Ω resistor using mesh analysis") is picked up too.
2. **Fix.** AI can misread a picture, so you can drag, add, delete and re-value any part. Your picture stays visible next to the drawing so you can compare.
3. **Choose.** Pick *what to find* and the *method* on the left, or just type it in the tutor chat.
4. **Run.** A built-in exact solver (not the AI) does every calculation exactly. Then it writes the working the way a textbook would: KCL/KVL equations, clearing fractions, Cramer's rule, divider rules, and a power-balance check at the end. Hover over a step and the parts it uses light up on the circuit.

The tutor chat can explain any step in simpler words, change values ("R2 should be 5 Ω"), or set the method and target for you.

### What it can solve

Pick the **analysis** on the left (step 2), then *what to find* and the *method*.

| Analysis | What it does |
|---|---|
| **Auto** (default) | Recognises the problem and picks for you, then says why at the top of the solution: a switch that moves or a source that turns on at t = 0 with a capacitor or inductor → **Transient**; a source with its own frequency or a phase angle, or a transformer → **AC** at that frequency; otherwise → **DC** |
| **DC** | Steady DC. Capacitors act as open circuits, inductors as short circuits. Works with every part, including dependent sources, op-amps, ideal diodes and switches |
| **AC (phasors)** | Sinusoidal steady state at a frequency you choose (Hz or rad/s). Impedances Z_R = R, Z_L = jωL, Z_C = 1/(jωC). Answers as magnitude∠angle, rectangular form, and i(t) / v(t). Powers P, Q, S and power factor, using peak or RMS phasors |
| **Transient** | Switching at t = 0 or a step source, for RC, RL and RLC circuits (first and second order): initial values at 0⁻ and 0⁺, final value, τ (or α, ω₀, ω_d with the damping case), the full expression for v(t) or i(t), and a plot |
| **Two-port** | Z, Y, h, g and ABCD (transmission) parameters between two ports you choose, plus reciprocity and symmetry checks |

| Method | What you get |
|---|---|
| Auto | Picks the method with the fewest unknowns and explains why |
| Nodal analysis | Reference node, known nodes, KCL per node, **supernodes**. With dependent sources, op-amps, transformers or phasors it uses modified nodal analysis and shows every equation |
| Mesh analysis | Meshes found from your drawing, clockwise currents, **supermeshes** (resistor circuits) |
| Thevenin / Norton | V_th and R_th (DC) or V_th and Z_th (AC). Uses a **test source** when there are dependent sources, with a short-circuit check |
| Maximum power transfer | DC: R_L = R_th and P_max = V_th²/4R_th. AC: conjugate match Z_L = Z_th*, plus the best purely resistive load R_L = abs(Z_th). Includes a P vs R_L plot |
| Superposition | One independent source at a time, then add. Dependent sources always stay on. Sources at **different frequencies** (for example DC + AC) are added in the time domain, and their average powers add |
| Series-parallel | R_eq, total current, voltage/current dividers back down. Bridges that are not series-parallel are opened up with a **delta-wye (Δ-Y) conversion**. For capacitors only with one battery: C_eq, Q = C_eq·V, then series parts share the charge and parallel parts share the voltage |

### Textbook methods used automatically

There are no extra buttons for these. CircuitSense recognises when they apply and puts them into the solution on its own:

- **Capacitors in DC.** Capacitors in series share the same charge, so a battery with 30 µF and 20 µF in series gives 12 V and 18 V. Capacitor-only networks are solved the textbook way (C_eq, total charge, share it back out), and each capacitor also gets its charge Q = CV and stored energy W = ½CV². Inductors in DC get W = ½LI², and inductors in parallel share the current by flux conservation.
- **Equivalent capacitance / inductance** between two nodes for networks of only capacitors or only inductors (remember: capacitors in parallel add).
- **Millman's theorem** when there are only two main nodes and every branch is a source with a resistor (or a resistor, or a current source).
- **Delta-wye (Δ-Y)** for equivalent resistance, capacitance or inductance of bridges.
- **Transients with several capacitors or inductors.** Series/parallel C or L are combined first, then τ = R·C_eq or L_eq/R, and each part's own voltage or current is found back from its share.
- **Resonance** in AC: series RLC (ω₀ = 1/√LC, Q = ω₀L/R, BW = R/L, |V_L| = |V_C| = Q|V|), parallel RLC (Q = R√(C/L), BW = 1/RC), or, for any other circuit, the frequency where the source sees a purely resistive load. It also says whether you are working below or above resonance.
- **Frequency response.** For a current, voltage, power or node voltage in AC with one source, a log-frequency plot of that quantity. It names the filter type (low-pass, high-pass, band-pass, notch) and gives the −3 dB cut-off, or ω₁, ω₂, bandwidth and Q.
- **Power factor and its correction.** With one AC voltage source and *all* (or the source's power) selected: S = P + jQ, pf lagging or leading, and the capacitor (or inductor) to put across the source for pf = 1 and pf = 0.95, with the line current before and after.
- **Three-phase.** Three equal sources 120° apart with a common neutral are recognised as a Y source: line voltages (√3·V_p ∠30°), line currents, neutral current, total power, and whether the load is balanced.

You can find: all node voltages and branch values, the current, voltage or power of any element, the voltage at a node, a Thevenin or Norton equivalent, the maximum power transfer load, the equivalent resistance or impedance between two nodes, a transient response, or two-port parameters. Every answer ends with a power-balance check (Tellegen's theorem with complex power in AC).

### Parts

| Part | Notes |
|---|---|
| Resistor, capacitor, inductor | Capacitors and inductors can have an initial value (v(0) or i(0)) for transients |
| Independent V and I sources | Value, phase (AC) and their own frequency (0 = DC). Tick *step at t = 0* for step inputs |
| VCVS, VCCS, CCVS, CCCS | Dependent sources. Pick the controlling element in the inspector: its voltage (for VC sources) or current (for CC sources) is the controlling quantity. The controlling element is marked on the canvas |
| Ideal op-amp | Virtual short between the inputs, no input current, output can source any current. Shows the − and + inputs |
| Ideal diode | On = short, off = open. CircuitSense assumes a state, solves, and checks it, then shows that check |
| Switch | Open or closed now, and its position before t = 0 for transients |
| Short circuit / open circuit | Zero-ohm link or a break, for textbook "short this branch" questions |
| Transformer | **Ideal** (turns ratio n = N₂/N₁) or **coupled coils** (L₁, L₂ and mutual inductance M, with k = M/√(L₁L₂) shown). Dots mark the polarity; flip the secondary in the inspector |

### Light and dark mode

Click the sun/moon switch at the top right. Your choice is remembered. The first time, CircuitSense follows your system setting.

## Quickest way: the single-file offline version

Double-click **`circuitsense.html`** and it opens in your browser (Chrome, Edge or Firefox). No install, no internet, no account. The schematic editor, all examples and every solving method with full step-by-step working are inside that one file. Your last circuit is remembered by the browser.

Image *reading* and the tutor chat need the full app below (browsers don't let a local file call the Claude API safely). In the offline version you can still add your circuit picture next to the canvas and trace it.

To rebuild that file yourself: `npm run build:standalone` (output: `dist-standalone/circuitsense.html`).

## Run the full app on your computer

You need **Node.js 20 or newer** (https://nodejs.org).

```bash
git clone https://github.com/ABDUL-VAHITHJ/CircuitSense.git
cd CircuitSense
npm install
npm run dev
```

Then open http://127.0.0.1:5173 in your browser.

The editor, the examples and the solver work straight away with no account needed.

### Turn on the AI features (image reading + tutor chat)

The AI calls run on your own computer and use your Anthropic account. Pick one:

- **Sign in once with the Anthropic CLI:** `ant auth login` (no key to copy around).
- **Or use an API key:** copy `.env.example` to `.env.local` and paste your key from the Claude Console (https://platform.claude.com):
  ```
  ANTHROPIC_API_KEY=sk-ant-...
  ```

Restart `npm run dev` afterwards. The pill at the top right turns green ("AI ready").

Privacy: your key is only read by the small local server inside `npm run dev`. It is never sent to the browser, and nothing is uploaded anywhere except the image or chat message you send to Claude.

### Keeping API costs low

- **Solving is free.** Every calculation and every step is done on your computer by the built-in solver. Only *reading an image* and *chat messages* use API credits.
- **Image reading** uses Claude Opus 5.5 (the most accurate, a few cents per image). Re-use a circuit you already uploaded instead of uploading it again; it is saved in your browser automatically.
- **Tutor chat** uses the cheaper Claude Sonnet 5.5 at low effort by default. To make it even cheaper, put `CIRCUITSENSE_CHAT_MODEL=claude-haiku-5-5` in `.env.local`. All model and effort options are listed in `.env.example`.
- **Set a spending limit** so you can never be surprised: in the Claude Console (https://platform.claude.com, formerly console.anthropic.com) open **Settings → Limits** and set a monthly spend limit. Buying prepaid credits with auto-reload turned off (under **Billing**) is a second safety net. When a limit is reached, requests stop and CircuitSense shows the error instead of spending more.
- The **Usage** page in the same console shows what you've spent so far.

## Using the editor

| Tool | Key | How |
|---|---|---|
| Select | S | Click a part to edit it in the inspector on the left. **Double-click a part to rename it.** Drag it to move it, or drag its round end handles to reconnect it. Drag empty space to move around; mouse wheel zooms |
| Box select | B | Drag a box over several parts (a part is picked when its middle is inside the box). Click the red **✕** at the corner, or press Delete, to remove them all. Drag any selected part to move them together. Shift adds to the selection; Ctrl+A selects everything |
| Pan | H | Drag to move around the canvas. With **any** tool you can also hold Space, or the middle mouse button, and drag |
| Wire | W | Click, click, click… (it keeps going). Right-click or Esc to stop |
| Ground | G | Click a point (sets the reference node) |
| Erase | X | Click parts to delete them one at a time |
| Resistor, capacitor, inductor | R, C, L | Click one end, then the other |
| Voltage source | V | Click the **−** end first, then the **+** end |
| Current source | I | Click the tail first, then where the arrow points |
| VCVS, VCCS, CCVS, CCCS | | Same as V or I source, then pick the controlling element and gain in the inspector |
| Diode | D | Click the anode, then the cathode |
| Switch | K | Click both ends; set open/closed now and before t = 0 in the inspector |
| Short, open | | Click both ends |
| Op-amp | O | Click once to place it (inputs on the left, output on the right) |
| Transformer | T | Click once to place it (primary on the left, secondary on the right) |

The inspector can also rotate, flip, and swap the + and − ends of a part.

**Fixing labels.** If the picture reader names a part wrongly (V3 instead of V1, say), open **Parts & labels** on the left to rename any part or fix its value in one list, or double-click the part on the canvas. Labels must be unique; CircuitSense tells you if a name is already taken.

**More room for the circuit.**
- **▴ Less / ▾ All** (left end of the toolbar) shrinks the parts toolbar to one slim row of icons that scrolls sideways (use the ‹ › arrows or the mouse wheel), or shows every part with its name again.
- The **‹ ›** tabs on the canvas edges hide or show the left and right panels. Drag the edge between a panel and the canvas to make it wider or narrower.
- **⛶ Focus** hides the toolbar and both panels at once; press it again to bring them back. Your layout is remembered.
- **🗑 Clear all** deletes the whole circuit. A message with **Undo** appears in case it was a mistake (Ctrl+Z works too).

Undo/redo: Ctrl+Z / Ctrl+Y. Delete key removes the selected part. You can type values like `4.7k`, `10m`, `2.2meg`.

Wires connect wherever an end touches another end or lands on a wire. Red hollow dots show ends that are not connected to anything. Node names (A, B, 0…) update live.

## Examples

*Load an example…* has textbook circuits for every feature: the original resistor circuits and Millman's theorem, plus groups for **capacitors and inductors in DC** (series capacitors on a battery, a capacitor network with charge and energy, parallel inductors), **dependent sources, op-amps and diodes** (VCCS, CCVS Thevenin, inverting and non-inverting amplifiers, which diode conducts, DC maximum power), **AC steady state** (series RLC at 50 Hz, AC maximum power, ideal transformer, DC + AC superposition, parallel RLC resonance, power factor correction, balanced three-phase Y-Y), **transients** (RC charging, RL switch opening, series RLC step response) and **two-port networks** (T network). Each one loads with a sensible analysis, target and method.

## Project status

CircuitSense is a work in progress. Here is where it stands in v1.6.

**Working now**
- Schematic editor with all the parts listed above, undo/redo, examples, light and dark mode
- DC, AC (phasor), transient and two-port analysis with step-by-step textbook working
- Nodal, mesh, Thevenin/Norton, maximum power, superposition and series-parallel methods
- Reading a circuit from a photo or screenshot into an editable schematic you can correct before solving, plus the tutor chat (needs the full app and an Anthropic account)
- The single-file offline version (`circuitsense.html`)
- Automated tests that check every method against the exact solver

**Still in progress**
- Some of the limits below, such as diodes with a real voltage drop and transients with AC sources
- No hosted online version yet: you run it on your own computer

### Current limits

- Diodes and op-amps are ideal (no 0.7 V drop or saturation). For a constant-drop model, add a 0.7 V source in series with the diode.
- Transients cover one switching event at t = 0 with DC (or step) sources, up to second order. AC sources in a transient circuit are not supported.
- AC analysis assumes one frequency for the whole circuit unless you use superposition, which handles sources at different frequencies.
- Auto treats a source with no frequency and no phase as DC. If your source is AC, give it a frequency ("Own freq.") or choose AC yourself.
- Three-phase is recognised for Y-connected sources with a common neutral. A Δ-connected source can be drawn and solved, but it does not get the three-phase summary.
- Mesh analysis and series-parallel work for resistor circuits drawn without crossing wires. For anything else CircuitSense tells you and uses nodal analysis instead.

## For developers

```
server/ai.ts            Claude calls (image -> circuit JSON, tutor chat) with structured outputs
server/plugin.ts        /api routes inside the Vite dev/preview server (key stays server-side)
src/model/              circuit types, netlist builder (geometry -> nodes), units, examples
src/solver/             exact MNA solver + step generators (nodal, mesh, Thevenin/Norton,
                        superposition, series-parallel, Cramer's rule)
  complex.ts            complex numbers, phasor formatting, complex Gaussian elimination
  general.ts            general modified nodal analysis: every part, DC/AC, ideal diodes,
                        textbook steps for the general case
  generalAnalyze.ts     AC / dependent-source Thevenin, Norton, max power, superposition
  acExtras.ts           resonance, frequency response, power factor correction, three-phase
  storage.ts            combining capacitors / inductors, capacitor-network steps
  seriesParallel.ts     series-parallel reduction for R, C and L, with delta-wye
  millman.ts            Millman's theorem
  transient.ts          first and second order transients (state-space + classical form)
  twoport.ts            Z, Y, h, g and ABCD parameters
src/components/         schematic canvas, side panels, solution view, chat
tests/                  every method is checked against the exact solver on every example;
                        tests/advanced.test.ts covers AC, dependent sources, op-amps,
                        diodes, transients and two-ports; tests/textbook.test.ts and
                        tests/acExtras.test.ts cover the textbook methods and Auto
```

```bash
npm test          # solver tests
npm run build     # type-check + production build
npm start         # serve the production build (AI routes included)
```

Models: image reading uses `claude-opus-5-5` (effort `high`), the tutor chat uses `claude-sonnet-5-5` (effort `low`). Change them with `CIRCUITSENSE_IMAGE_MODEL`, `CIRCUITSENSE_IMAGE_EFFORT`, `CIRCUITSENSE_CHAT_MODEL` and `CIRCUITSENSE_CHAT_EFFORT` in `.env.local`. Requests use server-side refusal fallbacks (`fallbacks: "default"`).

## License

[MIT](LICENSE) © 2026 Abdul Vahith J

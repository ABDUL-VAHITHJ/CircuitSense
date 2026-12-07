/**
 * The only place CircuitSense talks to Claude. Runs on the local dev/preview server,
 * so the API key never reaches the browser.
 *
 * Claude is used for two things only:
 *   1. reading a circuit image into an editable schematic (vision)
 *   2. the chat tutor (explanations + setting options)
 * All numbers in solutions come from the built-in solver, never from the model.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const effortFrom = (v: string | undefined, d: Effort): Effort => (v && EFFORTS.includes(v) ? (v as Effort) : d);

/** Reading images is the hard part: keep the strongest model there. */
const IMAGE_MODEL = () => process.env.CIRCUITSENSE_IMAGE_MODEL || process.env.CIRCUITSENSE_MODEL || 'claude-opus-5-5';
const IMAGE_EFFORT = () => effortFrom(process.env.CIRCUITSENSE_IMAGE_EFFORT, 'high');
/** The tutor only explains steps the solver already worked out, so a cheaper model is enough. */
const CHAT_MODEL = () => process.env.CIRCUITSENSE_CHAT_MODEL || 'claude-sonnet-5-5';
const CHAT_EFFORT = () => effortFrom(process.env.CIRCUITSENSE_CHAT_EFFORT, 'low');

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic());

/** API key / token in the environment, or a saved `ant auth login` profile (the SDK reads both). */
export const hasCredentials = () =>
  Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE) ||
  existsSync(join(homedir(), '.config', 'anthropic'));

const METHODS = ['auto', 'nodal', 'mesh', 'thevenin', 'norton', 'superposition', 'series-parallel'] as const;
const TARGETS = ['all', 'current', 'voltage', 'power', 'nodeVoltage', 'thevenin', 'norton', 'req', 'maxpower'] as const;
const DOMAINS = ['auto', 'dc', 'ac', 'transient', 'twoport'] as const;
const KINDS = [
  'resistor', 'capacitor', 'inductor', 'voltage_source', 'current_source',
  'vcvs', 'vccs', 'ccvs', 'cccs', 'diode', 'switch', 'short', 'opamp', 'transformer', 'wire', 'ground',
] as const;

// ---------------------------------------------------------------- image -> circuit

export const InterpretSchema = z.object({
  description: z.string().describe('One or two sentences describing the circuit in plain words.'),
  points: z
    .array(z.object({ id: z.string(), x: z.number().describe('integer grid x'), y: z.number().describe('integer grid y') }))
    .describe('Every terminal, junction and wire corner, on an integer grid. x grows to the right, y grows downward.'),
  components: z.array(
    z.object({
      kind: z.enum(KINDS),
      label: z.string().describe('Label as written in the image (e.g. R1, 4Ω resistor -> R1). Empty for wires and ground.'),
      value: z
        .number()
        .nullable()
        .describe('Base SI units: ohms, farads, henries, volts, amperes. Dependent sources: the gain (e.g. 2 for "2Vx", 0.5 for "0.5 Ix"). Diode: forward drop (0 if ideal). Transformer: turns ratio N1/N2. null if not readable or for wire/ground/switch/opamp.'),
      from: z.string().describe('Point id. Voltage-type source (V, VCVS, CCVS): the + terminal. Current-type source (I, VCCS, CCCS): the end the arrow points TOWARD. Diode: anode. Op-amp: inverting (−) input. Transformer: primary dotted end. Ground: its point.'),
      to: z.string().describe('Point id. Voltage-type source: the − terminal. Current-type source: the tail of the arrow. Diode: cathode. Op-amp: non-inverting (+) input. Transformer: primary other end. Ground: same as from.'),
      pin3: z.string().nullable().describe('Op-amp: output point. Transformer: secondary dotted end. Otherwise null.'),
      pin4: z.string().nullable().describe('Transformer: secondary other end. Otherwise null.'),
      control_label: z.string().nullable().describe('Dependent sources: label of the element whose voltage (vcvs, vccs) or current (ccvs, cccs) controls it. Otherwise null.'),
      phase_deg: z.number().nullable().describe('AC sources: phase angle in degrees (e.g. 10∠30° -> 30). Otherwise null.'),
      switch_closed: z.boolean().nullable().describe('Switch: true if closed for t ≥ 0 (after it acts). Otherwise null.'),
      switch_before: z.boolean().nullable().describe('Switch: true if closed before t = 0. null if it does not act at t = 0.'),
    }),
  ),
  terminal_labels: z
    .array(z.object({ point: z.string(), label: z.string() }))
    .describe('Open terminals or labelled nodes written in the image, e.g. "a", "b", "x".'),
  unsupported: z.array(z.string()).describe('Parts CircuitSense v1 cannot simulate yet (capacitors, inductors, dependent sources, diodes, op-amps, switches...), with labels.'),
  uncertain: z.array(z.string()).describe('Anything you are unsure about (blurry values, ambiguous connections). Empty if confident.'),
  question: z.string().nullable().describe('Question text printed with the circuit, if any (verbatim).'),
  suggested_target: z
    .object({
      kind: z.enum(TARGETS),
      element_label: z.string().nullable(),
      point1: z.string().nullable(),
      point2: z.string().nullable(),
    })
    .nullable()
    .describe('What the question asks for. element_label for element quantities / load; point1/point2 for node voltage, Thevenin terminals or equivalent resistance.'),
  suggested_method: z.enum(METHODS).nullable().describe('Method named in the question, or null.'),
  suggested_analysis: z.enum(DOMAINS).nullable().describe('auto when unsure, ac for sinusoidal / phasor problems, transient for switching at t = 0 or step responses, twoport for two-port parameters, dc otherwise.'),
  frequency_hz: z.number().nullable().describe('AC problems: source frequency in Hz (convert ω in rad/s by dividing by 2π). null otherwise.'),
});
export type Interpretation = z.infer<typeof InterpretSchema>;

const INTERPRET_SYSTEM = `You convert photos, screenshots and scans of electric circuit diagrams (from textbooks, exam papers, handwritten notes) into a precise netlist with a clean schematic layout for the CircuitSense editor.

How to lay out the schematic:
- Recreate the picture's layout on an integer grid: keep left/right/top/bottom positions the same as in the image so the student can compare them side by side.
- Every component is a straight horizontal or vertical segment between two points, at least 3 grid units long (4-5 is ideal). Typical drawings fit in x 0..24, y 0..16.
- Wires are straight horizontal/vertical segments between points. Every bend and every junction is its own point. A wire must never pass over a point it is not connected to, and lines must not cross.
- Two points at the same coordinates are the same point: do not create duplicates.
- Components meeting at a junction share that point (or are joined by wires).

Electrical conventions:
- Voltage source / battery: "from" is the + terminal (the longer plate of a battery symbol), "to" is the − terminal.
- Current source: "from" is the terminal the arrow points toward, "to" is the tail.
- Values in base SI units: 4.7 kΩ -> 4700, 10 mA -> 0.01, 2 mV -> 0.002. If a value is missing or unreadable, use null and say so in "uncertain".
- Keep the labels printed in the image. If a part has no label, name it R1, R2... for resistors, Vs1... for voltage sources, Is1... for current sources.
- Use a "ground" component at the ground symbol if one is drawn. Do not invent one otherwise.
- Supported parts: resistors, capacitors, inductors, independent voltage/current sources (DC or AC phasors), dependent sources (vcvs, vccs, ccvs, cccs: diamond symbols), ideal diodes, switches (with their t = 0 action), short-circuit links, ideal op-amps (3 points: from = − input, to = + input, pin3 = output) and transformers / coupled coils (4 points; value = turns ratio).
- A dependent source needs control_label: the element across which the controlling voltage is measured, or through which the controlling current flows. If the controlling quantity is marked on a wire or between two nodes rather than on an element, pick the element that has exactly that voltage or current and say so in "uncertain".
- Parts CircuitSense cannot simulate (transistors, ICs other than op-amps, lamps, meters…): list them in "unsupported" and leave them out of "components", but keep the rest of the wiring intact.
- An AC source written as 10∠30° V has value 10 and phase_deg 30. A source written v(t) = 10 cos(1000t) has value 10 and frequency_hz = 1000/(2π).
- If the image has a question (e.g. "Find the current through the 6 Ω resistor using mesh analysis"), copy it to "question" and fill suggested_target / suggested_method. For a resistor described by value (e.g. "the 6 Ω resistor") use that resistor's label.

Be careful and literal: students will check your drawing against the original, so accuracy of connections matters more than looks.`;

export async function interpretCircuit(imageDataUrl: string | null, text: string | null): Promise<Interpretation> {
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (imageDataUrl) {
    const m = imageDataUrl.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/);
    if (!m) throw new Error('Unsupported image format. Use PNG, JPEG, GIF or WebP.');
    content.push({ type: 'image', source: { type: 'base64', media_type: m[1] as 'image/png', data: m[2] } });
  }
  content.push({
    type: 'text',
    text: imageDataUrl
      ? `Convert this circuit into the schematic format.${text ? `\n\nExtra notes from the student: ${text}` : ''}`
      : `Build the schematic for this circuit description from a student:\n\n${text}`,
  });
  const res = await getClient().beta.messages.parse({
    model: IMAGE_MODEL(),
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: INTERPRET_SYSTEM,
    output_config: { effort: IMAGE_EFFORT(), format: betaZodOutputFormat(InterpretSchema) },
    messages: [{ role: 'user', content }],
  });
  if (res.stop_reason === 'refusal') throw new Error('The model declined to read this image. Try a clearer picture of just the circuit.');
  if (res.stop_reason === 'max_tokens') throw new Error('The circuit description was cut off. Try a tighter crop of the circuit.');
  if (!res.parsed_output) throw new Error('Could not read a circuit from the response. Please try again.');
  return res.parsed_output;
}

// ---------------------------------------------------------------- chat tutor

export const ChatSchema = z.object({
  reply: z.string().describe('Your answer to the student, in simple Markdown. Inline math as $...$.'),
  actions: z
    .array(
      z.object({
        type: z.enum(['set_method', 'set_target', 'set_value', 'remove_element', 'set_analysis', 'run']),
        analysis: z.enum(DOMAINS).nullable().describe('For set_analysis: auto (the app picks), dc, ac, transient or twoport'),
        frequency_hz: z.number().nullable().describe('For set_analysis with ac: frequency in Hz'),
        method: z.enum(METHODS).nullable(),
        target_kind: z.enum(TARGETS).nullable(),
        element_label: z.string().nullable(),
        node1: z.string().nullable().describe('Node name (A, B, 0...) for node voltage / terminals'),
        node2: z.string().nullable(),
        value: z.number().nullable().describe('New value in base SI units (ohms, farads, henries, volts, amperes, or the gain) for set_value'),
      }),
    )
    .describe('Changes to make in the app. Empty if the student only asked a question.'),
});
export type ChatResult = z.infer<typeof ChatSchema>;

const CHAT_SYSTEM = `You are the friendly tutor inside CircuitSense, a web app that helps engineering students (first and second year) solve circuits step by step: DC, AC steady state with phasors, transients (RC, RL, RLC) and two-port networks. It supports resistors, capacitors, inductors, independent and dependent sources, ideal diodes, switches, op-amps and transformers.

The app has a built-in exact solver. YOU NEVER CALCULATE NEW NUMERIC RESULTS YOURSELF: numbers come from the app's solution, which is given to you when it exists. If the student wants something calculated, set the right target and method with actions and add a "run" action; the app will produce the worked solution.

What you can do with actions:
- set_method: auto | nodal | mesh | thevenin | norton | superposition | series-parallel
- set_target: target_kind = all | current | voltage | power (needs element_label) | nodeVoltage (node1) | thevenin / norton / maxpower (element_label of the load, or node1 + node2 as terminals) | req (node1, node2)
- set_analysis: analysis = dc | ac (with frequency_hz) | transient | twoport
- set_value: change an element's value (element_label + value in base SI units), e.g. when the student says "R2 should be 5 ohm".
- remove_element: delete an element by label (when the student says a part should not be there).
- run: solve with the current settings.

How to explain:
- Explain like a patient senior student: short sentences, plain words, one idea at a time. Use the method the textbook would use (KCL/KVL, Ohm's law, supernode/supermesh, Thevenin, superposition).
- When the student asks about a step, refer to the actual equations and numbers in the given solution.
- Keep replies short (under 150 words) unless the student asks for more detail.
- If the question is not about circuits, gently steer back.`;

export interface ChatRequest {
  message: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  circuit: string; // netlist summary
  settings: string; // current target + method
  solution: string | null; // plain-text version of the current solution
}

export async function chat(req: ChatRequest): Promise<ChatResult> {
  const context =
    `CURRENT CIRCUIT (netlist):\n${req.circuit}\n\nCURRENT SETTINGS: ${req.settings}\n\n` +
    (req.solution ? `CURRENT SOLUTION SHOWN TO THE STUDENT:\n${req.solution}` : 'No solution has been computed yet.');
  const history = req.history.slice(-10).map((m) => ({ role: m.role, content: m.content }));
  const res = await getClient().beta.messages.parse({
    model: CHAT_MODEL(),
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: [
      { type: 'text', text: CHAT_SYSTEM },
      { type: 'text', text: context },
    ],
    output_config: { effort: CHAT_EFFORT(), format: betaZodOutputFormat(ChatSchema) },
    messages: [...history, { role: 'user', content: req.message }],
  });
  if (res.stop_reason === 'refusal') return { reply: "Sorry, I can't help with that one. Ask me about the circuit!", actions: [] };
  if (!res.parsed_output) throw new Error('The tutor reply could not be read. Please try again.');
  return res.parsed_output;
}

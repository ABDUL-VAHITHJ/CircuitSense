import type { Circuit } from './types';

/** Clean up a label the user typed: trim and drop inner spaces. */
export const cleanLabel = (s: string) => s.trim().replace(/\s+/g, '');

/** Checks a new label for part `id`. Returns an error message, or null when it is fine. */
export function checkLabel(circuit: Circuit, id: string, text: string): string | null {
  const l = cleanLabel(text);
  if (!l) return 'A label cannot be empty.';
  if (l.length > 16) return 'Keep labels to 16 characters or fewer.';
  if (!/^[A-Za-z0-9_.'+\-]+$/.test(l)) return 'Use letters, digits and _ only (for example V1, R_load, Is2).';
  const clash = circuit.elements.find((e) => e.id !== id && e.label.toLowerCase() === l.toLowerCase());
  if (clash) return `${clash.label} is already used by another part. Rename that one first, or pick another name.`;
  return null;
}

/** Applies a rename, or returns the reason it is not allowed. */
export function renamePart(circuit: Circuit, id: string, text: string): { circuit?: Circuit; error?: string } {
  const err = checkLabel(circuit, id, text);
  if (err) return { error: err };
  const l = cleanLabel(text);
  return { circuit: { elements: circuit.elements.map((e) => (e.id === id ? { ...e, label: l } : e)) } };
}

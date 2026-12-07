import type { Interpretation } from './model/fromAI';
import type { Domain, Method, Target } from './model/types';

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({ error: `Server error (${r.status})` }));
  if (!r.ok) throw new Error(data.error ?? `Server error (${r.status})`);
  return data as T;
}

export const aiStatus = async (): Promise<boolean> => {
  try {
    const r = await fetch('/api/status');
    return Boolean((await r.json()).ai);
  } catch {
    return false;
  }
};

export const interpret = (image: string | null, text: string | null) => post<Interpretation>('/api/interpret', { image, text });

export interface ChatAction {
  type: 'set_method' | 'set_target' | 'set_value' | 'remove_element' | 'set_analysis' | 'run';
  analysis?: Domain | null;
  frequency_hz?: number | null;
  method: Method | null;
  target_kind: Target['kind'] | null;
  element_label: string | null;
  node1: string | null;
  node2: string | null;
  value: number | null;
}

export const chat = (payload: {
  message: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  circuit: string;
  settings: string;
  solution: string | null;
}) => post<{ reply: string; actions: ChatAction[] }>('/api/chat', payload);

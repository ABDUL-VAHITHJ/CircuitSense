import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connect, Plugin } from 'vite';
import Anthropic from '@anthropic-ai/sdk';
import { chat, hasCredentials, interpretCircuit, type ChatRequest } from './ai.ts';

const MAX_BODY = 12 * 1024 * 1024;

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('Request too large (max 12 MB). Use a smaller image.'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

function friendlyError(e: unknown): { status: number; error: string } {
  if (e instanceof Anthropic.AuthenticationError)
    return { status: 401, error: 'Your Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env.local and restart the app.' };
  if (e instanceof Anthropic.RateLimitError) return { status: 429, error: 'Too many requests right now. Wait a few seconds and try again.' };
  if (e instanceof Anthropic.APIConnectionError) return { status: 502, error: 'Could not reach the Claude API. Check your internet connection.' };
  if (e instanceof Anthropic.APIError) return { status: 502, error: `Claude API error: ${e.message}` };
  return { status: 500, error: e instanceof Error ? e.message : String(e) };
}

const middleware: Connect.NextHandleFunction = async (req, res, next) => {
  const url = req.url?.split('?')[0];
  if (!url?.startsWith('/api/')) return next();
  try {
    if (url === '/api/status' && req.method === 'GET') return send(res, 200, { ai: hasCredentials() });
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    if (!hasCredentials())
      return send(res, 400, {
        error: 'AI features need an Anthropic API key. Copy .env.example to .env.local, paste your key, and restart the app. (The editor and solver work without it.)',
      });
    const body = (await readJson(req)) as Record<string, unknown>;
    if (url === '/api/interpret') {
      const image = typeof body.image === 'string' ? body.image : null;
      const text = typeof body.text === 'string' && body.text.trim() ? body.text.trim().slice(0, 4000) : null;
      if (!image && !text) return send(res, 400, { error: 'Send an image or a description.' });
      return send(res, 200, await interpretCircuit(image, text));
    }
    if (url === '/api/chat') {
      const r = body as unknown as ChatRequest;
      if (typeof r.message !== 'string' || !r.message.trim()) return send(res, 400, { error: 'Empty message' });
      return send(res, 200, await chat({
        message: r.message.slice(0, 4000),
        history: Array.isArray(r.history) ? r.history.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') : [],
        circuit: String(r.circuit ?? '').slice(0, 20000),
        settings: String(r.settings ?? '').slice(0, 2000),
        solution: r.solution ? String(r.solution).slice(0, 40000) : null,
      }));
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    const { status, error } = friendlyError(e);
    console.error('[circuitsense]', error);
    return send(res, status, { error });
  }
};

/** Adds the /api routes to both `vite` (dev) and `vite preview`. */
export function circuitSenseApi(): Plugin {
  return {
    name: 'circuitsense-api',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

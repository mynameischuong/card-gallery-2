import type { LookupMessage, SavedSet, SavedSetSummary } from './types';

/** Base URL of the price server. In dev, proxy `/api/price` to it (see README) or set VITE_PRICE_API. */
const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
const BASE = (env?.VITE_PRICE_API ?? '/api/price').replace(/\/$/, '');

async function parse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = `Lỗi ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      /* keep generic message */
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

const jsonInit = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const setUrl = (name: string): string => `${BASE}/sets/${encodeURIComponent(name)}`;

export const listSets = (): Promise<SavedSetSummary[]> => fetch(`${BASE}/sets`).then(r => parse<SavedSetSummary[]>(r));
export const getSet = (name: string): Promise<SavedSet> => fetch(setUrl(name)).then(r => parse<SavedSet>(r));
export const putSet = (name: string, set: SavedSet): Promise<unknown> => fetch(setUrl(name), jsonInit('PUT', set)).then(r => parse(r));
export const deleteSet = (name: string): Promise<unknown> => fetch(setUrl(name), jsonInit('DELETE')).then(r => parse(r));

/** Look up every code on every site. The server streams one JSON message per line as results arrive. */
export async function lookup(codes: string[], onMessage: (m: LookupMessage) => void): Promise<void> {
  const res = await fetch(`${BASE}/lookup`, jsonInit('POST', { codes }));
  if (!res.ok || !res.body) await parse(res); // throws with the server's message
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const flush = (line: string): void => {
    if (!line.trim()) return;
    const msg = JSON.parse(line) as LookupMessage;
    if (msg.type === 'progress' || msg.type === 'result' || msg.type === 'done') onMessage(msg);
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    lines.forEach(flush);
  }
  flush(buffer + decoder.decode());
}

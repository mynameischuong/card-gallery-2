import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { LookupMessage } from '../src/price/types';
import { closeBrowser, lookupAll } from './scraper';
import { deleteSet, getSet, listSets, putSet, sanitizeSet } from './sets';

const HOST = process.env.PRICE_HOST ?? '127.0.0.1';
const PORT = Number(process.env.PRICE_PORT ?? 8787);
const ALLOWED_ORIGINS = new Set(
  (process.env.PRICE_ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173').split(',').map(s => s.trim()),
);
const MAX_BODY = 4 * 1024 * 1024;
const MAX_CODES = 300;
const CODE_RE = /^[^\s\u0000-\u001f]{1,40}$/u;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'Cần Content-Type: application/json');
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'Dữ liệu quá lớn');
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON không hợp lệ');
  }
}

function parseCodes(body: unknown): string[] {
  const raw = typeof body === 'object' && body !== null ? (body as { codes?: unknown }).codes : undefined;
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpError(400, 'Thiếu danh sách mã card');
  const codes = [...new Set(raw.map(c => (typeof c === 'string' ? c.trim().toUpperCase() : '')))];
  if (codes.length > MAX_CODES) throw new HttpError(400, `Tối đa ${MAX_CODES} mã mỗi lần tra`);
  if (!codes.every(c => CODE_RE.test(c))) throw new HttpError(400, 'Có mã card không hợp lệ');
  return codes;
}

async function lookup(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const codes = parseCodes(await readJson(req));
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
  const emit = (m: LookupMessage): void => {
    if (!res.destroyed) res.write(JSON.stringify(m) + '\n');
  };
  await lookupAll(codes, {
    onResult: (code, site, result) => emit({ type: 'result', code, site, result }),
    onProgress: (done, total) => emit({ type: 'progress', done, total }),
  });
  emit({ type: 'done' });
  res.end();
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const { pathname } = url;
  const method = req.method ?? 'GET';

  if (method === 'POST' && pathname === '/api/price/lookup') return lookup(req, res);
  if (method === 'GET' && pathname === '/api/price/sets') return send(res, 200, await listSets());

  const m = /^\/api\/price\/sets\/(.+)$/.exec(pathname);
  if (m) {
    let name: string;
    try {
      name = decodeURIComponent(m[1]);
    } catch {
      throw new HttpError(400, 'Tên set không hợp lệ');
    }
    if (!name.trim() || name.length > 100) throw new HttpError(400, 'Tên set không hợp lệ');
    if (method === 'GET') {
      const set = await getSet(name);
      return send(res, set ? 200 : 404, set ?? { error: 'Không tìm thấy set này' });
    }
    if (method === 'PUT') {
      await putSet(name, sanitizeSet(await readJson(req)));
      return send(res, 200, { ok: true });
    }
    if (method === 'DELETE') return send(res, 200, { ok: await deleteSet(name) });
  }
  throw new HttpError(404, 'Không tìm thấy');
}

const server = http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin) {
    // Only the app's own origin may call this local server (blocks other web pages from using it).
    if (!ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: 'Origin không được phép' });
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  route(req, res).catch(err => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (res.headersSent) return res.end();
    send(res, status, { error: status === 500 ? 'Lỗi máy chủ' : (err as Error).message });
  });
});

server.listen(PORT, HOST, () => console.log(`Price server: http://${HOST}:${PORT}`));

const shutdown = (): void => {
  server.close();
  void closeBrowser().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

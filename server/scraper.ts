import type { Browser } from 'playwright';
import type { CodeResults, PriceRow, SiteId, SiteResult } from '../src/price/types';
import { SITE_IDS } from '../src/price/types';
import { HTTP_HEADERS, SITES } from './sites';
import { parsePrices } from './parser';

const MAX_CONCURRENCY = 4; // parallel page loads (more = faster but heavier and more likely to be blocked)
const CACHE_TTL_MS = 10 * 60 * 1000;
const TASK_TIMEOUT_MS = 180_000;

// ---------- shared headless browser (lazy) ----------

let browserPromise: Promise<Browser> | null = null;

function getBrowser(): Promise<Browser> {
  browserPromise ??= import('playwright')
    .then(pw => pw.chromium.launch({ headless: true, executablePath: process.env.PRICE_CHROMIUM_PATH || undefined }))
    .catch(err => {
      browserPromise = null; // allow a retry after the user installs it
      throw new Error(`Không mở được trình duyệt ẩn (đã chạy "npm run install-browser" chưa?): ${(err as Error).message}`);
    });
  return browserPromise;
}

export async function closeBrowser(): Promise<void> {
  const p = browserPromise;
  browserPromise = null;
  if (p) await (await p.catch(() => null))?.close();
}

// ---------- fetching ----------

async function fetchHttp(url: string): Promise<string> {
  const res = await fetch(url, { headers: HTTP_HEADERS, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

export async function fetchBrowser(url: string): Promise<string> {
  const ctx = await (await getBrowser()).newContext({ userAgent: HTTP_HEADERS['User-Agent'], locale: 'ja-JP' });
  try {
    const page = await ctx.newPage();
    // Skip images/fonts/video for speed (image URLs are still in the HTML).
    await page.route('**/*', route =>
      ['image', 'media', 'font'].includes(route.request().resourceType()) ? route.abort() : route.continue(),
    );
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForFunction(() => !!document.body && /円|¥/.test(document.body.innerText), undefined, { timeout: 10_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
    return await page.content();
  } finally {
    await ctx.close();
  }
}

/** Plain HTTP first (fast); a headless browser only when the site needs JavaScript. */
export async function scrape(site: SiteId, code: string): Promise<SiteResult> {
  const cfg = SITES[site];
  const url = cfg.url.replace('{code}', encodeURIComponent(code));
  const opts = { prefer: cfg.prefer, avoid: cfg.avoid, label: cfg.label };
  try {
    let rows: PriceRow[] = [];
    try {
      rows = parsePrices(await fetchHttp(url), code, url, opts);
    } catch (err) {
      if (!cfg.js) throw err;
    }
    if (!rows.length && cfg.js) rows = parsePrices(await fetchBrowser(url), code, url, opts);
    return { url, rows, error: null };
  } catch (err) {
    return { url, rows: [], error: (err as Error).message };
  }
}

// ---------- cache + bounded concurrency ----------

const cache = new Map<string, { at: number; result: SiteResult }>();

const withTimeout = <T,>(p: Promise<T>, ms: number, onTimeout: T): Promise<T> =>
  new Promise<T>(resolve => {
    const timer = setTimeout(() => resolve(onTimeout), ms);
    p.then(v => { clearTimeout(timer); resolve(v); }, () => { clearTimeout(timer); resolve(onTimeout); });
  });

export interface LookupHooks {
  onResult(code: string, site: SiteId, result: SiteResult): void;
  onProgress(done: number, total: number): void;
}

/** Look up every (code × site) pair. Results stream out through `hooks` as they finish. */
export async function lookupAll(codes: readonly string[], hooks: LookupHooks): Promise<Record<string, CodeResults>> {
  const out: Record<string, Partial<CodeResults>> = {};
  const todo: Array<[string, SiteId]> = [];
  const total = codes.length * SITE_IDS.length;
  let done = 0;
  const now = Date.now();

  const finish = (code: string, site: SiteId, result: SiteResult): void => {
    (out[code] ??= {})[site] = result;
    hooks.onResult(code, site, result);
    hooks.onProgress(++done, total);
  };

  for (const code of codes) {
    for (const site of SITE_IDS) {
      const hit = cache.get(`${code}|${site}`);
      if (hit && now - hit.at < CACHE_TTL_MS) finish(code, site, hit.result);
      else todo.push([code, site]);
    }
  }

  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < todo.length) {
      const [code, site] = todo[next++];
      const result = await withTimeout(scrape(site, code), TASK_TIMEOUT_MS, { url: '', rows: [], error: 'Hết thời gian chờ' });
      if (result.rows.length && !result.error) cache.set(`${code}|${site}`, { at: Date.now(), result }); // only remember hits
      finish(code, site, result);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, todo.length) }, worker));
  return out as Record<string, CodeResults>;
}

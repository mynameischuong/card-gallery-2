import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CodeResults, Foil, FoilMode, PriceRow, SavedSet, SavedSetSummary, SiteId, SiteResult } from '../src/price/types';
import { MISSING_SITE_DATA, SITE_IDS } from '../src/price/types';

const FILE = process.env.PRICE_SETS_FILE ?? path.join(import.meta.dirname, 'data', 'sets.json');
const FORMAT_VERSION = 2;
const MAX_ITEMS = 500;
const MAX_ROWS_PER_SITE = 200;

type Store = Map<string, SavedSet>;

// ---------- sanitising (never trust what comes from disk or the network) ----------

const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const FOILS: readonly Foil[] = ['foil', 'nonfoil', 'unknown'];
const MODES: readonly FoilMode[] = ['cheapest', 'foilOnly', 'nonFoilOnly'];

function cleanRow(v: unknown): PriceRow | null {
  if (!isObj(v) || !Number.isFinite(v.priceJpy)) return null;
  return {
    imageUrl: str(v.imageUrl, 1000),
    name: str(v.name),
    rarity: str(v.rarity, 20),
    rarityRaw: str(v.rarityRaw, 60),
    variant: str(v.variant, 2),
    foil: FOILS.includes(v.foil as Foil) ? (v.foil as Foil) : 'unknown',
    priceJpy: num(v.priceJpy),
    condition: str(v.condition, 20),
  };
}

function cleanSiteResult(v: unknown): SiteResult {
  if (!isObj(v)) return { url: '', rows: [], error: MISSING_SITE_DATA };
  const rows = Array.isArray(v.rows) ? v.rows.slice(0, MAX_ROWS_PER_SITE).map(cleanRow).filter((r): r is PriceRow => !!r) : [];
  return { url: str(v.url, 2000), rows, error: typeof v.error === 'string' ? v.error.slice(0, 300) : null };
}

/** Validate an untrusted object into a SavedSet. Throws on a structurally invalid payload. */
export function sanitizeSet(raw: unknown, fallbackSavedAt = new Date().toISOString()): SavedSet {
  if (!isObj(raw) || !Array.isArray(raw.items)) throw new Error('Dữ liệu set không hợp lệ');
  const items = raw.items.slice(0, MAX_ITEMS).flatMap(i =>
    isObj(i) && str(i.code, 40).trim()
      ? [{ code: str(i.code, 40).trim(), want: str(i.want, 80), qty: Math.min(Math.max(Math.trunc(num(i.qty, 1)), 1), 999) }]
      : [],
  );
  const results: Record<string, CodeResults> = {};
  if (isObj(raw.results)) {
    for (const [code, perSite] of Object.entries(raw.results).slice(0, MAX_ITEMS)) {
      const src = isObj(perSite) ? perSite : {};
      results[code] = Object.fromEntries(SITE_IDS.map(s => [s, cleanSiteResult(src[s])])) as Record<SiteId, SiteResult>;
    }
  }
  const resultsAt: Record<string, string> = {};
  if (isObj(raw.resultsAt)) for (const [c, t] of Object.entries(raw.resultsAt)) if (typeof t === 'string') resultsAt[c] = t.slice(0, 40);
  return {
    savedAt: str(raw.savedAt, 40) || fallbackSavedAt,
    updatedAt: str(raw.updatedAt, 40) || fallbackSavedAt,
    rate: Math.max(num(raw.rate, 150), 0),
    mode: MODES.includes(raw.mode as FoilMode) ? (raw.mode as FoilMode) : 'cheapest',
    items,
    results,
    resultsAt,
  };
}

// ---------- migration from the old Python app (saved_sets.json) ----------

const LEGACY_MODES: Record<string, FoilMode> = {
  'Rẻ nhất (mọi phiên bản)': 'cheapest',
  'Chỉ Foil': 'foilOnly',
  'Chỉ không Foil': 'nonFoilOnly',
};

const legacyFoil = (v: unknown): Foil => (typeof v === 'string' && v.startsWith('Foil') ? 'foil' : v === 'Không' ? 'nonfoil' : 'unknown');

function legacyRow(v: unknown): unknown {
  if (!isObj(v)) return null;
  return {
    imageUrl: v['Hình'], name: v['Tên card'], rarity: v['Độ hiếm'], rarityRaw: v['Độ hiếm (gốc)'],
    variant: v['Bản'], foil: legacyFoil(v['Foil']), priceJpy: v['Giá (¥)'], condition: v['Tình trạng'],
  };
}

function legacySet(rec: Record<string, unknown>): unknown {
  const results: Record<string, unknown> = {};
  if (isObj(rec.results)) {
    for (const [code, perSite] of Object.entries(rec.results)) {
      const out: Record<string, unknown> = {};
      if (isObj(perSite)) {
        for (const [site, tuple] of Object.entries(perSite)) {
          if (!Array.isArray(tuple)) continue;
          out[site] = { url: tuple[0], rows: Array.isArray(tuple[1]) ? tuple[1].map(legacyRow) : [], error: tuple[2] };
        }
      }
      results[code] = out;
    }
  }
  return {
    savedAt: rec.saved_at, updatedAt: rec.updated_at, rate: rec.rate,
    mode: LEGACY_MODES[str(rec.mode)] ?? 'cheapest',
    items: Array.isArray(rec.items) ? rec.items.map(i => (isObj(i) ? { code: i.code, want: i.rarity, qty: i.qty } : null)) : [],
    results, resultsAt: rec.results_at,
  };
}

/** Accept both the current format and the old Python one. */
export function parseStore(text: string): Store {
  const raw: unknown = JSON.parse(text);
  const store: Store = new Map();
  if (!isObj(raw)) return store;
  const current = raw.version === FORMAT_VERSION && isObj(raw.sets);
  const entries = Object.entries(current ? (raw.sets as Record<string, unknown>) : raw);
  for (const [name, rec] of entries) {
    if (!isObj(rec)) continue;
    try {
      store.set(name, sanitizeSet(current ? rec : legacySet(rec)));
    } catch {
      /* skip a corrupt entry rather than losing the rest */
    }
  }
  return store;
}

// ---------- persistence ----------

async function load(): Promise<Store> {
  try {
    return parseStore(await readFile(FILE, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
    throw err;
  }
}

async function save(store: Store): Promise<void> {
  await mkdir(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  await writeFile(tmp, JSON.stringify({ version: FORMAT_VERSION, sets: Object.fromEntries(store) }, null, 1), 'utf8');
  await rename(tmp, FILE);
}

// Serialise read-modify-write cycles so two quick requests cannot lose each other's change.
let queue: Promise<unknown> = Promise.resolve();
const exclusive = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

export const listSets = (): Promise<SavedSetSummary[]> =>
  exclusive(async () =>
    [...(await load())].map(([name, s]) => ({ name, itemCount: s.items.length, updatedAt: s.updatedAt }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  );

export const getSet = (name: string): Promise<SavedSet | null> => exclusive(async () => (await load()).get(name) ?? null);

export const putSet = (name: string, set: SavedSet): Promise<void> =>
  exclusive(async () => {
    const store = await load();
    // keep the original save time when overwriting
    store.set(name, { ...set, savedAt: store.get(name)?.savedAt ?? set.savedAt });
    await save(store);
  });

export const deleteSet = (name: string): Promise<boolean> =>
  exclusive(async () => {
    const store = await load();
    if (!store.delete(name)) return false;
    await save(store);
    return true;
  });

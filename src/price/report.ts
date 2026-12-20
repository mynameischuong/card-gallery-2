import type { CartItem, CodeResults, FoilMode, PriceRow, SiteId } from './types';
import { SITE_IDS } from './types';
import { canon, normRarity } from './rarity';
import { pick } from './query';

/** Short label of a listing: '[b]SCR'. */
export const rowLabel = (r: Pick<PriceRow, 'variant' | 'rarity'>, fallback = ''): string =>
  (r.variant ? `[${r.variant}]` : '') + (normRarity(r.rarity) ?? (r.rarity || fallback));

export interface SiteCell {
  priceJpy: number | null;
  /** Which printing that price belongs to, e.g. '[b]SCR'. */
  label: string;
}

export interface ReportRow {
  code: string;
  want: string;
  qty: number;
  sites: Record<SiteId, SiteCell>;
  cheapestJpy: number | null;
  /** Cheapest price of the previous lookup (undefined when there was none). */
  previousJpy?: number | null;
  /** New − previous, per card. Positive = got more expensive. */
  diffJpy?: number | null;
  /** (cheapest site + dearest site) / 2, per card. */
  averageJpy: number | null;
  subtotalJpy: number | null;
  /** Every printing found, for reference. */
  found: string;
}

export function buildReport(
  items: readonly CartItem[],
  results: Record<string, CodeResults>,
  mode: FoilMode,
  previous: Record<string, CodeResults> = {},
): ReportRow[] {
  const rows: ReportRow[] = [];
  for (const { code, want, qty } of items) {
    const res = results[code];
    if (!res) continue;
    const sites = {} as Record<SiteId, SiteCell>;
    const prices: number[] = [];
    const found = new Map<string, string>();
    for (const site of SITE_IDS) {
      const listings = res[site]?.rows ?? [];
      for (const r of listings) {
        const lab = rowLabel(r);
        if (lab) {
          const k = `${r.variant}\u0000${canon(r.rarity || '')}`;
          if (!found.has(k)) found.set(k, lab);
        }
      }
      const p = pick(listings, mode, want);
      sites[site] = { priceJpy: p ? p.priceJpy : null, label: p ? rowLabel(p, '?') : '' };
      if (p) prices.push(p.priceJpy);
    }
    const cheapest = prices.length ? Math.min(...prices) : null;
    const row: ReportRow = {
      code, want, qty, sites,
      cheapestJpy: cheapest,
      averageJpy: prices.length ? (Math.min(...prices) + Math.max(...prices)) / 2 : null,
      subtotalJpy: cheapest === null ? null : cheapest * qty,
      found: [...found.values()].join(', '),
    };
    const pv = previous[code];
    if (pv) {
      const old = SITE_IDS.map(s => pick(pv[s]?.rows ?? [], mode, want)).filter((x): x is PriceRow => !!x).map(x => x.priceJpy);
      row.previousJpy = old.length ? Math.min(...old) : null;
      row.diffJpy = old.length && cheapest !== null ? cheapest - Math.min(...old) : null;
    }
    rows.push(row);
  }
  return rows;
}

export interface Total {
  /** null = "buy each card at the cheapest site" */
  site: SiteId | null;
  totalJpy: number;
  /** Lines this option has no price for, so its total is incomplete. */
  missing: number;
}

export interface Summary {
  totalCards: number;
  lines: number;
  totals: Total[];
  /** Cheapest option that covers every line. */
  best: Total | null;
}

export function summarize(rows: readonly ReportRow[]): Summary {
  const sum = (f: (r: ReportRow) => number | null): { total: number; missing: number } => {
    let total = 0;
    let missing = 0;
    for (const r of rows) {
      const v = f(r);
      if (v === null) missing++;
      else total += v;
    }
    return { total, missing };
  };
  const totals: Total[] = [];
  const mix = sum(r => r.subtotalJpy);
  totals.push({ site: null, totalJpy: mix.total, missing: mix.missing });
  for (const site of SITE_IDS) {
    const t = sum(r => (r.sites[site].priceJpy === null ? null : r.sites[site].priceJpy! * r.qty));
    totals.push({ site, totalJpy: t.total, missing: t.missing });
  }
  const complete = totals.filter(t => t.missing === 0).sort((a, b) => a.totalJpy - b.totalJpy);
  return {
    totalCards: rows.reduce((n, r) => n + r.qty, 0),
    lines: rows.length,
    totals,
    best: complete[0] ?? null,
  };
}

export const jpyToVnd = (jpy: number | null, rate: number): number | null =>
  jpy === null || !(rate > 0) ? null : Math.round(jpy * rate);

const csvCell = (v: string | number | null | undefined): string => {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formula injection, then quote.
  const safe = /^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function reportToCsv(rows: readonly ReportRow[], rate: number): string {
  const head = ['Mã card', 'Độ hiếm', 'SL', ...SITE_IDS, 'Rẻ nhất (¥)', 'Trung bình (¥)', 'Thành tiền (¥)', 'Thành tiền (VNĐ)', 'Các bản tìm thấy'];
  const lines = [head.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push([
      r.code, r.want || '(rẻ nhất)', r.qty,
      ...SITE_IDS.map(s => r.sites[s].priceJpy),
      r.cheapestJpy, r.averageJpy, r.subtotalJpy, jpyToVnd(r.subtotalJpy, rate), r.found,
    ].map(csvCell).join(','));
  }
  return lines.join('\r\n');
}

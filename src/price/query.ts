import type { CartItem, FoilMode, PriceRow } from './types';
import { nfkc } from './text';
import { normRarity } from './rarity';

/** '[b][ｼｰｸﾚｯﾄ]' or 'UR' -> (variant, rarity text). A single letter in [] is the printing variant. */
export function splitWant(want: string): { variant: string; rarity: string } {
  const w = nfkc(want);
  let variant = '';
  const parts: string[] = [];
  for (const m of w.matchAll(/\[([^\]]*)\]/g)) {
    const b = m[1].trim();
    if (/^[A-Za-z]$/.test(b)) variant = b.toLowerCase();
    else if (b) parts.push(b);
  }
  const rest = w.replace(/\[[^\]]*\]/g, ' ').trim();
  if (rest) parts.push(rest);
  return { variant, rarity: parts.join(' ').trim() };
}

export interface WantParts {
  variant: string;
  /** true = must be foil, false = must be non-foil, null = no requirement */
  foil: boolean | null;
  /** Rarity words left after removing foil keywords. */
  rest: string;
  /** Canonical rarity code, when recognised. */
  code: string | null;
}

/** Break what the user typed into its parts. 'foil secret' -> {foil:true, rest:'secret', code:'SCR'}. */
export function wantParts(want: string): WantParts {
  const { variant, rarity } = splitWant(want);
  let r = rarity.toLowerCase();
  for (const a of ['không foil', 'khong foil', 'non-foil', 'non foil']) r = r.split(a).join('nonfoil');
  let foil: boolean | null = null;
  const keep: string[] = [];
  for (const w of r.split(/\s+/).filter(Boolean)) {
    if (w === 'foil' || w === 'フォイル') foil = true;
    else if (w === 'nonfoil') foil = false;
    else keep.push(w);
  }
  const rest = keep.join(' ');
  return { variant, foil, rest, code: rest ? normRarity(rest) : null };
}

/** Does a listing satisfy the wanted variant / foil / rarity? */
export function rarityMatch(want: string, row: PriceRow): boolean {
  const { variant, foil, rest, code } = wantParts(want);
  if (variant && row.variant.toLowerCase() !== variant) return false;
  if (foil === true && row.foil !== 'foil') return false;
  if (foil === false && row.foil !== 'nonfoil') return false;
  if (!rest) return true;
  if (code) return normRarity(row.rarity) === code; // recognised: compare canonical codes
  const have = nfkc(row.rarityRaw || row.rarity || '').toLowerCase(); // unknown word: compare raw text
  return have !== '' && have.includes(rest);
}

/** 'QCAC-JP007[b][ｼｰｸﾚｯﾄ]' -> { code: 'QCAC-JP007', extra: '[b][ｼｰｸﾚｯﾄ]' } */
export function splitCodeField(field: string): { code: string; extra: string } {
  const s = field.trim();
  const m = /^([^\s[]+)\s*(.*)$/.exec(s);
  return m ? { code: m[1].toUpperCase(), extra: m[2].trim() } : { code: s.toUpperCase(), extra: '' };
}

export const cartKey = (i: Pick<CartItem, 'code' | 'want'>): string => `${i.code}\u0000${i.want}`;

/** Merge duplicate (code, want) lines, summing quantities and keeping first-seen order. */
export function mergeCart(items: readonly CartItem[]): CartItem[] {
  const map = new Map<string, CartItem>();
  for (const it of items) {
    const k = cartKey(it);
    const have = map.get(k);
    if (have) have.qty += it.qty;
    else map.set(k, { ...it });
  }
  return [...map.values()];
}

/**
 * One card per line (or comma / semicolon separated).
 * Syntax: CODE [rarity] [xQTY]   e.g. `RC04-JP001 UR x2` or `QCAC-JP007[b][ｼｰｸﾚｯﾄ]`
 */
export function parseInput(text: string): CartItem[] {
  const items: CartItem[] = [];
  for (let part of text.split(/[\n,;]+/)) {
    part = part.trim();
    if (!part) continue;
    let qty = 1;
    const m = /\s*[x×*]\s*(\d+)$/i.exec(part);
    if (m) {
      qty = Math.max(parseInt(m[1], 10), 1);
      part = part.slice(0, m.index).trim();
    }
    const { code, extra } = splitCodeField(part);
    if (code) items.push({ code, want: extra, qty });
  }
  return mergeCart(items);
}

/** Cheapest listing that satisfies `want` (or the foil mode when `want` is empty). */
export function pick(rows: readonly PriceRow[], mode: FoilMode, wantText = ''): PriceRow | null {
  let want = wantText;
  if (want) {
    const p = wantParts(want);
    let { variant, rest } = p;
    // The shop does not distinguish [a]/[b] or does not show rarity: drop that condition.
    if (variant && !rows.some(r => r.variant)) variant = '';
    if (rest && !rows.some(r => r.rarity)) rest = '';
    want = [variant ? `[${variant}]` : '', p.foil === true ? 'foil' : p.foil === false ? 'nonfoil' : '', rest]
      .filter(Boolean)
      .join(' ');
  }
  let list = rows;
  if (want) list = rows.filter(r => rarityMatch(want, r));
  else if (mode === 'foilOnly') list = rows.filter(r => r.foil === 'foil');
  else if (mode === 'nonFoilOnly') list = rows.filter(r => r.foil === 'nonfoil');
  let best: PriceRow | null = null;
  for (const r of list) if (!best || r.priceJpy < best.priceJpy) best = r;
  return best;
}

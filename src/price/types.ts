/** Shared types for the price checker (used by both the browser UI and the Node scraper server). */

export const SITE_IDS = ['Yuyutei', 'Bigweb', 'Toretoku'] as const;
export type SiteId = (typeof SITE_IDS)[number];

/** Whether a listing is a foil printing. `unknown` = the page did not reveal its rarity. */
export type Foil = 'foil' | 'nonfoil' | 'unknown';

/** How to treat cart lines that do not specify a rarity / foil themselves. */
export type FoilMode = 'cheapest' | 'foilOnly' | 'nonFoilOnly';

/** One listing found on a shop page. */
export interface PriceRow {
  imageUrl: string;
  name: string;
  /** Canonical rarity code (UR, SCR...) or '' when unknown. */
  rarity: string;
  /** Rarity text exactly as shown on the page. */
  rarityRaw: string;
  /** Printing variant letter ('a', 'b'...) or ''. */
  variant: string;
  foil: Foil;
  priceJpy: number;
  /** Condition label used to pick the row (e.g. 'A', 'プレイ用'), or ''. */
  condition: string;
}

export interface SiteResult {
  url: string;
  rows: PriceRow[];
  error: string | null;
}

export type CodeResults = Record<SiteId, SiteResult>;

/** A line of the shopping list. `want` is free text: '', 'UR', '[b][SCR]', 'foil secret'... */
export interface CartItem {
  code: string;
  want: string;
  qty: number;
}

export interface SavedSet {
  savedAt: string;
  updatedAt: string;
  rate: number;
  mode: FoilMode;
  items: CartItem[];
  results: Record<string, CodeResults>;
  resultsAt: Record<string, string>;
}

export interface SavedSetSummary {
  name: string;
  itemCount: number;
  updatedAt: string;
}

/** Messages streamed (NDJSON) by POST /api/price/lookup. */
export type LookupMessage =
  | { type: 'progress'; done: number; total: number }
  | { type: 'result'; code: string; site: SiteId; result: SiteResult }
  | { type: 'done' };

export const MISSING_SITE_DATA = 'Không có dữ liệu lưu cho site này';

export const emptyResult = (error: string | null = null): SiteResult => ({ url: '', rows: [], error });

import type { Foil } from './types';
import { escapeRegExp, nfkc } from './text';

/**
 * Canonical rarity table. Every spelling a shop (or the user) may use — English, Japanese,
 * half-width katakana, abbreviations — maps to one canonical code.
 *  strong: specific enough to recognise inside free page text
 *  weak:   short/generic words (n, r, ultra...) — only used for typed input or inside [..] brackets
 */
export interface RarityDef {
  code: string;
  label: string;
  strong: readonly string[];
  weak: readonly string[];
}

export const RARITIES: readonly RarityDef[] = [
  { code: 'N', label: 'Normal', strong: ['ノーマル'], weak: ['n', 'normal', 'normal rare'] },
  { code: 'NPR', label: 'Normal Parallel Rare', strong: ['npr', 'ノーマルパラレル', 'normal parallel rare', 'normal parallel'], weak: [] },
  { code: 'R', label: 'Rare', strong: [], weak: ['r', 'rare', 'レア'] },
  { code: 'SR', label: 'Super Rare', strong: ['sr', 'スーパーレア', 'super rare'], weak: ['スーパー', 'super'] },
  { code: 'UR', label: 'Ultra Rare', strong: ['ur', 'ウルトラレア', 'ultra rare'], weak: ['ウルトラ', 'ultra'] },
  { code: 'UL', label: 'Ultimate Rare (レリーフ)', strong: ['ul', 'アルティメットレア', 'レリーフ', 'ultimate rare'], weak: ['アルティメット', 'ultimate', 'relief'] },
  { code: 'HR', label: 'Holographic Rare', strong: ['hr', 'ホログラフィックレア', 'holographic rare'], weak: ['ホログラフィック', 'holographic'] },
  { code: 'GR', label: 'Gold Rare', strong: ['gr', 'ゴールドレア', 'gold rare'], weak: ['ゴールド', 'gold'] },
  { code: 'PGR', label: 'Premium Gold Rare', strong: ['pgr', 'プレミアムゴールドレア', 'premium gold rare'], weak: ['プレミアムゴールド', 'premium gold'] },
  { code: 'SCR', label: 'Secret Rare', strong: ['scr', 'シークレットレア', 'secret rare'], weak: ['シークレット', 'secret', 'sec'] },
  {
    code: 'PSE', label: 'Prismatic Secret Rare',
    strong: ['pse', 'pscr', 'プリズマティックシークレットレア', 'prismatic secret rare'],
    weak: ['プリズマティックシークレット', 'プリズマティック', 'prismatic secret', 'prismatic'],
  },
  {
    code: 'QCSE', label: 'Quarter Century Secret Rare',
    strong: ['qcse', 'qcsr', 'クォーターセンチュリーシークレットレア', 'quarter century secret rare'],
    weak: ['クォーターセンチュリーシークレット', 'クォーターセンチュリー', 'quarter century secret', 'quarter century', 'qc'],
  },
  { code: '20SE', label: '20th Secret Rare', strong: ['20se', '20thシークレットレア', '20th secret rare'], weak: ['20thシークレット', '20th secret'] },
  { code: '25SE', label: '25th Secret Rare', strong: ['25se', '25thシークレットレア', '25th secret rare'], weak: ['25thシークレット', '25th secret'] },
  { code: 'KC', label: 'KC Rare', strong: ['kc', 'kcレア', 'kc rare'], weak: [] },
  { code: 'PR', label: 'Parallel Rare', strong: ['pr', 'パラレルレア', 'parallel rare'], weak: ['パラレル', 'parallel'] },
  { code: 'CR', label: "Collector's Rare", strong: ['cr', 'コレクターズレア', "collector's rare"], weak: ['コレクターズ', 'collectors', 'collector'] },
  { code: 'SPR', label: 'Super Parallel Rare', strong: ['spr', 'スーパーパラレルレア', 'スーパーパラレル', 'super parallel rare', 'super parallel'], weak: [] },
  { code: 'UPR', label: 'Ultra Parallel Rare', strong: ['upr', 'ウルトラパラレルレア', 'ウルトラパラレル', 'ultra parallel rare', 'ultra parallel'], weak: [] },
  { code: 'EXSE', label: 'Extra Secret Rare', strong: ['exse', 'エクストラシークレットレア', 'エクストラシークレット', 'extra secret rare', 'extra secret'], weak: [] },
  { code: 'GSE', label: 'Gold Secret Rare', strong: ['gse', 'ゴールドシークレットレア', 'ゴールドシークレット', 'gold secret rare', 'gold secret'], weak: [] },
  { code: 'GMR', label: 'Grandmaster Rare', strong: ['gmr', 'グランドマスターレア', 'グランドマスター', 'grandmaster rare', 'grandmaster'], weak: [] },
  { code: 'MR', label: 'Millennium Rare', strong: ['mr', 'ミレニアムレア', 'millennium rare'], weak: ['ミレニアム', 'millennium'] },
];

export const RARITY_LABELS: ReadonlyMap<string, string> = new Map(RARITIES.map(r => [r.code, r.label]));

const ALIAS = new Map<string, string>();
const strongAliases = new Set<string>();
for (const r of RARITIES) {
  for (const a of [...r.strong, ...r.weak]) ALIAS.set(nfkc(a).toLowerCase(), r.code);
  for (const a of r.strong) strongAliases.add(nfkc(a).toLowerCase());
}

/** ASCII aliases must not be glued to other letters/digits ('ur' must not match inside 'pure'). */
const aliasPattern = (a: string): string =>
  /^[\x00-\x7f]*$/.test(a) ? `(?<![a-z0-9])${escapeRegExp(a)}(?![a-z0-9])` : escapeRegExp(a);

const DETECT_RE = new RegExp(
  [...strongAliases].sort((a, b) => b.length - a.length).map(aliasPattern).join('|'),
  'i',
);

export const foilOf = (rarityCode: string): Foil => (rarityCode === 'N' ? 'nonfoil' : 'foil');

/** Any spelling -> canonical code (UR, SCR...). Unrecognised -> null. */
export function normRarity(text: unknown): string | null {
  const t = nfkc(text).trim().toLowerCase();
  if (!t) return null;
  const direct = ALIAS.get(t);
  if (direct) return direct;
  const m = DETECT_RE.exec(t);
  return m ? (ALIAS.get(m[0].toLowerCase()) ?? null) : null;
}

/** From 'QCAC-JP007[b][ｼｰｸﾚｯﾄ]' extract the variant letter ('b') and the original rarity text. */
export function bracketInfo(text: string): { variant: string; rarity: string } {
  let variant = '';
  let rarity = '';
  for (const m of nfkc(text).matchAll(/\[([^\]]*)\]/g)) {
    const b = m[1].trim();
    if (/^[A-Za-z]$/.test(b)) variant = b.toLowerCase();
    else if (b && !rarity && normRarity(b)) rarity = b;
  }
  return { variant, rarity };
}

export interface RarityGuess {
  code: string;
  foil: Foil;
  raw: string;
}

const NONE: RarityGuess = { code: '', foil: 'unknown', raw: '' };

/** Find a strong rarity name anywhere in free text. */
export function detectRarity(text: string): RarityGuess {
  const m = DETECT_RE.exec(nfkc(text).toLowerCase());
  if (!m) return NONE;
  const code = ALIAS.get(m[0].toLowerCase()) ?? '';
  return { code, foil: foilOf(code), raw: m[0] };
}

/** A SHORT standalone piece of text (badge / label) -> canonical code. Too long or unknown -> null. */
export function exactRarity(text: string): string | null {
  const t = nfkc(text).trim();
  if (!t || t.length > 30) return null;
  const tl = t.toLowerCase();
  const direct = ALIAS.get(tl);
  if (direct) return direct;
  const m = DETECT_RE.exec(tl);
  return m ? (ALIAS.get(m[0].toLowerCase()) ?? null) : null;
}

/** Canonical code when recognised, otherwise the normalised text itself. */
export const canon = (x: string): string => normRarity(x) ?? nfkc(x).trim().toLowerCase();

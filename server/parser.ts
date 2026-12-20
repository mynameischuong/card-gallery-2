import { parseDocument } from 'htmlparser2';
import { isTag, isText, type AnyNode, type Document, type Element, type Text } from 'domhandler';
import type { PriceRow } from '../src/price/types';
import { nfkc, squash } from '../src/price/text';
import { bracketInfo, detectRarity, exactRarity, foilOf, normRarity } from '../src/price/rarity';
import type { Label } from './sites';

type Container = Element | Document;
const SKIP_TAGS = new Set(['script', 'style', 'template']);

const PRICE_RE = /([\d,]{2,})\s*円|¥\s*([\d,]{2,})/;

const toInt = (m: RegExpExecArray): number => parseInt((m[1] ?? m[2]).replaceAll(',', ''), 10);

// ---------- tiny DOM helpers (BeautifulSoup-like) ----------

const isContainer = (n: AnyNode | null): n is Container => !!n && (n.type === 'root' || isTag(n));

/** Text nodes below `root` in document order, ignoring script/style/template content. */
function* textNodes(root: Container): Generator<Text> {
  for (const child of root.children) {
    if (isText(child)) yield child;
    else if (isTag(child) && !SKIP_TAGS.has(child.name)) yield* textNodes(child);
  }
}

/** Tags below `root` in document order. */
function* descendants(root: Container): Generator<Element> {
  for (const child of root.children) {
    if (isTag(child)) {
      yield child;
      if (!SKIP_TAGS.has(child.name)) yield* descendants(child);
    }
  }
}

/** Like BeautifulSoup get_text(" ", strip=True). */
function textOf(root: Container): string {
  const parts: string[] = [];
  for (const t of textNodes(root)) {
    const s = t.data.trim();
    if (s) parts.push(s);
  }
  return parts.join(' ');
}

const parentOf = (n: AnyNode): Container | null => (n.parent as Container | null) ?? null;

/** Does `text` carry the label? Regex labels must match one whole text piece; strings match as substring. */
const matcher = (pat: Label) => (text: string): boolean =>
  !!text && (pat instanceof RegExp ? pat.test(nfkc(text).trim()) : nfkc(text).includes(pat));

function hasLabel(node: Container, pat: Label): boolean {
  const ok = matcher(pat);
  for (const t of textNodes(node)) if (ok(t.data)) return true;
  return false;
}

/**
 * The price on the same line as a `prefer` label: climb from the label text up to the first element that
 * contains a price; stop if the climb mixes in a line with an `avoid` label (e.g. '特価' or grade B).
 */
function priceForLabel(container: Container, prefer: Label, avoid: readonly Label[]): number | null {
  const ok = matcher(prefer);
  for (const t of textNodes(container)) {
    if (!ok(t.data)) continue;
    let node = parentOf(t);
    while (node) {
      if (avoid.some(a => hasLabel(node!, a))) break;
      const m = PRICE_RE.exec(nfkc(textOf(node)));
      if (m) return toInt(m);
      if (node === container) break;
      node = parentOf(node);
    }
  }
  return null;
}

interface RarityHit {
  code: string;
  foil: PriceRow['foil'];
  raw: string;
}

/**
 * Rarity of one listing block, trying in turn:
 *  1) a short standalone text in the block (badge "SCR", label "シークレット")
 *  2) a full rarity name anywhere in the block text
 *  3) a group heading just before the block (pages grouped by rarity)
 */
function detectRarityBlock(block: Container, text: string, codeNorm: string): RarityHit {
  for (const t of textNodes(block)) {
    if (nfkc(t.data).toLowerCase().replaceAll(' ', '').includes(codeNorm)) continue;
    const c = exactRarity(t.data);
    if (c) return { code: c, foil: foilOf(c), raw: t.data.trim() };
  }
  const g = detectRarity(text);
  if (g.code) return g;
  let node: AnyNode | null = block;
  for (let i = 0; i < 8 && node; i++) {
    const sibs: AnyNode[] = [];
    for (let s = node.prev; s && sibs.length < 8; s = s.prev) sibs.push(s);
    for (const sib of sibs) {
      if (!isTag(sib)) continue;
      const t = nfkc(textOf(sib));
      if (t && t.length <= 40 && !PRICE_RE.test(t) && !squash(t).includes(codeNorm)) {
        const c = exactRarity(t);
        if (c) return { code: c, foil: foilOf(c), raw: t };
      }
    }
    node = parentOf(node);
  }
  return { code: '', foil: 'unknown', raw: '' };
}

const absolute = (src: string, base: string): string => {
  if (!base) return src;
  try {
    return new URL(src, base).href;
  } catch {
    return '';
  }
};

export interface ParseOptions {
  prefer?: Label;
  avoid?: readonly Label[];
  label?: string;
}

/**
 * Find blocks that contain the card code, then read name + yen price inside each block.
 * `prefer` / `avoid` select the condition line to price (see SiteConfig).
 */
export function parsePrices(html: string, code: string, baseUrl = '', opts: ParseOptions = {}): PriceRow[] {
  const prefer: Label | undefined = typeof opts.prefer === 'string' ? nfkc(opts.prefer) : opts.prefer;
  const avoid: Label[] = (opts.avoid ?? []).map(a => (typeof a === 'string' ? nfkc(a) : a));
  const label = opts.label ?? (typeof prefer === 'string' ? prefer : '');
  const doc = parseDocument(html);
  const codeNorm = squash(nfkc(code));
  const results: PriceRow[] = [];
  const seen = new Set<string>();

  for (const node of textNodes(doc)) {
    if (!squash(nfkc(node.data)).includes(codeNorm)) continue;
    const { variant, rarity: bracketRarity } = bracketInfo(node.data);
    let block = parentOf(node);
    for (let depth = 0; depth < 7 && block; depth++) {
      const text = textOf(block);
      const m = PRICE_RE.exec(text);
      if (!m) {
        block = parentOf(block);
        continue;
      }
      let price = toInt(m);
      let cond = '';
      if (prefer) {
        let cont: Container = block;
        const baseCount = squash(nfkc(text)).split(codeNorm).length - 1;
        if (!hasLabel(block, prefer)) {
          // label sits in a parent block -> climb (but never into another card)
          let up: Container | null = block;
          for (let u = 0; u < 6; u++) {
            up = parentOf(up!);
            if (!up) break;
            if (squash(nfkc(textOf(up))).split(codeNorm).length - 1 > baseCount) break;
            if (hasLabel(up, prefer)) {
              cont = up;
              break;
            }
          }
        }
        const p2 = priceForLabel(cont, prefer, avoid);
        if (p2 !== null) {
          price = p2;
          cond = label;
        } else if (avoid.some(a => hasLabel(cont, a))) {
          break; // only the unwanted line (特価 / grade B) exists -> skip this card
        }
      }
      let name = '';
      for (const el of descendants(block)) {
        if (!['h4', 'h3', 'h2', 'a', 'span', 'p'].includes(el.name)) continue;
        const t = textOf(el);
        if (t && !squash(nfkc(t)).includes(codeNorm) && !PRICE_RE.test(t) && t.length > 1) {
          name = t;
          break;
        }
      }
      let imageUrl = '';
      for (const el of descendants(block)) {
        if (el.name !== 'img') continue;
        const src = el.attribs['data-src'] || el.attribs['data-original'] || el.attribs.src || '';
        if (src && !src.startsWith('data:')) imageUrl = absolute(src, baseUrl);
        break;
      }
      let rarity: string;
      let raw: string;
      let foil: PriceRow['foil'];
      if (bracketRarity) {
        rarity = normRarity(bracketRarity) ?? '';
        raw = bracketRarity;
        foil = rarity === 'N' ? 'nonfoil' : 'foil';
      } else {
        const g = detectRarityBlock(block, text, codeNorm);
        rarity = g.code;
        raw = g.raw;
        foil = g.foil;
      }
      const key = `${name}|${price}|${rarity}|${variant}`;
      if (!seen.has(key)) {
        seen.add(key);
        results.push({
          imageUrl, name: name || '(không rõ)', rarity, rarityRaw: raw, variant, foil, priceJpy: price, condition: cond,
        });
      }
      break;
    }
  }
  return results;
}

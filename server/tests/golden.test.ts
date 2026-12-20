/**
 * Golden tests: the expected values were produced by the ORIGINAL Python app (app.py) on the same inputs,
 * so a pass means the TypeScript port behaves identically.  Run: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parsePrices } from '../parser';
import { SITES } from '../sites';
import { normRarity } from '../../src/price/rarity';
import { parseInput, pick, splitCodeField, wantParts } from '../../src/price/query';
import type { FoilMode, PriceRow } from '../../src/price/types';

const g = JSON.parse(readFileSync(path.join(import.meta.dirname, 'golden.json'), 'utf8'));

test('parsePrices matches the Python parser on generated pages', () => {
  let n = 0;
  for (const c of g.parse as Array<{ site: keyof typeof SITES; html: string; code: string; base: string; out: PriceRow[] }>) {
    const cfg = SITES[c.site];
    const got = parsePrices(c.html, c.code, c.base, { prefer: cfg.prefer, avoid: cfg.avoid, label: cfg.label });
    assert.deepEqual(got, c.out, `case ${n} (${c.site})\n${c.html}`);
    n++;
  }
  assert.ok(n >= 150);
});

test('normRarity', () => {
  for (const [text, want] of g.norm as Array<[string, string | null]>) assert.equal(normRarity(text), want, JSON.stringify(text));
});

test('wantParts', () => {
  for (const [text, [variant, foil, rest, code]] of g.wp as Array<[string, [string, boolean | null, string, string | null]]>) {
    assert.deepEqual(wantParts(text), { variant, foil, rest, code }, JSON.stringify(text));
  }
});

test('parseInput', () => {
  for (const [text, want] of g.pi as Array<[string, Array<[string, string, number]>]>) {
    assert.deepEqual(parseInput(text).map(i => [i.code, i.want, i.qty]), want, JSON.stringify(text));
  }
});

test('splitCodeField', () => {
  for (const [text, [code, extra]] of g.sc as Array<[string, [string, string]]>) {
    assert.deepEqual(splitCodeField(text), { code, extra }, JSON.stringify(text));
  }
});

test('pick', () => {
  for (const c of g.picks as Array<{ rows: PriceRow[]; mode: FoilMode; want: string; out: PriceRow | null }>) {
    assert.deepEqual(pick(c.rows, c.mode, c.want), c.out, JSON.stringify(c));
  }
});

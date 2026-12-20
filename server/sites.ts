import type { SiteId } from '../src/price/types';

/** Rank label of Toretoku ('A', '状態A', 'ランク A', '[A]', 'A（在庫3）'...). */
export const rankRe = (letter: string): RegExp =>
  new RegExp(
    `^[\\[\\(（［【]?\\s*(?:状態|ランク|[rR][aA][nN][kK]|品質)?\\s*[:：]?\\s*${letter}\\s*[\\]\\)）］】]?(?:\\s*[（(].*[）)])?$`,
  );

/** A label is plain text (substring match) or a RegExp (must match a whole text node). */
export type Label = string | RegExp;

export interface SiteConfig {
  /** `{code}` is replaced by the URL-encoded card code. */
  url: string;
  /** true = page needs JavaScript, so a headless browser is used when plain HTTP finds nothing. */
  js: boolean;
  /** Only take the price on the line carrying this label (e.g. 'プレイ用' or rank A). */
  prefer?: Label;
  /** Ignore lines carrying these labels (e.g. '特価', rank B). */
  avoid?: Label[];
  /** Condition shown in the result. */
  label?: string;
}

export const SITES: Record<SiteId, SiteConfig> = {
  Yuyutei: {
    url: 'https://yuyu-tei.jp/sell/ygo/s/search?search_word={code}',
    js: false,
  },
  Bigweb: {
    url: 'https://bigweb.co.jp/ja/products/yugioh/list?name={code}',
    js: true,
    // Bigweb lists several prices per card by condition: keep "プレイ用", skip "特価[傷含む]" (scratched).
    prefer: 'プレイ用',
    avoid: ['特価'],
  },
  Toretoku: {
    url:
      'https://www.toretoku.jp/item?kw={code}&sortIndex=&number=&genre=1&stock=1&priceFrom=&priceTo=' +
      '&selectRank1=&selectLanguage1=&selectRank5=&selectLanguage5=&selectRank2=&selectLanguage2=' +
      '&selectRank3=&selectLanguage3=&selectRank8=&selectLanguage8=&selectRank6=&selectLanguage6=' +
      '&selectRank9=&selectLanguage9=&selectRank4=&selectLanguage4=&1st1=&1st5=&1st2=&1st3=&1st8=' +
      '&1st6=&1st9=&1st4=&discount=&selectError2=&selectFoil2=',
    js: true,
    // Toretoku grades condition A / B per card: keep grade A, skip grade B.
    prefer: rankRe('A'),
    avoid: [rankRe('B')],
    label: 'A',
  },
};

export const HTTP_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Accept-Language': 'ja,en;q=0.8',
};

/** Unicode normalisation: half-width katakana -> full-width, full-width ASCII -> plain. */
export const nfkc = (s: unknown): string => (s == null ? '' : String(s)).normalize('NFKC');

/** Lower-case and drop ASCII spaces; used to look for a card code inside noisy page text. */
export const squash = (s: string): string => s.toLowerCase().split(' ').join('');

export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

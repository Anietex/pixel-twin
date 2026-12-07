import type { ScreenInfo } from '@pixel-twin/shared';

/** Words that say nothing about which screen is meant. */
const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'build', 'by', 'can', 'design', 'figma', 'for', 'frame', 'from', 'has', 'have',
  'in', 'into', 'is', 'it', 'its', 'my', 'of', 'on', 'or', 'our', 'page', 'screen', 'section', 'should', 'that', 'the',
  'this', 'to', 'we', 'will', 'with', 'you', 'your',
]);
/** At most this many words of a query are used. */
export const MAX_QUERY_WORDS = 40;
/** Layers narrower than this (px) are buttons, icons and cards, not screens. */
export const MIN_SCREEN_WIDTH = 240;

/** Where a word matched, and how much a match there counts. */
const WEIGHTS = { name: 3, parts: 2, page: 2, text: 1, size: 1 } as const;
export type MatchPlace = keyof typeof WEIGHTS;

export interface ScreenMatch {
  screen: ScreenInfo;
  score: number;
  /** The query words that matched, by the place they matched best. */
  matched: Partial<Record<MatchPlace, string[]>>;
}

/** Lower case, without accents, split on anything that is not a letter or digit. */
function splitWords(text: string): string[] {
  return text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** A word without its common endings, so "pricing" and "price", or "plans" and "plan", meet. */
function stem(word: string): string {
  for (const end of ['ing', 'ed', 'es', 's', 'e']) {
    if (word.endsWith(end) && word.length - end.length >= 3) return word.slice(0, -end.length);
  }
  return word;
}

/** True when two stems are the same word: equal, or the shorter (4 letters or more) starts the longer. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.startsWith(short);
}

/** The words of a query worth searching for, at most MAX_QUERY_WORDS, each once. */
export function queryWords(query: string): string[] {
  const words = splitWords(query).filter((w) => w.length > 1 && !STOP_WORDS.has(w));
  return [...new Set(words)].slice(0, MAX_QUERY_WORDS);
}

/** Words that describe a screen's width, so "mobile" or "desktop" in a query finds the right one. */
function sizeWords(width: number): string[] {
  if (width <= 480) return ['mobile', 'phone'];
  if (width < 1024) return ['tablet'];
  return ['desktop'];
}

/**
 * Ranks the visible screens by how well they match the query words. A word counts once, at the best place
 * it matched: the screen's own name or its Figma section (3), its parts' names or its page's name (2), or its
 * words or its width (1). Screens that match nothing but their width are left out. Ties keep the file's order.
 */
export function rankScreens(screens: ScreenInfo[], words: string[], limit: number): ScreenMatch[] {
  const wanted = words.map((w) => ({ word: w, stem: stem(w) }));
  const matches: ScreenMatch[] = [];
  for (const screen of screens) {
    if (!screen.visible || screen.width < MIN_SCREEN_WIDTH) continue;
    const places: [MatchPlace, string[]][] = [
      ['name', [screen.name, screen.sectionName ?? ''].flatMap(splitWords).map(stem)],
      ['parts', screen.parts.flatMap(splitWords).map(stem)],
      ['page', splitWords(screen.pageName).map(stem)],
      ['text', screen.texts.flatMap(splitWords).map(stem)],
      ['size', sizeWords(screen.width).map(stem)],
    ];
    const matched: ScreenMatch['matched'] = {};
    let score = 0;
    for (const { word, stem: s } of wanted) {
      let best: MatchPlace | null = null;
      for (const [place, stems] of places) {
        if (stems.some((t) => sameWord(s, t)) && (best === null || WEIGHTS[place] > WEIGHTS[best])) best = place;
      }
      if (best === null) continue;
      score += WEIGHTS[best];
      (matched[best] ??= []).push(word);
    }
    if (Object.keys(matched).some((p) => p !== 'size')) matches.push({ screen, score, matched });
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}

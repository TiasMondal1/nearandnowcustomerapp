// Category tile tints + fallback glyphs (owner: W1-config-tokens; CONTRACTS §1.3).
// THE one sanctioned home for category tint data (W3 F11 — lead decision, final). Pure data:
// the 8 washes below live here rather than in `C` because they sit behind category art, never
// on UI chrome, and nothing else may declare a category tint literal — Home's shop-by-category
// grid and app/(tabs)/categories.tsx (which inlined these as CAT_TINTS / FALLBACK_ICONS until
// 2026-10-03) read `categoryTint()` / `categoryFallbackIcon()`. No `C` token maps onto these
// pastels today; if one is ever added, reference it from here instead of duplicating the hex.
//
// TYPE-ONLY import on purpose: a value import of the components/ui barrel from
// constants/ would evaluate every primitive at constants load and create a cycle.
import type { IconName } from '../components/ui/types';

/** Warm tile washes that sit on the cream ground, one per category index, cycled with `% 8`. These are the only
 *  colour literals outside constants/colors.ts: they are tints behind category art,
 *  never UI chrome, so they stay out of `C` (the W3 hex audit covers app/ + components/). */
export const CATEGORY_TINTS = [
  '#E6F2E4', // sage
  '#FFF1CC', // butter
  '#FDE8D8', // peach
  '#FBE3DC', // rose cream
  '#F1E7D8', // sand
  '#EAF0D6', // olive mist
  '#FCDFC6', // apricot
  '#F6EBCF', // wheat
] as const;

/** `index % length`, hardened: negatives/floats/NaN wrap or fall back to 0 instead of
 *  indexing `undefined` (list indices are always non-negative ints, so this never changes
 *  the mapping for real callers). */
function wrapIndex(index: number, length: number): number {
  return Number.isFinite(index) ? Math.abs(Math.trunc(index)) % length : 0;
}

/** CATEGORY_TINTS[index % 8]. */
export function categoryTint(index: number): string {
  return CATEGORY_TINTS[wrapIndex(index, CATEGORY_TINTS.length)];
}

/** Fallback glyphs when a category row has no icon — the 8 from
 *  app/(tabs)/home.tsx FALLBACK_ICONS, verbatim and in order. */
export const CATEGORY_FALLBACK_ICONS: readonly IconName[] = [
  'apple',
  'leaf',
  'cow',
  'cookie',
  'cup',
  'sack',
  'food-apple-outline',
  'basket-outline',
];

/** CATEGORY_FALLBACK_ICONS[index % 8] — picked by list INDEX, never by `name.length`
 *  (MAP K25: length-based picks gave two neighbouring categories the same glyph). */
export function categoryFallbackIcon(index: number): IconName {
  return CATEGORY_FALLBACK_ICONS[wrapIndex(index, CATEGORY_FALLBACK_ICONS.length)];
}

/** First match wins, so the narrower words come before the broader ones ("baby food" before "food"). */
const ICON_BY_WORD: readonly (readonly [RegExp, IconName])[] = [
  [/baby|mom\b/, 'baby-bottle-outline'],
  [/pet\b|dog|cat food/, 'paw'],
  [/pharma|medic|health|wellness|adult care/, 'medical-bag'],
  [/electronic|electric|battery/, 'power-plug-outline'],
  [/car\b|bike/, 'car-outline'],
  [/sport|fitness/, 'dumbbell'],
  [/festive|occasion|pooja|puja/, 'hands-pray'],
  [/party|gift/, 'party-popper'],
  [/station|school|office cream/, 'notebook-outline'],
  [/laundry|detergent/, 'washing-machine'],
  [/clean|toilet|bathroom|dishwash|disinfect|household/, 'spray-bottle'],
  [/freshener|perfume|fragrance/, 'flower-outline'],
  [/soap|body|bath|personal|feminine|skin|hair|beauty/, 'lotion-outline'],
  [/home/, 'home-outline'],
  [/egg/, 'egg-outline'],
  [/dry fruit|nuts/, 'peanut-outline'],
  [/fruit/, 'food-apple-outline'],
  [/vegetable/, 'carrot'],
  [/dairy|milk/, 'cow'],
  [/frozen|ice cream/, 'snowflake'],
  [/fish|seafood/, 'fish'],
  [/meat|chicken/, 'food-drumstick-outline'],
  [/tea|coffee/, 'coffee-outline'],
  [/drink|beverage|juice|soda/, 'bottle-soda-outline'],
  [/chocolate|cand|sweet/, 'candy-outline'],
  [/biscuit|cookie|snack/, 'cookie-outline'],
  [/bakery|bread/, 'bread-slice-outline'],
  [/baking|mix/, 'bowl-mix-outline'],
  [/pasta|noodle/, 'noodles'],
  [/rice|atta|dal\b|flour/, 'rice'],
  [/cereal|breakfast/, 'barley'],
  [/spice|masala/, 'chili-mild'],
  [/salt|sugar/, 'shaker-outline'],
  [/ketchup|sauce/, 'bottle-tonic-outline'],
  [/oil|ghee/, 'oil'],
  [/grocer|staple/, 'basket-outline'],
];

/** The glyph for a category (or a product with no photo), by its name; by index when no word is known. */
export function categoryIcon(name: string | null | undefined, index?: number): IconName {
  const words = (name ?? '').toLowerCase();
  for (const [pattern, icon] of ICON_BY_WORD) if (pattern.test(words)) return icon;
  return index == null ? 'basket-outline' : categoryFallbackIcon(index);
}

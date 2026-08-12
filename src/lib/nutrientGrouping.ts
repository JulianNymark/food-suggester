// Canonical grouping + sort order for nutrient lists. Nutrients that
// "belong together" (fat and its saturated/mono/poly/trans/cholesterol
// breakdown) get clustered under one heading instead of being scattered
// alphabetically inside the generic "other" category.

export type NutrientLike = {
  slug: string;
  name: string;
  category: string | null;
};

export type NutrientGroup = "macro" | "fat" | "vitamin" | "mineral" | "other";

// Canonical order + parent/child for the macronutrient group. Without
// this, macros sort alphabetically ("Added sugars", "Carbohydrate",
// "Energy", "Fiber", "Protein", "Sugars") which buries the headline
// numbers and gives added_sugars the same visual weight as carbohydrate.
// The tree reflects how the nutrients actually compose: carbohydrate is
// the parent of fiber + sugars; sugars is the parent of added_sugars (a
// USDA/DV subdivision). Starch isn't tracked separately — it's the
// remainder of carbohydrate minus fiber and sugars.
const MACRO_RANK: Record<string, number> = {
  energy: 0,
  carbohydrate: 1,
  added_sugars: 2,
  fiber: 3,
  protein: 4,
};

const MACRO_PARENT: Record<string, string> = {
  added_sugars: "carbohydrate",
};

export function macroParent(slug: string): string | null {
  return MACRO_PARENT[slug] ?? null;
}

export function macroRank(slug: string): number {
  return MACRO_RANK[slug] ?? 99;
}

// Returns the list of top-level macros (those with no parent in the
// tree), in canonical order. Each may have children reachable via
// macroParent.
export function macroRoots<T extends NutrientLike>(items: T[]): T[] {
  return items
    .filter((n) => !macroParent(n.slug))
    .sort((a, b) => macroRank(a.slug) - macroRank(b.slug));
}

// Children of a given parent slug, in canonical order.
export function macroChildren<T extends NutrientLike>(
  items: T[],
  parentSlug: string,
): T[] {
  return items
    .filter((n) => macroParent(n.slug) === parentSlug)
    .sort((a, b) => macroRank(a.slug) - macroRank(b.slug));
}

const FAT_FAMILY_RE = /\bfat\b|\bcholesterol\b/i;

const FAT_RANK: [RegExp, number][] = [
  [/^total fat$/i, 0],
  [/^saturated fat/i, 1],
  [/^monounsaturated fat/i, 2],
  [/^polyunsaturated fat/i, 3],
  [/^trans fat/i, 4],
  [/^cholesterol$/i, 5],
];

function fatRank(name: string): number {
  for (const [re, rank] of FAT_RANK) if (re.test(name)) return rank;
  return 6; // unrecognized fat-family member — still grouped, sorted last
}

// The 6 "headline" fat-family lines (exact name match) vs. every individual
// fatty acid breakdown (e.g. "Saturated fat 16:0 (palmitic acid)"). Used to
// show the headline lines inline and tuck the individual acids behind a
// details/summary — most of them have no established RDI of their own (only
// the family total does), so a flat list is mostly "unknown" noise.
const FAT_TOTAL_RE =
  /^(total fat|saturated fat|monounsaturated fat|polyunsaturated fat|trans fat|cholesterol)$/i;

export function isFatTotalLine(name: string): boolean {
  return FAT_TOTAL_RE.test(name.trim());
}

export function nutrientGroup(n: NutrientLike): NutrientGroup {
  // Macro-tree membership is slug-driven (MACRO_RANK), not category-driven —
  // "sugars" (total) is category='other' in the DB because it has no RDI,
  // but it's still a child of carbohydrate in the display hierarchy and
  // must group with the macros, not get buried in "other".
  if (MACRO_RANK[n.slug] != null) return "macro";
  if (n.category === "macro") return "macro";
  if (FAT_FAMILY_RE.test(n.name)) return "fat";
  if (n.category === "vitamin") return "vitamin";
  if (n.category === "mineral") return "mineral";
  return "other";
}

export const GROUP_ORDER: NutrientGroup[] = ["macro", "fat", "vitamin", "mineral", "other"];

export const GROUP_LABEL: Record<NutrientGroup, string> = {
  macro: "Macronutrients",
  fat: "Fat breakdown",
  vitamin: "Vitamins",
  mineral: "Minerals",
  other: "Other",
};

export function sortNutrients<T extends NutrientLike>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const ga = nutrientGroup(a);
    const gb = nutrientGroup(b);
    if (ga !== gb) return GROUP_ORDER.indexOf(ga) - GROUP_ORDER.indexOf(gb);
    if (ga === "macro") {
      const ra = macroRank(a.slug);
      const rb = macroRank(b.slug);
      if (ra !== rb) return ra - rb;
    }
    if (ga === "fat") {
      const ra = fatRank(a.name);
      const rb = fatRank(b.name);
      if (ra !== rb) return ra - rb;
    }
    return a.name.localeCompare(b.name);
  });
}

// Groups items (already sorted or not) into an ordered Map, skipping empty
// groups. Iteration order follows GROUP_ORDER.
export function groupNutrients<T extends NutrientLike>(items: T[]): Map<NutrientGroup, T[]> {
  const sorted = sortNutrients(items);
  const map = new Map<NutrientGroup, T[]>();
  for (const item of sorted) {
    const g = nutrientGroup(item);
    const list = map.get(g);
    if (list) list.push(item);
    else map.set(g, [item]);
  }
  // Re-order the map per GROUP_ORDER (insertion order otherwise follows
  // first-seen, which already matches since `sorted` is group-ordered — this
  // just guards against an unexpected group appearing first).
  const ordered = new Map<NutrientGroup, T[]>();
  for (const g of GROUP_ORDER) {
    const list = map.get(g);
    if (list?.length) ordered.set(g, list);
  }
  return ordered;
}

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

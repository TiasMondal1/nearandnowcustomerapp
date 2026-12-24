// CategoryTileGrid — Home's "Shop by category" 4-column tile grid (CONTRACTS §4.18 · design/blinkit-parity §2.3 /
// BP-09). Capped at 7 + an "All categories" tile (two full rows) so the first product rail stays within the first screen
// (speed-and-ease #17); the screen lifts the cap under `Dev_Home_inhibit_TileCap` by passing `capped={false}`.
// Every tile press is navigation and therefore silent (CONTRACTS §8). Tile handlers are stable per category id,
// so a Home re-render never re-renders a tile (MAP P13). No SoftPanel / doodles — the pastel tiles zone themselves.
import { MaterialCommunityIcons } from "@expo/vector-icons";
import React, { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import { C } from "../../constants/colors";
import { fontFamily, layout, motion, radius } from "../../constants/ui";
import type { Category } from "../../lib/categoryService";
import { SectionHeader } from "../cards";
import { CategoryArt, PressableScale } from "../ui";

export type CategoryTileGridProps = {
  /** Categories that have products nearby, in display order. */
  categories: Category[];
  /** Optional product count per category id — read into the tile's accessibility label ("Dairy, 24 products"). */
  counts?: Record<string, number>;
  /** true: first 7 + the "All categories" tile · false (`Dev_Home_inhibit_TileCap`): every category, no extra tile. */
  capped: boolean;
  /** Tile press (navigation — the screen pushes `/category/${slug}`). Keep it stable (`useCallback`). */
  onSelect: (category: Category) => void;
  /** "All categories" tile press (the screen pushes `/(tabs)/categories`). */
  onSeeAll: () => void;
  /** Root testID; tiles get `${testID}-${category.id}`, the extra tile `${testID}-all`. */
  testID?: string;
};

/** Tiles shown while `capped`; the "All categories" tile completes the second row of four. */
const TILE_CAP = 7;
const TILE_GLYPH = 30;

// ─── Stable per-tile handlers ─────────────────────────────────────────────────
// Module-level by design (card spec): one closure per category id, rebuilt only when `onSelect` changes identity, so
// a Home re-render hands every memoised tile the very same `onPress` (no inline arrows). Each closure resolves the
// LATEST Category object for its id at press time — a catalog refresh may replace the object but never the id.

let boundSelect: ((category: Category) => void) | null = null;
const latestById = new Map<string, Category>();
const handlerById = new Map<string, () => void>();

function tileHandlers(categories: Category[], onSelect: (category: Category) => void): (() => void)[] {
  if (boundSelect !== onSelect) {
    boundSelect = onSelect;
    handlerById.clear();
  }
  return categories.map((category) => {
    const id = category.id;
    latestById.set(id, category);
    let handler = handlerById.get(id);
    if (!handler) {
      handler = () => {
        const current = latestById.get(id);
        if (current) onSelect(current);
      };
      handlerById.set(id, handler);
    }
    return handler;
  });
}

// ─── Grid ─────────────────────────────────────────────────────────────────────

function CategoryTileGridBase({ categories, counts, capped, onSelect, onSeeAll, testID }: CategoryTileGridProps) {
  const visible = useMemo(() => (capped ? categories.slice(0, TILE_CAP) : categories), [categories, capped]);
  const handlers = useMemo(() => tileHandlers(visible, onSelect), [visible, onSelect]);

  return (
    <View style={styles.root} testID={testID}>
      <SectionHeader title="Shop by category" />
      <View style={styles.grid}>
        {visible.map((category, i) => (
          <CategoryTile
            key={category.id}
            category={category}
            index={i}
            count={counts?.[category.id]}
            onPress={handlers[i]}
            testID={testID ? `${testID}-${category.id}` : undefined}
          />
        ))}
        {capped ? <AllCategoriesTile onPress={onSeeAll} testID={testID ? `${testID}-all` : undefined} /> : null}
      </View>
    </View>
  );
}

/** Memoised on the props' identities: `categories`, `counts`, `onSelect`, `onSeeAll` should be stable in the screen. */
export const CategoryTileGrid: React.MemoExoticComponent<(props: CategoryTileGridProps) => React.JSX.Element> =
  React.memo(CategoryTileGridBase);
CategoryTileGrid.displayName = "CategoryTileGrid";

// ─── Tiles ────────────────────────────────────────────────────────────────────

/** 25 % column: the category's art as a full-width square + a 12/600 two-line label. */
const CategoryTile = React.memo(function CategoryTile({
  category,
  index,
  count,
  onPress,
  testID,
}: {
  category: Category;
  index: number;
  count?: number;
  onPress: () => void;
  testID?: string;
}) {
  const label = count != null ? `${category.name}, ${count} ${count === 1 ? "product" : "products"}` : category.name;

  return (
    <PressableScale
      scale={motion.scale.tile}
      onPress={onPress}
      pressedStyle={styles.tilePressed}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.tile}
      innerStyle={styles.tileInner}
      testID={testID}
    >
      <CategoryArt id={category.id} name={category.name} imageUrl={category.image_url} index={index} glyphSize={TILE_GLYPH} />
      <Text style={styles.tileLabel} numberOfLines={2} maxFontSizeMultiplier={1.3}>
        {category.name}
      </Text>
    </PressableScale>
  );
});

/** The eighth tile under the cap: `view-grid-outline` on `C.primaryXLight`, labelled "All categories". */
const AllCategoriesTile = React.memo(function AllCategoriesTile({ onPress, testID }: { onPress: () => void; testID?: string }) {
  return (
    <PressableScale
      scale={motion.scale.tile}
      onPress={onPress}
      pressedStyle={styles.tilePressed}
      accessibilityRole="button"
      accessibilityLabel="All categories"
      style={styles.tile}
      innerStyle={styles.tileInner}
      testID={testID}
    >
      <View style={[styles.tileImage, styles.allTileImage]}>
        <MaterialCommunityIcons name="view-grid-outline" size={TILE_GLYPH} color={C.primary} />
      </View>
      <Text style={styles.tileLabel} numberOfLines={2} maxFontSizeMultiplier={1.3}>
        All categories
      </Text>
    </PressableScale>
  );
});

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  root: {},
  // Tiles carry 4 px of their own horizontal padding, so the row pads 12 to land on the 16 px gutter.
  grid: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: layout.gutter - 4 },
  tile: { width: "25%" },
  tileInner: { alignItems: "center", paddingHorizontal: 4, paddingVertical: 6, gap: 6, borderRadius: radius.card },
  tilePressed: { backgroundColor: C.border },
  tileImage: {
    width: "100%",
    aspectRatio: 1,
    borderRadius: radius.card,
    alignItems: "center",
    justifyContent: "center",
  },
  allTileImage: { backgroundColor: C.primaryXLight },
  tileLabel: { fontFamily: fontFamily.semibold, fontSize: 12, lineHeight: 15, color: C.text, textAlign: "center" },
});

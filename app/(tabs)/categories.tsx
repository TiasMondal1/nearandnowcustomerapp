// Categories tab — the shared TabHeader (atlas) over flat tile groups (design/blinkit-parity §2.3 / §3.2 ·
// BP-05 / BP-09 · speed-and-ease #32). ONE mount effect: the category list comes from the cached service, the
// per-category counts from the memory catalog (no inline Supabase query, no 5000-id IN list — MAP C4/C6, P15).
// Tiles are 4-up, r14, flat, on the cream ground; no wash panels or doodle layers. Tile presses are navigation and
// therefore silent; pull-to-refresh plays the tap tick (CONTRACTS §8). No codename header: the tab itself has
// none in CONTRACTS §10 — the TabHeader it mounts carries atlas.
import { withLoosePrices } from "../../lib/loosePricing";
import { router, useFocusEffect } from "expo-router";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";

import { PhotoCard, SectionHeader } from "../../components/cards";
import {
  CategoryArt,
  EmptyState,
  PressableScale,
  PrimaryButton,
  Screen,
  Skeleton,
  SkeletonFade,
  SkeletonScreen,
  TabHeader,
  useCartBarFootprint,
} from "../../components/ui";
import {
  CATEGORY_GROUPS,
  DEFAULT_GROUP,
  getGroupForCategoryName,
  type CategoryGroupDef,
} from "../../constants/categoryGroups";
import { C } from "../../constants/colors";
import { fontFamily, layout, motion, radius, text } from "../../constants/ui";
import { useAuth } from "../../context/AuthContext";
import { useLocation, type ActiveLocation } from "../../context/LocationContext";
import { useProfileMenu } from "../../context/ProfileMenuContext";
import { useForceSkeleton, useSlowLoad } from "../../hooks/useSlowLoad";
import { getAllCategories, peekCategories, type Category } from "../../lib/categoryService";
import { useDevFlag } from "../../lib/devFlags";
import { feedback } from "../../lib/feedback";
import { logSilentFailure } from "../../lib/logSilentFailure";
import {
  getCountForCategoryName,
  getMemoryHomeCache,
  groupProductsByCategory,
  loadMasterCatalog,
  type Product,
} from "../../lib/productService";
import { getNearbyProductFilter, peekNearbyProductFilter, type NearbyFilter } from "../../lib/storeService";

// ─── Constants ────────────────────────────────────────────────────────────────

/** Skeleton: two groups × eight tiles, mirroring the real 4-column grid. */
const SKELETON_GROUPS = [0, 1] as const;
const SKELETON_TILES = [0, 1, 2, 3, 4, 5, 6, 7] as const;
/** The photo header card and the skeleton block that reserves its place. */
const HEADER_CARD_HEIGHT = 120;

type Counts = Record<string, number>;
/** What shops near one location stock, per category. `key` names the location it was read for. */
type CatalogView = { key: string; counts: Counts; noStores: boolean };
type Tile = { category: Category; tintIndex: number };
type Section = { group: CategoryGroupDef; tiles: Tile[] };

// ─── Pure helpers ─────────────────────────────────────────────────────────────

const locationKeyOf = (location: ActiveLocation): string => `${location.latitude},${location.longitude}`;

/** Lower-cased category name → product count. */
function countProducts(byCategory: Record<string, Product[]>): Counts {
  const counts: Counts = {};
  for (const [name, list] of Object.entries(byCategory)) counts[name.toLowerCase().trim()] = list.length;
  return counts;
}

function toView(location: ActiveLocation, filter: NearbyFilter, byCategory: Record<string, Product[]>): CatalogView {
  return { key: locationKeyOf(location), counts: countProducts(byCategory), noStores: filter.storeIds.length === 0 };
}

/** The memory catalog limited to the nearby shops' items: the same derive Home uses, so both show the same categories. */
function nearbyFromMemory(filter: NearbyFilter): Record<string, Product[]> | null {
  const cache = getMemoryHomeCache();
  if (!cache) return null;
  return groupProductsByCategory(withLoosePrices(cache.products.filter((p) => filter.productIds.has(p.id))));
}

/** First paint: null until both the nearby filter and the catalog are in memory. */
function peekCatalogView(location: ActiveLocation | null): CatalogView | null {
  if (!location) return null;
  const filter = peekNearbyProductFilter(location.latitude, location.longitude);
  const byCategory = filter ? nearbyFromMemory(filter) : null;
  return filter && byCategory ? toView(location, filter, byCategory) : null;
}

/**
 * The nearby view, fetched when it is not in memory. This tab used to fall back to every category there is, so it
 * listed aisles that opened on "Nothing here yet" (2026-12-24). Rejects when the shops or the catalog can't be read.
 */
async function loadCatalogView(location: ActiveLocation, force: boolean): Promise<CatalogView> {
  const filter = await getNearbyProductFilter(location.latitude, location.longitude, undefined, { force });
  if (!filter) throw new Error("No usable coordinates");
  const byCategory = nearbyFromMemory(filter) ?? (await loadMasterCatalog({ nearbyIds: filter.productIds })).productsByCategory;
  return toView(location, filter, byCategory);
}

/**
 * Groups by `CATEGORY_GROUPS` / `getGroupForCategoryName` (constants/categoryGroups.ts is frozen in wave 2; W3
 * applies the X9 word-boundary change). Categories with nothing in stock nearby are left out. The tint index runs across all groups so two
 * neighbouring groups never restart on the same pastel.
 */
function buildSections(categories: Category[], counts: Counts): Section[] {
  const byGroupId = new Map<string, Tile[]>();
  let tintIndex = 0;
  for (const category of categories) {
    if (getCountForCategoryName(category.name, counts) <= 0) continue;
    const group = getGroupForCategoryName(category.name);
    const tile: Tile = { category, tintIndex: tintIndex++ };
    const list = byGroupId.get(group.id);
    if (list) list.push(tile);
    else byGroupId.set(group.id, [tile]);
  }
  const out: Section[] = [];
  for (const group of CATEGORY_GROUPS) {
    const tiles = byGroupId.get(group.id);
    if (tiles?.length) out.push({ group, tiles });
  }
  const rest = byGroupId.get(DEFAULT_GROUP.id);
  if (rest?.length) out.push({ group: DEFAULT_GROUP, tiles: rest });
  return out;
}

function openCategory(slug: string): void {
  router.push(`/category/${slug}`);
}

function openLocation(): void {
  router.push({ pathname: "/select-location", params: { returnTo: "/(tabs)/categories" } });
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function CategoriesScreen() {
  const { user } = useAuth();
  const { location, isHydrated } = useLocation();
  const { open, unreadCount } = useProfileMenu();
  const inhibitAvatar = useDevFlag("Dev_Atlas_inhibit_Feature");
  const cartBarFootprint = useCartBarFootprint();

  // SWR seed (MAP §2.6 #27): the cached category list and the memory catalog paint on the first frame.
  const [categories, setCategories] = useState<Category[]>(() => peekCategories() ?? []);
  const [catalog, setCatalog] = useState<CatalogView | null>(() => peekCatalogView(location));
  // The location whose load failed. Kept with its location, so changing address shows the skeleton, not the old error.
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const key = location ? locationKeyOf(location) : null;
  const failed = key !== null && failedKey === key;
  const [refreshing, setRefreshing] = useState(false);
  // 0 = the mount load (cache hit); every bump is a user-driven reload that forces the network.
  const [reloadNonce, setReloadNonce] = useState(0);
  const forcedNonceRef = useRef(0);

  // Runs on focus, on a new location and on every reload: the categories (60-min cache) and what is in stock nearby
  // (5-min cache). A view of another location is never shown (`current` below), so nothing has to be cleared here.
  useFocusEffect(
    useCallback(() => {
      if (!isHydrated) return undefined;
      let cancelled = false;
      const force = reloadNonce !== forcedNonceRef.current;
      forcedNonceRef.current = reloadNonce;
      const load = async () => {
        const [list, view] = await Promise.all([getAllCategories({ force }), location ? loadCatalogView(location, force) : null]);
        if (cancelled) return;
        setCategories(list);
        setCatalog(view);
        setFailedKey(list.length === 0 ? key : null);
      };
      load()
        .catch((err) => {
          if (cancelled) return;
          logSilentFailure("Load categories", err);
          setFailedKey(key);
        })
        .finally(() => {
          if (!cancelled) setRefreshing(false);
        });
      return () => {
        cancelled = true;
      };
    }, [isHydrated, key, location, reloadNonce]),
  );

  const current = location && catalog?.key === key ? catalog : null;
  const loading = !isHydrated || (location != null && !failed && (!current || categories.length === 0));
  const counts = current?.counts;
  const sections = useMemo(() => (counts ? buildSections(categories, counts) : []), [categories, counts]);
  const showSkeleton = useForceSkeleton(loading);
  const slow = useSlowLoad(showSkeleton);
  const onRefresh = useCallback(() => {
    feedback.tapSound();
    setRefreshing(true);
    setReloadNonce((n) => n + 1);
  }, []);

  const retry = useCallback(() => {
    setFailedKey(null);
    setReloadNonce((n) => n + 1);
  }, []);

  const avatarInitial = user?.name?.trim().charAt(0) || undefined;
  const scrollPadding = useMemo(
    () => [styles.scrollContent, { paddingBottom: layout.scrollBottomTab + cartBarFootprint }],
    [cartBarFootprint],
  );

  return (
    <Screen bg={C.bg} edges={["top"]}>
      <TabHeader
        variant="tab"
        title="Categories"
        addressLabel={location?.label ?? null}
        addressLine={location?.address ?? null}
        onAddressPress={openLocation}
        avatarInitial={avatarInitial}
        onAvatarPress={open}
        showAvatar={!inhibitAvatar}
        unread={unreadCount > 0}
        testID="categories-header"
      />

      <SkeletonFade
        loading={showSkeleton}
        skeleton={
          <>
            <CategoriesSkeleton />
            {slow ? (
              <View style={[styles.slowWrap, { paddingBottom: layout.scrollBottomTab + cartBarFootprint }]}>
                <Text style={styles.slowText}>Still loading… check your connection</Text>
                <PrimaryButton size="xs" variant="ghost" label="Retry" onPress={retry} />
              </View>
            ) : null}
          </>
        }
      >
        <ScrollView
          contentContainerStyle={scrollPadding}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.primary} colors={[C.primary]} />}
          testID="categories-scroll"
        >
          {sections.length > 0 ? (
            <View style={styles.headerCard}>
              <PhotoCard
                slot="headerCategories"
                title="Shop every aisle"
                subtitle="From stores within 4 km"
                height={HEADER_CARD_HEIGHT}
                priority="high"
                testID="categories-header-card"
              />
            </View>
          ) : null}
          {!location ? (
            <EmptyState
              fill
              iconWrap
              icon="map-marker-outline"
              title="Set your location"
              text="We'll show what shops near you have in stock"
              action={{ label: "Choose location", onPress: openLocation }}
            />
          ) : sections.length === 0 && failed ? (
            <EmptyState
              fill
              tone="error"
              icon="cloud-off-outline"
              title="Couldn't load categories"
              text="Check your connection and try again"
              action={{ label: "Retry", onPress: retry }}
            />
          ) : sections.length === 0 && current?.noStores ? (
            <EmptyState
              fill
              iconWrap
              icon="storefront-outline"
              title="No stores near you"
              text="Try a different address within 4 km of a store"
              action={{ label: "Change location", onPress: openLocation }}
            />
          ) : sections.length === 0 ? (
            <EmptyState
              fill
              iconWrap
              sprout
              icon="view-grid-outline"
              title="Nothing in stock right now"
              text="Pull down to refresh, or try again in a moment"
              action={{ label: "Retry", onPress: retry }}
            />
          ) : (
            sections.map(({ group, tiles }) => (
              <View key={group.id} style={styles.section}>
                <SectionHeader title={group.title} />
                <View style={styles.grid}>
                  {tiles.map(({ category, tintIndex }) => (
                    <CategoryTile
                      key={category.id}
                      category={category}
                      tintIndex={tintIndex}
                      count={counts ? getCountForCategoryName(category.name, counts) : 0}
                    />
                  ))}
                </View>
              </View>
            ))
          )}
        </ScrollView>
      </SkeletonFade>
    </Screen>
  );
}

// ─── Tile ─────────────────────────────────────────────────────────────────────

/**
 * 25 % column: `CategoryArt`, a 12/600 two-line label and how many items are in stock nearby. Press scale
 * 0.97 (`motion.scale.tile`), pressed face C.border, silent (navigation). No press-in warm-up (rev. 2): the category
 * screen seeds itself from the memory catalog instead.
 */
const CategoryTile = React.memo(function CategoryTile({
  category,
  tintIndex,
  count,
}: {
  category: Category;
  tintIndex: number;
  count: number;
}) {
  const countText = `${count} ${count === 1 ? "item" : "items"}`;

  return (
    <PressableScale
      scale={motion.scale.tile}
      onPress={() => openCategory(category.slug)}
      pressedStyle={styles.tilePressed}
      accessibilityRole="button"
      accessibilityLabel={`${category.name}, ${countText}`}
      accessibilityHint="Opens the category"
      style={styles.tile}
      innerStyle={styles.tileInner}
      testID={`categories-tile-${category.id}`}
    >
      <CategoryArt id={category.id} name={category.name} imageUrl={category.image_url} index={tintIndex} />
      <Text style={styles.tileLabel} numberOfLines={2} maxFontSizeMultiplier={1.3}>
        {category.name}
      </Text>
      <Text style={styles.tileCount} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {countText}
      </Text>
    </PressableScale>
  );
});

// ─── Skeleton ─────────────────────────────────────────────────────────────────

/** Two groups of eight square tiles inside one `SkeletonScreen` ("Loading categories…"), same geometry as the grid. */
function CategoriesSkeleton() {
  return (
    <SkeletonScreen label="Loading categories…" style={styles.skeletonWrap}>
      <View style={styles.headerCard}>
        <Skeleton height={HEADER_CARD_HEIGHT} radius={radius.card} shimmer />
      </View>
      {SKELETON_GROUPS.map((g) => (
        <View key={g} style={styles.section}>
          <Skeleton width={g === 0 ? 150 : 120} height={17} style={styles.skeletonTitle} />
          <View style={styles.grid}>
            {SKELETON_TILES.map((i) => (
              <View key={i} style={[styles.tile, styles.tileInner]}>
                <Skeleton width="100%" height="auto" radius={radius.card} style={styles.skeletonArt} />
                <Skeleton width="60%" height={12} />
              </View>
            ))}
          </View>
        </View>
      ))}
    </SkeletonScreen>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  scrollContent: { flexGrow: 1 },
  skeletonWrap: { flex: 1, overflow: "hidden" },
  // 12 above, as SectionHeader pads its title.
  skeletonTitle: { marginTop: 12, marginBottom: 10 },
  // The tab bar is absolute: pad the hint clear of it (and of the CartBar above it).
  slowWrap: { alignItems: "center", gap: 6, paddingTop: 12, paddingBottom: layout.scrollBottomTab },
  slowText: { ...text.caption, textAlign: "center" },

  headerCard: { paddingHorizontal: layout.gutter, paddingTop: 12 },
  // SectionHeader pads 12 above its title, so 8 here keeps the title 20 below the previous block.
  section: { paddingTop: 8 },
  // Tiles carry 4 px of their own horizontal padding, so the row pads 12 to land on the 16 px gutter.
  grid: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: layout.gutter - 4 },

  tile: { width: "25%" },
  tileInner: { alignItems: "center", paddingHorizontal: 4, paddingVertical: 8, gap: 4, borderRadius: radius.card },
  tilePressed: { backgroundColor: C.border },
  skeletonArt: { aspectRatio: 1 },
  tileLabel: {
    fontFamily: fontFamily.semibold,
    fontSize: 12,
    lineHeight: 15,
    color: C.text,
    textAlign: "center",
  },
  tileCount: { fontFamily: fontFamily.regular, fontSize: 11, lineHeight: 14, color: C.textSub, textAlign: "center" },
});

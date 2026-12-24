/**
 * Regression checks for placing an order and for the Categories tab (`npm test`, see scripts/testKit.js).
 *
 * 1. When an order request got no answer and the phone then went offline, the app said "Order failed: no internet".
 *    The order may exist, so checkout must get the error that makes it say "check My Orders".
 * 2. After one failed load, changing address showed "Couldn't load categories" before the new address had been tried.
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { findAll, load, screenRuntime } = require("./testKit");

// --- 1. Placing an order ----------------------------------------------------------------------------------------

const TIMEOUT = "Request timeout. Please check your internet connection and try again.";
const OFFLINE = "No internet connection. Please check your network and try again.";
const inProgress = () => Object.assign(new Error("Still placing"), { status: 409, code: "ORDER_IN_PROGRESS" });

/** Every property is a function that does nothing. */
const anyFn = new Proxy({}, { get: () => () => "" });

/** Places an order; each request gets the next answer (an Error is thrown), the last one repeats. */
async function placeOrder(...answers) {
  const sent = [];
  const { createOrder } = load("lib/orderService.ts", {
    "@react-native-async-storage/async-storage": { __esModule: true, default: { removeItem: async () => {}, getItem: async () => null, setItem: async () => {} } },
    "./apiClient": {
      apiFetch: async (path, options) => {
        sent.push({ path, key: options.headers["Idempotency-Key"] });
        const answer = answers[Math.min(sent.length, answers.length) - 1];
        if (answer instanceof Error) throw answer;
        return answer;
      },
      getApiErrorCode: (e) => e.code,
      getApiErrorStatus: (e) => e.status,
      isTimeoutError: (e) => e.message === TIMEOUT,
    },
    "./devFlags": { getDevFlag: () => false },
    "./logSilentFailure": { logSilentFailure: () => {} },
    "./orderChannels": load("lib/orderChannels.ts"),
    "./queryCache": { QC_KEYS: anyFn, cached: () => {}, invalidate: () => {}, peek: () => null, setCached: () => {} },
    "./productService": { getMemoryHomeCache: () => null },
    "./looseQuantity": {},
    "./quantityFormat": {},
  });
  const input = { user_id: "u1", delivery_address: "1 Park St, Kolkata", items: [], order_total: 95 };
  const result = await createOrder(input, { idempotencyKey: "co-test-1" }).catch((e) => e);
  return { result, sent };
}

test("placing: no answer, then offline, is reported as no answer (the order may exist)", async () => {
  const { result, sent } = await placeOrder(new Error(TIMEOUT), new Error(OFFLINE));
  assert.equal(result.message, TIMEOUT);
  assert.ok(sent.length >= 2 && sent.every((s) => s.key === "co-test-1"), "every try carries the same key");
});

test("placing: offline all along is still reported as offline", async () => {
  assert.equal((await placeOrder(new Error(OFFLINE))).result.message, OFFLINE);
});

test("placing: 'still being placed' outlives both", async () => {
  const { result } = await placeOrder(new Error(TIMEOUT), inProgress(), new Error(TIMEOUT), new Error(OFFLINE));
  assert.equal(result.code, "ORDER_IN_PROGRESS");
});

test("placing: an answer after a lost one is the order", async () => {
  const { result } = await placeOrder(new Error(TIMEOUT), { id: "o1", total_amount: 95 });
  assert.equal(result.id, "o1");
});

// --- 2. The Categories tab --------------------------------------------------------------------------------------

function categoriesScreen() {
  const app = screenRuntime();
  const state = { location: { latitude: 1, longitude: 1, label: "Home" }, online: true };
  const ui = new Proxy({}, { get: (_t, name) => (name === "useCartBarFootprint" ? () => 0 : String(name)) });
  const products = { productsByCategory: { Rice: [{ id: "p1" }] } };
  const { default: Screen } = load("app/(tabs)/categories.tsx", {
    react: app.react,
    "expo-router": { router: { push: () => {} }, useFocusEffect: app.useFocusEffect },
    "../../components/cards": ui,
    "../../components/ui": ui,
    "../../constants/categoryGroups": { CATEGORY_GROUPS: [{ id: "g", title: "Food" }], DEFAULT_GROUP: { id: "g", title: "Food" }, getGroupForCategoryName: () => ({ id: "g" }) },
    "../../context/AuthContext": { useAuth: () => ({ user: null }) },
    "../../context/LocationContext": { useLocation: () => ({ location: state.location, isHydrated: true }) },
    "../../context/ProfileMenuContext": { useProfileMenu: () => ({ open: () => {}, unreadCount: 0 }) },
    "../../hooks/useSlowLoad": { useForceSkeleton: (loading) => loading, useSlowLoad: () => false },
    "../../lib/categoryService": { peekCategories: () => null, getAllCategories: async () => [{ id: "c1", name: "Rice", slug: "rice" }] },
    "../../lib/devFlags": { useDevFlag: () => false },
    "../../lib/feedback": { feedback: { tapSound: () => {} } },
    "../../lib/logSilentFailure": { logSilentFailure: () => {} },
    "../../lib/loosePricing": { withLoosePrices: (list) => list },
    "../../lib/productService": { getCountForCategoryName: () => 1, getMemoryHomeCache: () => null, groupProductsByCategory: () => ({}), loadMasterCatalog: async () => products },
    "../../lib/storeService": {
      peekNearbyProductFilter: () => null,
      getNearbyProductFilter: async () => {
        if (!state.online) throw new Error("offline");
        return { storeIds: ["s1"], productIds: new Set(["p1"]) };
      },
    },
  });
  /** What the customer sees now. */
  const shown = () => {
    const [fade] = findAll(app.render(Screen), (e) => e.type === "SkeletonFade");
    if (fade.props.loading) return "skeleton";
    return findAll(fade, (e) => e.type === "EmptyState")[0]?.props.title ?? "categories";
  };
  const retry = () => findAll(app.render(Screen), (e) => e.type === "EmptyState")[0].props.action.onPress();
  return { state, shown, retry, load: app.flush };
}

test("categories: a new address shows the skeleton, not the last address's error", async () => {
  const s = categoriesScreen();
  s.state.online = false;
  assert.equal(s.shown(), "skeleton");
  await s.load();
  assert.equal(s.shown(), "Couldn't load categories");

  s.state.online = true;
  s.state.location = { latitude: 2, longitude: 2, label: "Work" };
  assert.equal(s.shown(), "skeleton");
  await s.load();
  assert.equal(s.shown(), "categories");
});

test("categories: Retry shows the skeleton, then the categories", async () => {
  const s = categoriesScreen();
  s.state.online = false;
  s.shown();
  await s.load();
  s.shown();
  s.state.online = true;
  s.retry();
  assert.equal(s.shown(), "skeleton");
  await s.load();
  assert.equal(s.shown(), "categories");
});

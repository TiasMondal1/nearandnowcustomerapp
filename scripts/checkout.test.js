/**
 * Regression checks for placing an order and for the Categories tab (`npm test`, see scripts/testKit.js).
 *
 * 1. When an order request got no answer and the phone then went offline, the app said "Order failed: no internet".
 *    The order may exist, so checkout must get the error that makes it say "check My Orders".
 * 2. After one failed load, changing address showed "Couldn't load categories" before the new address had been tried.
 * 3. An item no shop nearby sells any more was refused with "please try again", which could never work.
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

// --- 3. Items no shop nearby sells any more -----------------------------------------------------------------------

/** Sends a request through the app's real API client; the server answers with `status` and `body`. */
async function refusal(status, body) {
  const api = load("lib/apiClient.ts", {
    "@react-native-async-storage/async-storage": { __esModule: true, default: {} },
    "expo-constants": { __esModule: true, default: {} },
    "expo-secure-store": {},
    "./appExtra": { getNativeBuildNumber: () => "14" },
    "./devFlags": { getDevFlag: (name) => (name === "Dev_Network_inhibit_ApiBaseUrl" ? "http://api.test" : 0) },
    "./reportHandled": { reportRequestFailure: () => {} },
  });
  const realFetch = global.fetch;
  global.fetch = async () => new Response(JSON.stringify(body), { status });
  try {
    const error = await api.apiFetch("/api/checkout/place", { method: "POST", auth: false }).then(assert.fail, (e) => e);
    return { api, error };
  } finally {
    global.fetch = realFetch;
  }
}

/** What the customer sees for a refused order, and what each button does to the cart. */
async function refusedOrder(cart, body) {
  const { api, error } = await refusal(400, body);
  const alerts = [];
  const { showUnavailableItems } = load("lib/unavailableItems.ts", {
    "react-native": { Alert: { alert: (title, message, buttons = []) => alerts.push({ title, message, buttons }) } },
    "../context/CartContext": {},
    "./apiClient": api,
  });
  const removed = [];
  const handled = showUnavailableItems(error, cart, (lines) => removed.push(...lines.map((l) => l.product_id)));
  return { handled, alert: alerts[0], alerts, removed };
}

const line = (id, name) => ({ product_id: id, name, price: 10, quantity: 1 });
const unavailable = (...ids) => ({ error: "Product(s) not available from any store near you: …", code: "ITEMS_UNAVAILABLE", product_ids: ids });

test("unavailable: names the item and removes only that one", async () => {
  const r = await refusedOrder([line("a", "Milk"), line("b", "Miniket Rice")], unavailable("b"));
  assert.equal(r.handled, true);
  assert.match(r.alert.message, /Miniket Rice/);
  assert.doesNotMatch(r.alert.message, /Milk|try again/i);
  assert.deepEqual(r.alert.buttons.map((b) => b.text), ["Keep in cart", "Remove item"]);
  assert.deepEqual(r.removed, [], "nothing leaves the cart until the customer says so");
  r.alert.buttons[1].onPress();
  assert.deepEqual(r.removed, ["b"]);
});

test("unavailable: the whole cart suggests another address, not 'the rest of your cart'", async () => {
  const r = await refusedOrder([line("a", "Milk"), line("b", "Rice")], unavailable("a", "b"));
  assert.match(r.alert.message, /another address/);
  assert.doesNotMatch(r.alert.message, /rest of your cart/);
});

test("unavailable: any other refusal is left to the usual alert", async () => {
  const r = await refusedOrder([line("a", "Milk")], { error: "This coupon has expired", code: "COUPON" });
  assert.equal(r.handled, false);
  assert.equal(r.alerts.length, 0);
});

test("unavailable: checkout uses it before the 'please try again' alert", () => {
  const source = require("node:fs").readFileSync(require("node:path").join(__dirname, "../app/support/checkout.tsx"), "utf8");
  const report = source.slice(source.indexOf("const reportPlaceFailure"), source.indexOf("const refreshCartPrices"));
  assert.ok(report.includes("showUnavailableItems("));
  assert.ok(report.indexOf("showUnavailableItems(") < report.indexOf("showOrderFailure("));
});

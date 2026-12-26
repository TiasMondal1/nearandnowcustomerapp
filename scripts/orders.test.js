/**
 * An order's items as the app shows them (B54, B55 in near-and-now/docs/bug-register-2026-12.md): every line reaches
 * the screens, one no shop had is marked, and Reorder finds the products. Runs the app's own lib/orderService.ts.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./testKit");

const line = (name, extra) => ({ product_id: `shop-row-${name}`, product_name: name, unit_price: "40.00", quantity: "1", unit: "1 L", item_status: "confirmed", ...extra });
const order = (extra) => ({ id: "o1", status: "order_delivered", total_amount: 95, placed_at: "2026-12-24T10:00:00Z", store_orders: [], ...extra });

/** lib/orderService.ts reading `rows` from the server. */
function service(rows) {
  const keys = new Proxy({}, { get: () => () => "" });
  return load("lib/orderService.ts", {
    "@react-native-async-storage/async-storage": { __esModule: true, default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } },
    "./apiClient": { apiFetch: async () => rows, getApiErrorCode() {}, getApiErrorStatus() {}, isTimeoutError: () => false },
    "./devFlags": { getDevFlag: () => false },
    "./logSilentFailure": { logSilentFailure() {} },
    "./orderChannels": load("lib/orderChannels.ts"),
    "./queryCache": { QC_KEYS: keys, cached: (_key, read) => read(), invalidate() {}, peek: () => null, setCached() {} },
    "./productService": { getMemoryHomeCache: () => null },
    "./looseQuantity": { isPieceUnit: () => false },
    "./quantityFormat": { isLooseOrderLine: () => false },
  });
}
const read = async (row) => {
  const orders = service([row]);
  return { ...orders, order: (await orders.getUserOrders("u1"))[0] };
};
const catalog = { "master-Milk": { id: "master-Milk", name: "Milk", price: 42, unit: "1 L" } };
const lookup = (id) => catalog[id];

test("items: a delivered order also lists the item no shop had, marked and not counted", async () => {
  const { order: o } = await read(order({ store_orders: [{ order_items: [line("Milk")] }], unassigned_items: [line("Rice", { item_status: "unavailable" })] }));
  assert.deepEqual(o.items.map((i) => [i.name, !!i.unavailable]), [["Milk", false], ["Rice", true]]);
  assert.equal(o.items_count, 1);
});

test("items: an item still waiting for a shop is listed like any other", async () => {
  const { order: o } = await read(order({ status: "store_accepted", store_orders: [{ order_items: [line("Milk")] }], unassigned_items: [line("Rice", { item_status: "pending" })] }));
  assert.deepEqual(o.items.map((i) => [i.name, !!i.unavailable]), [["Milk", false], ["Rice", false]]);
  assert.equal(o.items_count, 2);
});

test("items: nothing of a cancelled order is singled out as unavailable", async () => {
  const { order: o } = await read(order({ status: "order_cancelled", store_orders: [{ order_items: [line("Milk", { item_status: "unavailable" })] }] }));
  assert.equal(o.items.length, 1);
  assert.equal(!!o.items[0].unavailable, false);
  assert.equal(o.items_count, 1);
});

test("items: a server that sends no unassigned list still works", async () => {
  const { order: o } = await read(order({ store_orders: [{ order_items: [line("Milk")] }] }));
  assert.deepEqual(o.items.map((i) => i.name), ["Milk"]);
});

for (const [from, extra] of [
  ["the line itself", { master_product_id: "master-Milk" }],
  ["the joined product", { products: { master_product_id: "master-Milk" } }],
]) {
  test(`reorder: finds the product through ${from}, at today's price`, async () => {
    const { order: o, buildReorderItems } = await read(order({ store_orders: [{ order_items: [line("Milk", extra)] }] }));
    const { items, unavailable } = buildReorderItems(o, lookup);
    assert.deepEqual(unavailable, []);
    assert.deepEqual(items.map((i) => [i.product_id, i.price, i.priceChanged]), [["master-Milk", 42, true]]);
  });
}

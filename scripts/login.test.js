/**
 * Regression checks for the login screens, run by plain Node (no React Native, no extra packages):
 *
 *   npm test
 *
 * 1. PrimaryButton's label keeps the same native parent when `loading` changes. When it did not, Android crashed
 *    right after a correct login code ("The specified child already has a parent").
 * 2. /phone says that new accounts need an email, and still lets existing customers log in without one.
 *
 * The .tsx files are compiled in memory and run against small stand-ins for the native modules. This checks the
 * view structure our code asks for; it does not run Android.
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const ROOT = path.join(__dirname, "..");
const flatten = (style) =>
  Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : style && typeof style === "object" ? style : {};

const reactNative = {
  ActivityIndicator: "ActivityIndicator",
  Image: "Image",
  Text: "Text",
  View: "View",
  Platform: { OS: "android", select: (o) => o.android ?? o.default },
  StyleSheet: { create: (s) => s, flatten, hairlineWidth: 1, absoluteFillObject: { position: "absolute" } },
};

/** Compiles and runs one app file. Imports come from `stubs`; `constants/` files are loaded for real. */
function load(file, stubs = {}) {
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(ROOT, file), "utf8"), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  });
  const requireFrom = (id) => {
    if (id in stubs) return stubs[id];
    if (id === "react-native") return reactNative;
    if (id === "react" || id === "react/jsx-runtime") return require(id);
    if (id.endsWith(".png")) return 1;
    const target = id.startsWith(".") ? path.join(path.dirname(file), id) : "";
    if (target.startsWith("constants" + path.sep)) return load(`${target}.ts`);
    throw new Error(`${file} imports "${id}": add a stand-in for it in scripts/login.test.js`);
  };
  const mod = { exports: {} };
  new Function("module", "exports", "require", outputText)(mod, mod.exports, requireFrom);
  return mod.exports;
}

const childrenOf = (el) => [el.props.children].flat(Infinity).filter((c) => c && typeof c === "object");
const findAll = (el, match) => [...(match(el) ? [el] : []), ...childrenOf(el).flatMap((c) => findAll(c, match))];

// --- 1. The button -----------------------------------------------------------------------------------------------

/**
 * Whether Android gets a native view for a plain View: the parts of React Native 0.81's rule
 * (ViewShadowNode::initialize) that matter here. Without one, its children attach to the next view up.
 */
function hasNativeView({ type, props }) {
  if (type !== "View") return true;
  const s = flatten(props.style);
  return (
    props.collapsable === false ||
    props.pointerEvents === "none" ||
    props.accessible === true ||
    Boolean(props.testID) ||
    (s.opacity ?? 1) !== 1 ||
    s.transform !== undefined ||
    s.overflow === "hidden" ||
    s.backgroundColor !== undefined ||
    Object.keys(s).some((k) => /^border.*Width$/.test(k)) ||
    Boolean(s.elevation)
  );
}

/** "face" or the position of the View that natively holds the label. */
function labelParent(el, parent = "face", at = "0") {
  for (const [i, child] of childrenOf(el).entries()) {
    const here = `${at}.${i}`;
    if (child.type === "Text") return parent;
    const found = labelParent(child, hasNativeView(child) ? here : parent, here);
    if (found) return found;
  }
  return null;
}

const { PrimaryButton } = load("components/ui/PrimaryButton.tsx", {
  "@expo/vector-icons": { MaterialCommunityIcons: "Icon" },
  "./motion/PressableScale": { PressableScale: "PressableScale" },
});

test("PrimaryButton: the label keeps its native parent when loading starts or ends", () => {
  for (const size of ["lg", "md", "sm", "xs"]) {
    for (const icon of [undefined, "check"]) {
      const idle = labelParent(PrimaryButton({ label: "Verify", size, icon }));
      const loading = labelParent(PrimaryButton({ label: "Verify", size, icon, loading: true }));
      assert.ok(idle, "the label was not found");
      assert.equal(idle, loading, `size ${size}: the label moves to another native view when loading changes`);
    }
  }
});

test("PrimaryButton: loading still hides the label, shows the spinner and blocks presses", () => {
  const button = PrimaryButton({ label: "Verify", loading: true });
  assert.equal(button.props.disabled, true);
  assert.equal(findAll(button, (e) => e.type === "ActivityIndicator").length, 1);
  assert.equal(findAll(button, (e) => e.type === "View" && flatten(e.props.style).opacity === 0).length, 1);
  assert.equal(findAll(PrimaryButton({ label: "Verify" }), (e) => e.type === "ActivityIndicator").length, 0);
});

// --- 2. The phone screen ----------------------------------------------------------------------------------------

/** Renders /phone once with a number already filled in. State setters do nothing. */
function renderPhone() {
  const calls = { otp: [], push: [] };
  const react = { ...require("react"), useState: (v) => [typeof v === "function" ? v() : v, () => {}], useRef: (v) => ({ current: v }) };
  const { default: PhoneScreen } = load("app/phone.tsx", {
    react: { __esModule: true, default: react, ...react },
    "expo-router": { router: { push: (to) => calls.push.push(to) }, useLocalSearchParams: () => ({ phone: "9876543210" }) },
    "../components/ui": { Input: "Input", PrimaryButton: "PrimaryButton", Screen: "Screen", KeyboardAvoider: "KeyboardAvoider" },
    "../lib/authService": { sendOTP: async (phone) => void calls.otp.push(phone) },
    "../lib/feedback": { feedback: { error: () => {} } },
  });
  const screen = PhoneScreen();
  const [email] = findAll(screen, (e) => e.type === "Input" && e.props.keyboardType === "email-address");
  const [button] = findAll(screen, (e) => e.type === "PrimaryButton");
  return { email, button, calls };
}

test("/phone: the email field says new accounts need it, and never calls it optional", () => {
  const { email } = renderPhone();
  for (const text of [email.props.placeholder, email.props.accessibilityLabel]) {
    assert.match(text, /email/i);
    assert.match(text, /needed for new accounts/i);
  }
  assert.doesNotMatch([email.props.placeholder, email.props.accessibilityLabel, email.props.helper].join(" "), /optional/i);
});

test("/phone: an existing customer can still continue without an email", async () => {
  const { button, calls } = renderPhone();
  button.props.onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.otp, ["+919876543210"]);
  assert.deepEqual(calls.push, [{ pathname: "/otp", params: { phone: "+919876543210", email: "" } }]);
});

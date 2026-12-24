/**
 * Runs the app's own .ts/.tsx files under plain Node for the checks in scripts/*.test.js (`npm test`): each file is
 * compiled in memory and gets small stand-ins for the native modules. No React Native, no extra packages.
 */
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
  ScrollView: "ScrollView",
  RefreshControl: "RefreshControl",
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
    throw new Error(`${file} imports "${id}": add a stand-in for it where it is loaded`);
  };
  const mod = { exports: {} };
  new Function("module", "exports", "require", outputText)(mod, mod.exports, requireFrom);
  return mod.exports;
}

const childrenOf = (el) => [el.props.children].flat(Infinity).filter((c) => c && typeof c === "object");
const findAll = (el, match) => [...(match(el) ? [el] : []), ...childrenOf(el).flatMap((c) => findAll(c, match))];

/**
 * Just enough of React's hooks to render one screen function several times with its state kept. `render()` returns the
 * element tree; `flush()` runs the focus effects whose deps changed and waits for their promises.
 */
function screenRuntime() {
  const slots = [];
  let at = 0;
  let effects = [];
  const changed = (a, b) => !a || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
  const slot = (make) => {
    const i = at++;
    return (slots[i] ??= make());
  };
  const memo = (make, deps) => {
    const s = slot(() => ({}));
    if (changed(s.deps, deps)) Object.assign(s, { value: make(), deps });
    return s.value;
  };
  const react = {
    ...require("react"),
    useState: (initial) => {
      const s = slot(() => ({ value: typeof initial === "function" ? initial() : initial }));
      s.set ??= (next) => (s.value = typeof next === "function" ? next(s.value) : next);
      return [s.value, s.set];
    },
    useRef: (value) => slot(() => ({ current: value })),
    useMemo: memo,
    useCallback: (fn, deps) => memo(() => fn, deps),
  };
  return {
    react: { __esModule: true, default: react, ...react },
    useFocusEffect: (run) => {
      const s = slot(() => ({}));
      effects.push(() => {
        if (s.run === run) return;
        s.cleanup?.();
        Object.assign(s, { run, cleanup: run() });
      });
    },
    render: (Screen) => {
      at = 0;
      effects = [];
      return Screen({});
    },
    flush: async () => {
      effects.forEach((e) => e());
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

module.exports = { childrenOf, findAll, flatten, load, screenRuntime };

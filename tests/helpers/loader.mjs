// Permet aux tests de charger les vrais fichiers du projet sous Node : alias « @/ »,
// imports sans extension, et remplacement des modules qui n'existent que sur Android.
const ROOT = new URL("../../", import.meta.url).href;
let stubs = {};

export async function initialize(data) {
  stubs = data?.stubs ?? {};
}

export async function resolve(spec, context, next) {
  const from = context.parentURL ?? "";
  if (from.startsWith(ROOT) && !from.includes("/node_modules/") && !from.includes("/tests/")) {
    if (Object.hasOwn(stubs, spec)) return { url: stubs[spec], shortCircuit: true };
    if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, ROOT).href, context);
    if (spec.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(spec)) return next(`${spec}.ts`, context);
  }
  return next(spec, context);
}

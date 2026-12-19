// Run: node test/direct-cleanup.mjs [path/to/observer/src/index.js]
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

globalThis.document = {};
globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.MutationObserver = class { observe() {} };
const sourceUrl = process.argv[2]
    ? pathToFileURL(resolve(process.argv[2]))
    : new URL("../src/index.js", import.meta.url);
const { default: instance } = await import(sourceUrl);
const observer = new instance.constructor(document);
const calls = [];
const target = {
    nodeType: 1, tagName: "INPUT", id: "item", classList: ["active"],
    attributes: [{ name: "array", value: "users" }],
    matches: selector => selector === "main input"
};
const register = (name, selector, types = ["addedNodes"], filter) => {
    const config = { name, selector, types, attributeFilter: filter, callback: () => calls.push(name) };
    observer.init(config);
    return config;
};

const old = register("replace", "input.active[array], main input");
register("global", undefined);
register("filter", "[array]", ["attributes"], ["array", ""]);
register("keep", ".active");
const unnamed = register(undefined, ".active");
const untouched = register("untouched", ".other", ["removedNodes"]);
const untouchedBucket = observer.removedNodes.class.get("other");
assert.equal(Object.getOwnPropertySymbols(unnamed).length, 0);
assert.equal(Object.getOwnPropertySymbols(old).length, 1);

observer.uninit("replace");
observer.uninit("global");
observer.uninit("filter");
// Re-register the same name before the deferred cleanup has run.
const replacement = register("replace", ".active");
clearTimeout(observer.debounceTimer);
observer.removeObserver();

assert.equal(observer.configByName.get("replace"), replacement);
assert.ok(observer.configs.has(replacement.id));
assert.ok(!observer.configs.has(old.id));
assert.equal(Object.getOwnPropertySymbols(old).length, 0);
assert.equal(observer.pendingRemovals.size, 0);
assert.equal(observer.removedNodes.class.get("other"), untouchedBucket);
assert.equal(observer.addedNodes.undefined.length, 0);
assert.equal(observer.addedNodes.complexSelectors.size, 0);
assert.equal(observer.attributes.attributeFilter.size, 0);

observer.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(calls, ["keep", undefined, "replace"]);

for (const name of ["replace", "keep", "untouched"]) observer.uninit(name);
clearTimeout(observer.debounceTimer);
observer.removeObserver();
assert.equal(observer.pendingRemovals.size, 0);
assert.equal(Object.getOwnPropertySymbols(replacement).length, 0);
assert.equal(observer.configByName.size, 0);
assert.equal(observer.configs.size, 1);
assert.ok(observer.configs.has(unnamed.id));
assert.equal(observer.addedNodes.class.get("active").length, 1);
assert.equal(observer.removedNodes.class.size, 0);
assert.ok(!observer.configs.has(untouched.id));
// Keep original index membership even if the caller later mutates its configuration.
const mutable = register("mutable", ".active, main input", ["addedNodes", "attributes"], ["array", "key"]);
const locationKey = Object.getOwnPropertySymbols(mutable)[0];
assert.equal(mutable[locationKey].length, 12); // 2 selectors × 2 types + 2 filters
mutable.selector = ".other";
mutable.types = ["removedNodes"];
mutable.attributeFilter = ["other"];
observer.uninit("mutable");
clearTimeout(observer.debounceTimer);
observer.removeObserver();
assert.equal(observer.addedNodes.class.get("active").length, 1);
assert.equal(observer.addedNodes.complexSelectors.size, 0);
assert.equal(observer.attributes.class.size, 0);
assert.equal(observer.attributes.complexSelectors.size, 0);
assert.equal(observer.attributes.attributeFilter.size, 0);
assert.equal(Object.getOwnPropertySymbols(mutable).length, 0);
assert.equal(observer.configs.size, 1);
console.log("Direct registration cleanup: passed.");

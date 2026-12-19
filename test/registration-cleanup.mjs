// Run: node test/registration-cleanup.mjs [path/to/observer/src/index.js]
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
const removedIds = new Set();

function register(name, selector, types = ["addedNodes"], attributeFilter) {
    const config = { name, selector, types, attributeFilter, callback: () => calls.push(name) };
    observer.init(config);
    return config.id;
}

for (const [name, selector, types, filter] of [
    ["global", undefined],
    ["simple", ".active"],
    ["compound", "input.active[array]"],
    ["repeated", ".active.active"],
    ["complex", "main input, form input"],
    ["duplicate-complex", "main input, main input"],
    ["mixed", ".active, main input"],
    ["filters", "[array]", ["attributes", "attributes"], ["array", "array", "key"]]
]) {
    removedIds.add(register(name, selector, types, filter));
}

register("keep", ".active");
register("keep-compound", "input.active[array]");
register("keep-complex", "main input");
register("keep-filter", "[array]", ["attributes"], ["array"]);

function cleanup(names) {
    for (const name of names) observer.uninit(name);
    clearTimeout(observer.debounceTimer);
    observer.removeObserver();
}

cleanup([...observer.configByName].filter(([, config]) => removedIds.has(config.id)).map(([name]) => name));

const types = ["addedNodes", "attributes"];
for (const type of types) {
    for (const [kind, index] of Object.entries(observer[type])) {
        for (const [key, entries] of Array.isArray(index) ? [["global", index]] : index) {
            for (const entry of entries) {
                assert.ok(!removedIds.has(typeof entry === "string" ? entry : entry.id), `stale registration: ${type}/${kind}/${key}`);
            }
        }
    }
}

const target = {
    nodeType: 1,
    tagName: "INPUT",
    id: "",
    classList: ["active"],
    attributes: [{ name: "array", value: "users" }],
    matches: selector => selector === "main input" || selector === "form input"
};

observer.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(calls, ["keep-compound", "keep", "keep-complex"]);
calls.length = 0;
observer.executeCallbacks({ type: "attributes", target, attributeName: "array" });
assert.deepEqual(calls, ["keep-filter"]);

cleanup(["keep"]);
calls.length = 0;
observer.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(calls, ["keep-compound", "keep-complex"]);

cleanup([...observer.configByName.keys()]);
assert.equal(observer.configs.size, 0);
assert.equal(observer.configByName.size, 0);
for (const type of types) {
    for (const index of Object.values(observer[type])) {
        assert.equal(Array.isArray(index) ? index.length : index.size, 0);
    }
}

// Clear every mutation-type index in place, including global and filter buckets.
// A registration added after all previous removals but before cleanup must survive.
const allTypes = ["childList", "addedNodes", "removedNodes", "attributes", "characterData"];
const indexes = new Map();
for (const type of allTypes) {
    for (const [key, index] of Object.entries(observer[type])) indexes.set(type + "/" + key, index);
}
register("all-global", undefined, allTypes, ["array"]);
register("all-indexed", "input, .active, [array], input.active[array], main input", allTypes, ["array", ""]);
for (const name of ["all-global", "all-indexed"]) observer.uninit(name);
assert.equal(observer.configs.size, 0);
const replacement = register("all-indexed", ".active", allTypes, ["array"]);
clearTimeout(observer.debounceTimer);
observer.removeObserver();
assert.equal(observer.configs.size, 1);
assert.equal(observer.configByName.get("all-indexed").id, replacement);
calls.length = 0;
for (const type of allTypes) observer.executeCallbacks({ type, target, attributeName: "array" });
assert.deepEqual(calls, allTypes.map(() => "all-indexed"));
cleanup(["all-indexed"]);
assert.equal(observer.configs.size, 0);
assert.equal(observer.configByName.size, 0);
assert.equal(observer.pendingRemovals.size, 0);
for (const type of allTypes) {
    for (const [key, index] of Object.entries(observer[type])) {
        assert.equal(index, indexes.get(type + "/" + key));
        assert.equal(Array.isArray(index) ? index.length : index.size, 0);
    }
}
// Reuse the cleared observer; empty cleanup is harmless.
observer.removeObserver();
const next = register("again", ".active");
assert.notEqual(next, replacement);
calls.length = 0;
observer.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(calls, ["again"]);
cleanup(["again"]);

console.log("Batched registration cleanup: passed.");

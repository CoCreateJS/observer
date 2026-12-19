// Run: node test/indexed-anchor.mjs [path/to/observer/src/index.js]
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.document = {};
globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.MutationObserver = class { observe() {} };

const source = fs.readFileSync(process.argv[2] || new URL("../src/index.js", import.meta.url));
const { default: instance } = await import("data:text/javascript;base64," + source.toString("base64"));
const observer = new instance.constructor(document);
const calls = [];
observer.init([
    { name: "compound", types: ["addedNodes", "addedNodes"], selector: "input.active[array]", callback: () => calls.push("compound") },
    { name: "list", types: ["addedNodes", "attributes"], selector: ".active, input.active[array]", callback: () => calls.push("list") },
    { name: "miss", types: "addedNodes", selector: "input.active[missing]", callback: () => calls.push("miss") }
]);

function count(type) {
    let total = 0;
    for (const key of ["tagName", "id", "class", "attribute"]) {
        for (const bucket of observer[type][key].values()) total += bucket.length;
    }
    return total;
}
assert.equal(count("addedNodes"), 4);
assert.equal(count("attributes"), 2);

const target = {
    nodeType: 1, tagName: "INPUT", id: "", classList: ["active"],
    attributes: [{ name: "array", value: "users" }], matches: () => false
};
observer.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(calls, ["compound", "list"]);

observer.uninit("compound");
observer.uninit("list");
clearTimeout(observer.debounceTimer);
observer.removeObserver();
assert.equal(count("addedNodes"), 1);
assert.equal(count("attributes"), 0);
// Simple and compound entries can share an index bucket. Rank remains based
// on the earliest matching property, then registration order (not anchor order).
const mixed = new instance.constructor(document);
const trace = [];
for (const [name, selector] of [
    ["class-first", ".active"],
    ["compound-first", "input.active[array]"],
    ["tag", "input"],
    ["attribute", "[array]"],
    ["compound-second", ".active[array]"],
    ["deduplicated", "[array], input.active, .active"],
    ["equality", "[array='users']"],
    ["miss", ".active[missing]"]
]) {
    mixed.init({ name, types: ["addedNodes", "attributes"], selector, callback: () => trace.push(name) });
}
const expected = ["compound-first", "tag", "deduplicated", "class-first", "compound-second", "attribute", "equality"];
mixed.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(trace, expected);
trace.length = 0;
mixed.executeCallbacks({ type: "attributes", attributeName: "array", target });
assert.deepEqual(trace, expected);
mixed.uninit("class-first");
mixed.uninit("compound-first");
clearTimeout(mixed.debounceTimer);
mixed.removeObserver();
trace.length = 0;
mixed.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(trace, expected.filter(name => name !== "class-first" && name !== "compound-first"));

// Mixed buckets retain raw IDs alongside compound records. Verify removal in
// both directions and numeric registration order across ID digit boundaries.
const direct = new instance.constructor(document);
const directTrace = [];
const registerDirect = (name, selector) => {
    const config = { name, types: "addedNodes", selector, callback: () => directTrace.push(name) };
    direct.init(config);
    return config;
};
const older = registerDirect("older", ".unused");
const later = registerDirect("later", ".unused");
for (let i = 0; i < 8; i++) registerDirect("filler" + i, ".unused-" + i);
const simple = registerDirect("simple", ".active");
registerDirect("tag", "input");
const compound = registerDirect("compound", "input.active");
const activeBucket = direct.addedNodes.class.get("active");
assert.equal(activeBucket[0], simple.id);
assert.equal(activeBucket[1].id, compound.id);
direct.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(directTrace, ["tag", "compound", "simple"]);
directTrace.length = 0;
// Explicit parseSelector calls should follow current insertion order, not the
// original config IDs; both share the earliest tag rank with existing entries.
later.selector = "input.active";
direct.parseSelector(later);
older.selector = "input";
direct.parseSelector(older);
direct.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(directTrace, ["tag", "compound", "later", "older", "simple"]);
directTrace.length = 0;
direct.uninit("simple");
clearTimeout(direct.debounceTimer);
direct.removeObserver();
assert.ok(!direct.addedNodes.class.get("active").includes(simple.id));
assert.ok(direct.addedNodes.class.get("active").some(entry => entry.id === compound.id));
direct.uninit("compound");
clearTimeout(direct.debounceTimer);
direct.removeObserver();
direct.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(directTrace, ["tag", "later", "older"]);

// Identical compounds can use different anchors as buckets become occupied.
// Their callback order must still follow registration order.
const shared = new instance.constructor(document);
const sharedTrace = [];
for (let i = 0; i < 12; i++) shared.init({ types: "addedNodes", selector: "input.active[array]", callback: () => sharedTrace.push(i) });
shared.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(sharedTrace, Array.from({ length: 12 }, (_, i) => i));

const cache = new instance.constructor(document);
for (let i = 0; i < 12; i++) cache.init({ name: "cache" + i, types: ["addedNodes", "attributes"], selector: "input.active[array]", callback() {} });
for (const type of ["addedNodes", "attributes"]) {
    const metadata = cache[type].compounds.get("input.active[array]");
    assert.equal(metadata.count, 12);
    const bucket = cache[type][metadata.parts[metadata.anchor]].get(metadata.parts[metadata.anchor + 1]);
    assert.equal(bucket.length, 12);
    assert.ok(bucket.every(entry => entry.parts === metadata.parts));
}
cache.init({ types: "addedNodes", selector: ".other", callback() {} });
for (let i = 0; i < 12; i++) cache.uninit("cache" + i);
clearTimeout(cache.debounceTimer);
cache.removeObserver();
assert.equal(cache.addedNodes.compounds.size, 0);
assert.equal(cache.attributes.compounds.size, 0);
console.log("Single-anchor indexing: passed.");

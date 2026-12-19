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

console.log("Single-anchor indexing: passed.");

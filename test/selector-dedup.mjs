// Run: node test/selector-dedup.mjs [path/to/observer/src/index.js]
// Tests dispatch with mock DOM elements; browser conformance is validated separately.
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.document = {};
globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.MutationObserver = class { observe() {} };

const source = fs.readFileSync(process.argv[2] || new URL("../src/index.js", import.meta.url));
const { default: instance } = await import("data:text/javascript;base64," + source.toString("base64"));
const observer = new instance.constructor(document);
const calls = [];

function register(name, selector, types = ["addedNodes"], attributeFilter) {
    observer.init({ name, selector, types, attributeFilter, callback: () => calls.push(name) });
}

register("complex-list", "main input.field, body main > section > input.field");
register("mixed-list", ".field, main input.field");
register("separate-registration", "main input.field");
register("miss", "aside input.field");
register("attribute-list", "main input.field, body main > section > input.field", ["attributes"], ["key"]);

const matching = new Set(["main input.field", "body main > section > input.field"]);
const target = {
    nodeType: 1,
    tagName: "INPUT",
    id: "",
    classList: ["field"],
    attributes: [],
    matches: selector => matching.has(selector)
};

observer.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(calls, ["mixed-list", "complex-list", "separate-registration"]);

calls.length = 0;
observer.executeCallbacks({ type: "attributes", target, attributeName: "key" });
assert.deepEqual(calls, ["attribute-list"]);

calls.length = 0;
observer.executeCallbacks({ type: "attributes", target, attributeName: "array" });
assert.deepEqual(calls, []);

console.log("Complex selector-list deduplication: 3 assertions passed.");

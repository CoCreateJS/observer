// Run: node test/complex-anchor.mjs [path/to/observer/src/index.js]
// Native matching is mocked to verify candidate pruning and callback order.
import assert from "node:assert/strict";
import fs from "node:fs";
globalThis.document = {};
globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.MutationObserver = class { observe() {} };

const source = fs.readFileSync(process.argv[2] || new URL("../src/index.js", import.meta.url));
const { default: instance } = await import("data:text/javascript;base64," + source.toString("base64"));
const Observer = instance.constructor;

const target = {
    nodeType: 1, tagName: "INPUT", id: "item", classList: ["active"],
    attributes: [{ name: "array", value: "users" }],
    ownerDocument: { compatMode: "CSS1Compat" }
};
const observer = new Observer(document);
const calls = [], native = [];
target.matches = selector => {
    native.push(selector);
    if (selector === "main > input.active") return target.classList.includes("active");
    if (selector === "main .later") return target.classList.includes("later");
    return selector === "main :is(.active, .other)" || selector === 'main input[type="text"]';
};
function register(name, selector, callback = () => calls.push(name)) {
    observer.init({ name, types: "addedNodes", selector, callback });
}
register("missing-class", "main .missing");
register("missing-id", "main #missing");
register("missing-tag", "main aside");
register("missing-attribute", "main [missing]");
register("first", "main > input.active", () => {
    calls.push("first");
    target.classList.push("later");
    target.classList = target.classList.filter(name => name !== "active");
});
register("second", "main > input.active");
register("later", "main .later");
register("pseudo", "main :is(.active, .other)");
register("quoted", 'main input[type="text"]');
observer.executeCallbacks({ type: "addedNodes", target });
assert.deepEqual(calls, ["first", "later", "pseudo", "quoted"]);
assert.deepEqual(native, [
    "main > input.active", "main > input.active", "main .later",
    "main :is(.active, .other)", 'main input[type="text"]'
]);

// Quirks-mode ID/class comparisons are delegated to native matching.
const quirks = new Observer(document);
const quirksCalls = [];
const element = {
    ...target, id: "ITEM", classList: ["ACTIVE"],
    ownerDocument: { compatMode: "BackCompat" },
    matches: () => true
};
quirks.init([
    { types: "addedNodes", selector: "main #item", callback: () => quirksCalls.push("id") },
    { types: "addedNodes", selector: "main .active", callback: () => quirksCalls.push("class") }
]);
quirks.executeCallbacks({ type: "addedNodes", target: element });
assert.deepEqual(quirksCalls, ["id", "class"]);

// Removing a selector group also removes its attached anchor metadata.
observer.uninit("missing-class");
clearTimeout(observer.debounceTimer);
observer.removeObserver();
assert.ok(!observer.addedNodes.complexSelectors.has("main .missing"));
console.log("Complex selector anchors: passed.");

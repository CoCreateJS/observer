// Run: node test/complex-anchor.mjs [path/to/observer/src/index.js]
// Native matching is mocked to verify candidate pruning and callback order.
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
// Cross the distinct-selector threshold, but do not add any native matches.
for (let i = 0; i < 1000; i++) register("filler-" + i, "main .never-" + i);
const groups = observer.addedNodes.complexSelectors;
assert.equal(groups.get("main .missing").anchor, undefined);
observer.executeCallbacks({ type: "addedNodes", target });
assert.equal(groups.get("main .missing").anchor.name, "missing");
assert.equal(groups.get("main :is(.active, .other)").anchor, null);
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
    matches: selector => selector === "main #item" || selector === "main .active"
};
quirks.init([
    { types: "addedNodes", selector: "main #item", callback: () => quirksCalls.push("id") },
    { types: "addedNodes", selector: "main .active", callback: () => quirksCalls.push("class") }
]);
for (let i = 0; i < 1000; i++) quirks.init({ types: "addedNodes", selector: "main .never-" + i, callback: () => assert.fail("unexpected match") });
quirks.executeCallbacks({ type: "addedNodes", target: element });
assert.deepEqual(quirksCalls, ["id", "class"]);

// Removing a selector group also removes its attached anchor metadata.
observer.uninit("missing-class");
clearTimeout(observer.debounceTimer);
observer.removeObserver();
assert.ok(!observer.addedNodes.complexSelectors.has("main .missing"));
// Small and dense registries stay native-only, regardless of callback count.
const small = new Observer(document);
let smallNative = 0, smallCallbacks = 0;
const smallTarget = { ...target, matches: selector => { smallNative++; return selector === "main .present"; } };
for (let i = 0; i < 1000; i++) small.init({ types: "addedNodes", selector: "main .present", callback: () => smallCallbacks++ });
small.init({ types: "addedNodes", selector: "main .absent", callback: () => assert.fail("unexpected match") });
small.executeCallbacks({ type: "addedNodes", target: smallTarget });
assert.equal(smallNative, 1001);
assert.equal(smallCallbacks, 1000);
assert.equal(small.addedNodes.complexSelectors.get("main .present").anchor, undefined);

// A registry that crosses the threshold enables filtering; shrinking it bypasses filtering again.
const adaptive = new Observer(document);
let adaptiveNative = 0;
const adaptiveTarget = { ...target, matches: () => { adaptiveNative++; return false; } };
for (let i = 0; i < 999; i++) adaptive.init({ name: "adaptive-" + i, types: "addedNodes", selector: "main .never-" + i, callback: () => assert.fail("unexpected match") });
adaptive.executeCallbacks({ type: "addedNodes", target: adaptiveTarget });
assert.equal(adaptiveNative, 999);
assert.equal(adaptive.addedNodes.complexSelectors.get("main .never-0").anchor, undefined);
adaptive.init({ name: "adaptive-999", types: "addedNodes", selector: "main .never-999", callback: () => assert.fail("unexpected match") });
adaptiveNative = 0;
adaptive.executeCallbacks({ type: "addedNodes", target: adaptiveTarget });
assert.equal(adaptiveNative, 0);
assert.equal(adaptive.addedNodes.complexSelectors.get("main .never-999").anchor.name, "never-999");
adaptive.init({ name: "adaptive-1000", types: "addedNodes", selector: "main .never-1000", callback: () => assert.fail("unexpected match") });
adaptive.executeCallbacks({ type: "addedNodes", target: adaptiveTarget });
assert.equal(adaptiveNative, 0);
adaptive.uninit("adaptive-1000");
adaptive.uninit("adaptive-0");
clearTimeout(adaptive.debounceTimer);
adaptive.removeObserver();
adaptive.executeCallbacks({ type: "addedNodes", target: adaptiveTarget });
assert.equal(adaptiveNative, 999);
console.log("Complex selector anchors: passed.");

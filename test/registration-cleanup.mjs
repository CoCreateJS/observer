// Run: node test/registration-cleanup.mjs [path/to/observer/src/index.js]
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.document = {};
globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.MutationObserver = class { observe() {} };

const source = fs.readFileSync(process.argv[2] || new URL("../src/index.js", import.meta.url));
const { default: instance } = await import("data:text/javascript;base64," + source.toString("base64"));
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

console.log("Batched registration cleanup: passed.");

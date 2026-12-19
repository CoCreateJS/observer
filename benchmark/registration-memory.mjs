// Run: node --expose-gc benchmark/registration-memory.mjs BASELINE_SOURCE CANDIDATE_SOURCE [size] [single|multi]
// Mock DOM; measures retained heap with live registrations, not browser memory.
import assert from "node:assert/strict";
import fs from "node:fs";
import { performance } from "node:perf_hooks";
globalThis.document = {};
globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.MutationObserver = class { observe() {} };
if (!global.gc || !process.argv[2] || !process.argv[3]) throw Error("Provide --expose-gc and both sources");
const load = async path => (await import("data:text/javascript;base64," + fs.readFileSync(path).toString("base64"))).default.constructor;
const baseline = await load(process.argv[2]), candidate = await load(process.argv[3]);
const size = Number(process.argv[4] || 10000);
const mode = process.argv[5] || "multi";
if (!["single", "multi"].includes(mode)) throw Error("Expected single or multi");
const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const gc = () => { global.gc(); global.gc(); };
const selector = (kind, i) => {
    if (kind === "simple-unique") return ".field-" + i;
    if (kind === "simple-shared") return ".field";
    if (kind === "compound-unique") return "input.field-" + i + "[array]";
    if (kind === "compound-shared") return "input.field[array]";
    if (kind === "mixed") return i % 2 ? ".field-" + i : "input.field-" + i + "[array]";
    return "main > input.field-" + i;
};
const callback = () => {};
function sample(Observer, kind) {
    gc();
    const before = process.memoryUsage().heapUsed;
    const observer = new Observer(document);
    const start = performance.now();
    for (let i = 0; i < size; i++) {
        observer.init({ name: "reg-" + i, types: mode === "single" ? ["addedNodes"] : ["addedNodes", "attributes"],
            selector: selector(kind, i), attributeFilter: ["array"], callback });
    }
    const registerMs = performance.now() - start;
    gc();
    const activeBytes = process.memoryUsage().heapUsed - before;
    assert.equal(observer.configs.size, size);
    for (let i = 0; i < size; i++) observer.uninit("reg-" + i);
    clearTimeout(observer.debounceTimer);
    observer.removeObserver();
    assert.equal(observer.configs.size, 0);
    assert.equal(observer.configByName.size, 0);
    for (const type of ["addedNodes", "attributes"]) {
        for (const index of Object.values(observer[type])) {
            assert.equal(Array.isArray(index) ? index.length : index.size, 0);
        }
    }
    gc();
    const cleanedBytes = process.memoryUsage().heapUsed - before;
    return { registerMs, activeBytes, cleanedBytes };
}
for (const kind of ["simple-unique", "simple-shared", "compound-unique", "compound-shared", "mixed", "complex"]) {
    sample(baseline, kind); sample(candidate, kind);
    const a = [], b = [];
    for (let i = 0; i < 5; i++) {
        if (i % 2) { b.push(sample(candidate, kind)); a.push(sample(baseline, kind)); }
        else { a.push(sample(baseline, kind)); b.push(sample(candidate, kind)); }
    }
    const result = { kind, size, mode };
    for (const key of Object.keys(a[0])) result[key] = [median(a.map(x => x[key])), median(b.map(x => x[key]))];
    console.log(JSON.stringify(result));
}

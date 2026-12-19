// Run: node --expose-gc benchmark/attribute-filter.mjs BASELINE_SOURCE CANDIDATE_SOURCE [size]
// Isolates attribute-filter membership with mock DOM elements.
import assert from "node:assert/strict";
import fs from "node:fs";
import { performance } from "node:perf_hooks";

globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.document = {};
globalThis.MutationObserver = class { observe() {} };

if (!process.argv[2] || !process.argv[3]) throw Error("Provide baseline and candidate source paths");
const load = async path => (await import("data:text/javascript;base64," + fs.readFileSync(path).toString("base64"))).default.constructor;
const baseline = await load(process.argv[2]);
const candidate = await load(process.argv[3]);
const sizes = process.argv[4] ? [Number(process.argv[4])] : [100, 1000, 10000];

const selectors = {
    global: undefined,
    simple: ".active",
    compound: "input.active[array]",
    complex: "main input.active"
};
const target = {
    nodeType: 1, tagName: "INPUT", id: "", classList: ["active"],
    attributes: [{ name: "array", value: "users" }],
    matches: selector => selector === selectors.complex
};
const mutation = { type: "attributes", target, attributeName: "array" };

function prepare(Observer, size, kind, mixed) {
    const observer = new Observer(document);
    let calls = 0;
    let expected = 0;
    for (let i = 0; i < size; i++) {
        const attributeFilter = mixed ? [[], ["array"], ["key"]][i % 3] : ["array"];
        if (!attributeFilter.length || attributeFilter.includes("array")) expected++;
        observer.init({ types: "attributes", selector: selectors[kind], attributeFilter, callback: () => calls++ });
    }
    return { observer, calls: () => calls, expected };
}

function run(prepared, dispatches) {
    const before = prepared.calls();
    const start = performance.now();
    for (let i = 0; i < dispatches; i++) prepared.observer.executeCallbacks(mutation);
    const ms = performance.now() - start;
    assert.equal(prepared.calls() - before, prepared.expected * dispatches);
    return ms;
}

const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
for (const size of sizes) {
    const dispatches = size >= 10000 ? 5 : size >= 1000 ? 50 : 500;
    for (const kind of Object.keys(selectors)) {
        for (const mixed of [false, true]) {
            const a = prepare(baseline, size, kind, mixed);
            const b = prepare(candidate, size, kind, mixed);
            run(a, Math.min(dispatches, 10));
            run(b, Math.min(dispatches, 10));
            const aa = [], bb = [];
            for (let i = 0; i < 5; i++) {
                if (global.gc) global.gc();
                if (i % 2) {
                    bb.push(run(b, dispatches));
                    aa.push(run(a, dispatches));
                } else {
                    aa.push(run(a, dispatches));
                    bb.push(run(b, dispatches));
                }
            }
            const old = median(aa), next = median(bb);
            console.log(JSON.stringify({
                size, kind, mixed, dispatches, runs: 5, callbacksPerDispatch: a.expected,
                baselineMs: old, candidateMs: next, changePct: (next / old - 1) * 100
            }));
        }
    }
}

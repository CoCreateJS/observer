// Run: node --expose-gc benchmark/lifecycle.mjs BASELINE_SOURCE CANDIDATE_SOURCE [size]
// Measures synchronous registration and cleanup with mock DOM globals.
// Real browser and integration benchmarks remain separate.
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

function selector(kind, i) {
    if (kind === "simple") return ".field-" + i;
    if (kind === "compound") return "input.field-" + i + "[array]";
    return "main > input.field-" + i;
}

function prepare(Observer, kind, size, individual) {
    const observer = new Observer(document);
    const configs = Array.from({ length: size }, (_, i) => ({
        name: "observer-" + i, types: ["addedNodes", "attributes"],
        selector: selector(kind, i), attributeFilter: ["array"], callback() {}
    }));
    const start = performance.now();
    if (individual) {
        for (const config of configs) observer.init(config);
    } else {
        observer.init(configs);
    }
    const register = performance.now() - start;
    assert.equal(observer.configs.size, size);
    return { observer, register };
}

function cleanup(observer, start, end) {
    const time = performance.now();
    for (let i = start; i < end; i++) observer.uninit("observer-" + i);
    clearTimeout(observer.debounceTimer);
    observer.removeObserver();
    return performance.now() - time;
}

function empty(observer) {
    assert.equal(observer.configs.size, 0);
    assert.equal(observer.configByName.size, 0);
    for (const type of ["addedNodes", "attributes"]) {
        for (const index of Object.values(observer[type])) {
            assert.equal(Array.isArray(index) ? index.length : index.size, 0);
        }
    }
}

function sample(Observer, kind, size) {
    const batch = prepare(Observer, kind, size, false);
    const partialEnd = Math.max(1, Math.floor(size / 10));
    const one = cleanup(batch.observer, 0, 1);
    const partial = cleanup(batch.observer, 1, partialEnd);
    assert.equal(batch.observer.configs.size, size - partialEnd);
    const remaining = cleanup(batch.observer, partialEnd, size);
    empty(batch.observer);

    const individual = prepare(Observer, kind, size, true);
    const sweeps = Math.min(100, size);
    let repeated = 0;
    for (let i = 0; i < sweeps; i++) repeated += cleanup(individual.observer, i, i + 1);
    cleanup(individual.observer, sweeps, size);
    empty(individual.observer);

    const all = prepare(Observer, kind, size, false);
    const start = performance.now();
    for (let i = 0; i < size; i++) all.observer.uninit("observer-" + i);
    clearTimeout(all.observer.debounceTimer);
    const sweepStart = performance.now();
    all.observer.removeObserver();
    const end = performance.now();
    const full = end - start;
    const fullUninit = sweepStart - start;
    const fullSweep = end - sweepStart;
    empty(all.observer);

    return { batchRegister: batch.register, individualRegister: individual.register, one, partial, remaining, repeated, full, fullUninit, fullSweep };
}

function median(values) {
    return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

for (const kind of ["simple", "compound", "complex"]) {
    for (const size of sizes) {
        const a = [], b = [];
        for (let i = 0; i < 5; i++) {
            if (global.gc) global.gc();
            if (i % 2) {
                b.push(sample(candidate, kind, size));
                a.push(sample(baseline, kind, size));
            } else {
                a.push(sample(baseline, kind, size));
                b.push(sample(candidate, kind, size));
            }
        }
        const results = {};
        for (const key of Object.keys(a[0])) {
            const old = median(a.map(run => run[key]));
            const next = median(b.map(run => run[key]));
            results[key] = { baselineMs: old, candidateMs: next };
        }
        console.log(JSON.stringify({ kind, size, runs: 5, repeatedSweeps: Math.min(100, size), results }));
    }
}

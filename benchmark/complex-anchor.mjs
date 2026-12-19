// Run: node --expose-gc benchmark/complex-anchor.mjs BASELINE_SOURCE CANDIDATE_SOURCE [size]
// Mock DOM benchmark: selector-call counts are meaningful; timings exclude native CSS matching cost.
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
const sizes = process.argv[4] ? [Number(process.argv[4])] : [100, 255, 256, 257, 512, 768, 999, 1000, 1001, 2000, 10000];

function prepare(Observer, size, kind) {
    const observer = new Observer(document);
    let nativeCalls = 0, callbacks = 0;
    const classes = kind === "miss" ? ["absent"] : ["field-0"];
    classes.contains = name => classes.includes(name);
    const target = {
        nodeType: 1, tagName: "INPUT", id: "", classList: classes, attributes: [],
        ownerDocument: { compatMode: "CSS1Compat" },
        matches: selector => {
            nativeCalls++;
            return kind !== "miss" && selector === (kind === "fallback" ? "main :is(.field-0)" : "main .field-0");
        }
    };
    const start = performance.now();
    for (let i = 0; i < size; i++) {
        const selector = kind === "dense" ? "main .field-0" :
            kind === "fallback" ? "main :is(.field-" + i + ")" : "main .field-" + i;
        observer.init({ types: "addedNodes", selector, callback: () => callbacks++ });
    }
    return { registerMs: performance.now() - start, observer, target, counts: () => [nativeCalls, callbacks], expected: kind === "miss" ? 0 : kind === "dense" ? size : 1 };
}

function run(p, dispatches) {
    const before = p.counts();
    const mutation = { type: "addedNodes", target: p.target };
    const start = performance.now();
    for (let i = 0; i < dispatches; i++) p.observer.executeCallbacks(mutation);
    const ms = performance.now() - start;
    const after = p.counts();
    assert.equal(after[1] - before[1], p.expected * dispatches);
    return { ms, nativeCalls: after[0] - before[0] };
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
for (const size of sizes) {
    const dispatches = size >= 10000 ? 20 : size >= 1000 ? 100 : 500;
    for (const kind of ["sparse", "miss", "dense", "fallback"]) {
        const coldA = [], coldB = [];
        let a, b;
        for (let i = 0; i < 7; i++) {
            const measure = Observer => {
                const p = prepare(Observer, size, kind);
                const first = run(p, 1);
                return { p, register: p.registerMs, first: first.ms, total: p.registerMs + first.ms };
            };
            let x, y;
            if (i % 2) { y = measure(candidate); x = measure(baseline); }
            else { x = measure(baseline); y = measure(candidate); }
            a = x.p; b = y.p;
            coldA.push({ register: x.register, first: x.first, total: x.total });
            coldB.push({ register: y.register, first: y.first, total: y.total });
        }
        run(a, 5); run(b, 5);
        const aa = [], bb = [];
        for (let i = 0; i < 5; i++) {
            if (global.gc) global.gc();
            if (i % 2) { bb.push(run(b, dispatches)); aa.push(run(a, dispatches)); }
            else { aa.push(run(a, dispatches)); bb.push(run(b, dispatches)); }
        }
        const old = median(aa.map(r => r.ms)), next = median(bb.map(r => r.ms));
        console.log(JSON.stringify({
            kind, size, dispatches, runs: 5,
            registrationMs: [median(coldA.map(x => x.register)), median(coldB.map(x => x.register))],
            firstDispatchMs: [median(coldA.map(x => x.first)), median(coldB.map(x => x.first))],
            registrationPlusFirstMs: [median(coldA.map(x => x.total)), median(coldB.map(x => x.total))],
            baselineMs: old, candidateMs: next,
            changePct: (next / old - 1) * 100, baselineNativeCalls: aa[0].nativeCalls,
            candidateNativeCalls: bb[0].nativeCalls, callbacksPerDispatch: a.expected
        }));
    }
}

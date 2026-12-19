// Run: node --expose-gc benchmark/mutation-processing.mjs BASELINE_SOURCE CANDIDATE_SOURCE [size]
// Mock native records isolate mutation normalization, traversal and move pairing.
import assert from "node:assert/strict";
import fs from "node:fs";
import { performance } from "node:perf_hooks";

class MockElement {
    constructor() {
        this.nodeType = 1;
        this.children = [];
        this.parentElement = null;
        this.previousSibling = null;
        this.nextSibling = null;
        this.isConnected = true;
    }
}
globalThis.Element = MockElement;
globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.document = {};
globalThis.MutationObserver = class { observe() {} };
if (!process.argv[2] || !process.argv[3]) throw Error("Provide baseline and candidate source paths");
const load = async path => (await import("data:text/javascript;base64," + fs.readFileSync(path).toString("base64"))).default.constructor;
const baseline = await load(process.argv[2]);
const candidate = await load(process.argv[3]);
const sizes = process.argv[4] ? [Number(process.argv[4])] : [1000, 10000];

function record(target, addedNodes = [], removedNodes = []) {
    return { type: "childList", target, addedNodes, removedNodes, previousSibling: null, nextSibling: null, attributeName: null, oldValue: null };
}

function prepare(kind, size) {
    const from = new MockElement(), to = new MockElement();
    const nodes = Array.from({ length: size }, () => new MockElement());
    if (kind === "add") return { records: [record(to, nodes)], expected: size + 1, moves: 0 };
    if (kind === "remove") return { records: [record(from, [], nodes)], expected: size + 1, moves: 0 };
    if (kind === "move") return {
        records: [record(from, [], nodes), record(to, nodes)], expected: 2 * (size + 1), moves: 2 * size
    };
    if (kind === "unpaired") return {
        records: [record(from, [], nodes), record(to, Array.from({ length: size }, () => new MockElement()))],
        expected: 2 * (size + 1), moves: 0
    };
    if (kind === "wide") {
        const root = new MockElement();
        root.children = nodes;
        return { records: [record(to, [root])], expected: size + 2, moves: 0 };
    }
    if (kind === "deep") {
        for (let i = 1; i < nodes.length; i++) nodes[i - 1].children = [nodes[i]];
        return { records: [record(to, [nodes[0]])], expected: size + 1, moves: 0 };
    }

    const text = { nodeType: 3, parentElement: to, isConnected: true };
    const records = Array.from({ length: size }, (_, i) => ({
        type: i % 2 ? "attributes" : "characterData", target: i % 2 ? to : text,
        addedNodes: [], removedNodes: [], attributeName: "key", oldValue: "old"
    }));
    return { records, expected: size, moves: 0 };
}

function measure(Observer, data, iterations) {
    const observer = new Observer(document);
    let callbacks = 0, moves = 0;
    observer.executeCallbacks = mutation => {
        callbacks++;
        if (mutation.move) moves++;
    };
    const start = performance.now();
    for (let i = 0; i < iterations; i++) observer.processMutations(data.records);
    const ms = performance.now() - start;
    assert.equal(callbacks, data.expected * iterations);
    assert.equal(moves, data.moves * iterations);
    return ms;
}
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
for (const size of sizes) {
    for (const kind of ["add", "remove", "move", "unpaired", "wide", "deep", "attribute-text"]) {
        const data = prepare(kind, size);
        const iterations = size >= 10000 ? 5 : 50;
        measure(baseline, data, 1); measure(candidate, data, 1);
        const aa = [], bb = [];
        for (let i = 0; i < 7; i++) {
            if (global.gc) global.gc();
            if (i % 2) {
                bb.push(measure(candidate, data, iterations));
                aa.push(measure(baseline, data, iterations));
            } else {
                aa.push(measure(baseline, data, iterations));
                bb.push(measure(candidate, data, iterations));
            }
        }
        const old = median(aa), next = median(bb);
        console.log(JSON.stringify({ kind, size, iterations, runs: 7, baselineMs: old, candidateMs: next, changePct: (next / old - 1) * 100 }));
    }
}

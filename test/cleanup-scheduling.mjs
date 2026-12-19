// Run: node test/cleanup-scheduling.mjs [path/to/observer/src/index.js]
// Deterministic browser-style numeric timers and monotonic clock.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
globalThis.document = {};
globalThis.MutationObserver = class { observe() {} };
let now = 0, nextId = 0, scheduled = 0, cancelled = 0;
const timers = new Map();
Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => now } });
globalThis.setTimeout = (callback, delay) => {
    const id = nextId++;
    timers.set(id, { callback, due: now + delay });
    scheduled++;
    return id;
};
globalThis.clearTimeout = id => { if (timers.delete(id)) cancelled++; };
function advance(time) {
    assert.ok(time >= now);
    while (true) {
        const next = [...timers].sort((a, b) => a[1].due - b[1].due)[0];
        if (!next || next[1].due > time) break;
        const [id, timer] = next;
        now = timer.due;
        timers.delete(id);
        timer.callback();
    }
    now = time;
}
const sourceUrl = process.argv[2]
    ? pathToFileURL(resolve(process.argv[2]))
    : new URL("../src/index.js", import.meta.url);
const { default: instance } = await import(sourceUrl);
const Observer = instance.constructor;
const observer = new Observer(document);
const init = (name, o = observer) => o.init({ name, selector: ".field", types: "addedNodes", callback() {} });
for (let i = 0; i < 1000; i++) init("r" + i);
for (let i = 0; i < 1000; i++) observer.uninit("r" + i);
assert.equal(scheduled, 1);
assert.equal(cancelled, 0);
assert.equal(observer.configs.size, 0);
assert.equal(observer.pendingRemovals.size, 1000);
assert.equal(observer.debounceTimer, 0); // valid timer ID, not falsy
advance(500);
observer.uninit("r0"); // duplicate removal extends the deadline, as before
assert.equal(scheduled, 1);
advance(1000);
assert.equal(scheduled, 2);
assert.equal(observer.pendingRemovals.size, 1000);
advance(1499);
assert.equal(observer.pendingRemovals.size, 1000);
advance(1500);
assert.equal(observer.pendingRemovals.size, 0);
assert.equal(observer.configByName.size, 0);
assert.equal(observer.debounceTimer, null);
assert.equal(timers.size, 0);

// Explicit cleanup cancels its timer and is safe to repeat.
init("direct");
observer.uninit("direct");
observer.removeObserver();
assert.equal(cancelled, 1);
assert.equal(timers.size, 0);
assert.equal(observer.debounceTimer, null);
observer.removeObserver();
observer.uninit("unknown");
assert.equal(timers.size, 0);

// A replacement survives deferred cleanup and observers schedule independently.
init("replace");
observer.uninit("replace");
init("replace");
const other = new Observer(document);
init("other", other);
advance(1600);
other.uninit("other");
advance(2500);
assert.equal(observer.configs.size, 1);
assert.equal(observer.configByName.size, 1);
assert.equal(observer.pendingRemovals.size, 0);
assert.equal(other.pendingRemovals.size, 1);
advance(2600);
assert.equal(other.pendingRemovals.size, 0);
observer.uninit("replace");
advance(3600);
assert.equal(observer.configs.size, 0);
assert.equal(timers.size, 0);
console.log("Cleanup scheduling: single timer, trailing deadline and explicit cleanup passed.");

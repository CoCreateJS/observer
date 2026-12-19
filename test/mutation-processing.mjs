// Run: node test/mutation-processing.mjs [path/to/observer/src/index.js]
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

class MockElement {
    constructor(name) {
        this.name = name;
        this.nodeType = 1;
        this.tagName = "DIV";
        this.id = name;
        this.classList = [];
        this.attributes = [];
        this.children = [];
        this.parentElement = null;
        this.previousSibling = null;
        this.nextSibling = null;
        this.isConnected = true;
    }
    matches() { return false; }
}
globalThis.Element = MockElement;
globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.document = {};
globalThis.MutationObserver = class { observe() {} };

const sourceUrl = process.argv[2]
    ? pathToFileURL(resolve(process.argv[2]))
    : new URL("../src/index.js", import.meta.url);
const { default: instance } = await import(sourceUrl);
const Observer = instance.constructor;
function record(target, addedNodes = [], removedNodes = [], previousSibling = null, nextSibling = null) {
    return { type: "childList", target, addedNodes, removedNodes, previousSibling, nextSibling, attributeName: null, oldValue: null };
}

const observer = new Observer(document);
const calls = [];
observer.init({ types: ["addedNodes", "removedNodes"], callback: mutation => calls.push(mutation) });
const a = new MockElement("a"), b = new MockElement("b"), c = new MockElement("c");
const node = new MockElement("item");
const leftText = { nodeType: 3 }, rightText = { nodeType: 3 };
node.parentElement = c;

observer.processMutations([
    record(a, [], [leftText, node, rightText]),
    record(b, [node]),
    record(b, [], [node]),
    record(c, [node])
]);
assert.deepEqual(calls.map(m => [m.type, m.move.from.parentElement.name, m.move.to.parentElement.name]), [
    ["removedNodes", "a", "b"], ["addedNodes", "a", "b"],
    ["removedNodes", "b", "c"], ["addedNodes", "b", "c"]
]);
assert.equal(calls[0].move.from.previousSibling, leftText);
assert.equal(calls[0].move.from.nextSibling, rightText);
assert.deepEqual(calls.map(m => m.mutationId), ["mutation-1", "mutation-2", "mutation-3", "mutation-4"]);

// An addition preceding a removal is not a move, and pairing never crosses native batches.
calls.length = 0;
observer.processMutations([record(a, [node]), record(a, [], [node])]);
assert.equal(calls.length, 2);
assert.ok(calls.every(m => !m.move));
calls.length = 0;
observer.processMutations([record(a, [], [node])]);
observer.processMutations([record(b, [node])]);
assert.equal(calls.length, 2);
assert.ok(calls.every(m => !m.move));

// A single native record may contain both removal and addition.
calls.length = 0;
observer.processMutations([record(a, [node], [node])]);
assert.deepEqual(calls.map(m => m.type), ["addedNodes", "removedNodes"]);
assert.deepEqual(calls[0].move, calls[1].move);

// Traversal captures siblings before visiting callbacks, but reads current children after each callback.
const root = new MockElement("root");
const first = new MockElement("first"), second = new MockElement("second");
const third = new MockElement("third"), child = new MockElement("child");
root.children = [first, second];
const visited = [];
observer.everyElement(root, element => {
    visited.push(element.name);
    if (element === root) root.children.push(third);
    if (element === first) {
        root.children.splice(1, 1);
        first.children.push(child);
    }
});
assert.deepEqual(visited, ["root", "first", "child", "second", "third"]);

console.log("Mutation processing: move pairing, boundaries and live traversal passed.");

// Run: node test/observer-contract.mjs [path/to/observer/src/index.js]
// Mock DOM contract checks; native MutationObserver behavior is tested in Chromium.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

class MockElement {
    constructor(name, classes = [], attributes = []) {
        this.name = name;
        this.nodeType = 1;
        this.tagName = "DIV";
        this.id = name;
        this.classList = classes;
        this.attributes = attributes;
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

function nativeRecord(type, target, overrides = {}) {
    return {
        type, target, addedNodes: [], removedNodes: [],
        previousSibling: null, nextSibling: null,
        attributeName: null, oldValue: null, ...overrides
    };
}

function testMoves() {
    const observer = new Observer(document);
    const origin = new MockElement("origin");
    const destination = new MockElement("destination");
    const first = new MockElement("first");
    const second = new MockElement("second");
    const descendant = new MockElement("descendant");
    const before = new MockElement("before");
    const after = new MockElement("after");
    const left = new MockElement("left");
    const right = new MockElement("right");
    first.children = [descendant];
    descendant.parentElement = first;
    destination.children = [left, first, second, right];
    first.parentElement = second.parentElement = destination;

    const calls = [];
    observer.init([
        { name: "child", types: "childList", callback: mutation => calls.push(mutation) },
        { name: "nodes", types: ["addedNodes", "removedNodes"], callback: mutation => calls.push(mutation) }
    ]);

    const removal = nativeRecord("childList", origin, { removedNodes: [first, second], previousSibling: before, nextSibling: after });
    const addition = nativeRecord("childList", destination, { addedNodes: [first, second], previousSibling: left, nextSibling: right });
    observer.processMutations([removal, addition]);

    assert.deepEqual(calls.map(m => [m.type, m.target.name]), [
        ["childList", "origin"],
        ["removedNodes", "first"], ["removedNodes", "descendant"], ["removedNodes", "second"],
        ["childList", "destination"],
        ["addedNodes", "first"], ["addedNodes", "descendant"], ["addedNodes", "second"]
    ]);
    assert.deepEqual(calls.map(m => m.mutationId), [
        "mutation-1", "mutation-1", "mutation-1", "mutation-1",
        "mutation-2", "mutation-2", "mutation-2", "mutation-2"
    ]);
    assert.equal(calls[1].mutationOrigin, origin);
    assert.equal(calls[5].mutationOrigin, destination);
    assert.equal(calls[1].removedNodes, removal.removedNodes);
    assert.equal(calls[5].addedNodes, addition.addedNodes);
    assert.deepEqual(calls[1].move, {
        movedElement: first, from: { parentElement: origin, previousSibling: before, nextSibling: second },
        to: { parentElement: destination, previousSibling: left, nextSibling: second }, isDescendant: false
    });
    assert.deepEqual(calls[2].move, { ...calls[1].move, isDescendant: true });
    assert.deepEqual(calls[3].move, {
        movedElement: second, from: { parentElement: origin, previousSibling: first, nextSibling: after },
        to: { parentElement: destination, previousSibling: first, nextSibling: right }, isDescendant: false
    });
    assert.deepEqual(calls[5].move, calls[1].move);
    assert.deepEqual(calls[6].move, calls[2].move);
    assert.deepEqual(calls[7].move, calls[3].move);
}

function testAttributeAndText() {
    const observer = new Observer(document);
    const parent = new MockElement("parent", ["active"], [{ name: "key", value: "name" }]);
    const text = { nodeType: 3, parentElement: parent, isConnected: true };
    const detached = { nodeType: 3, parentElement: parent, isConnected: false };
    const calls = [];

    observer.init([
        { types: "attributes", selector: '[key="name"]', attributeFilter: ["key"], callback: mutation => calls.push(mutation) },
        { types: "characterData", selector: ".active", callback: mutation => calls.push(mutation) }
    ]);
    observer.processMutations([
        nativeRecord("attributes", parent, { attributeName: "key", oldValue: "old" }),
        nativeRecord("attributes", parent, { attributeName: "array" }),
        nativeRecord("characterData", text, { oldValue: "previous text" }),
        nativeRecord("characterData", detached)
    ]);

    assert.deepEqual(calls.map(m => [m.type, m.mutationId, m.oldValue]), [
        ["attributes", "mutation-1", "old"],
        ["characterData", "mutation-3", "previous text"]
    ]);
    assert.equal(calls[0].target, parent);
    assert.equal(calls[0].attributeName, "key");
    assert.equal(calls[1].target, text);
    assert.equal(calls[1].mutationOrigin, text);
    assert.equal(calls[1].parentElement, parent);
}

function testDispatchOrder() {
    const observer = new Observer(document);
    const target = new MockElement("item", ["before"]);
    target.matches = selector => selector === "section .after" && target.classList.includes("after");
    const calls = [];
    observer.init([
        { name: "global", types: "addedNodes", callback: () => { calls.push("global"); target.classList = ["after"]; } },
        { name: "before", types: "addedNodes", selector: ".before", callback: () => calls.push("before") },
        { name: "after", types: "addedNodes", selector: ".after", callback: () => calls.push("after") },
        { name: "complex", types: "addedNodes", selector: "section .after", callback: () => calls.push("complex") }
    ]);
    observer.executeCallbacks({ type: "addedNodes", target });
    // Indexed candidates are discovered before global callbacks; complex matching uses the live element.
    assert.deepEqual(calls, ["global", "before", "complex"]);

    const another = new Observer(document);
    const order = [];
    another.init([
        { name: "first", types: "addedNodes", selector: ".after", callback: () => { order.push("first"); another.uninit("next"); } },
        { name: "next", types: "addedNodes", selector: ".after", callback: () => order.push("next") }
    ]);
    another.executeCallbacks({ type: "addedNodes", target });
    clearTimeout(another.debounceTimer);
    another.removeObserver();
    assert.deepEqual(order, ["first"]);
}

function testAttributeFilterMembership() {
    const observer = new Observer(document);
    const target = new MockElement("item", ["active"], [{ name: "array", value: "users" }]);
    target.matches = selector => selector === "main .active";
    const calls = [];

    observer.init([
        { name: "global", types: "attributes", callback: () => calls.push("global") },
        { name: "exact", types: "attributes", selector: ".active", attributeFilter: ["array", "array"], callback: () => calls.push("exact") },
        { name: "wildcard", types: "attributes", selector: ".active", attributeFilter: [], callback: () => calls.push("wildcard") },
        { name: "both", types: "attributes", selector: "[array]", attributeFilter: ["array", ""], callback: () => calls.push("both") },
        { name: "other", types: "attributes", selector: ".active", attributeFilter: ["key"], callback: () => calls.push("other") },
        { name: "complex", types: "attributes", selector: "main .active", attributeFilter: ["array"], callback: () => calls.push("complex") },
        { name: "added", types: "addedNodes", selector: ".active", callback: () => calls.push("added") }
    ]);

    observer.executeCallbacks({ type: "attributes", target, attributeName: "array" });
    assert.deepEqual(calls, ["global", "exact", "wildcard", "both", "complex"]);
    calls.length = 0;
    observer.executeCallbacks({ type: "attributes", target, attributeName: "key" });
    assert.deepEqual(calls, ["global", "wildcard", "other", "both"]);
    calls.length = 0;
    observer.executeCallbacks({ type: "attributes", target, attributeName: "unregistered" });
    assert.deepEqual(calls, ["global", "wildcard", "both"]);
    calls.length = 0;
    observer.executeCallbacks({ type: "addedNodes", target });
    assert.deepEqual(calls, ["added"]);

    const filtered = new Observer(document);
    filtered.init({ types: "attributes", selector: ".active", attributeFilter: ["key"], callback: () => calls.push("unexpected") });
    calls.length = 0;
    filtered.executeCallbacks({ type: "attributes", target, attributeName: "array" });
    assert.deepEqual(calls, []);
}

function testCompoundOrder() {
    const observer = new Observer(document);
    const target = new MockElement("item", ["z", "active", "b", "a"], [
        { name: "array", value: "users" },
        { name: "key", value: "name" }
    ]);
    target.tagName = "INPUT";
    const calls = [];
    const selectors = [
        ["class", ".active"],
        ["compound-tag", "input.active[array]"],
        ["tag", "input"],
        ["compound-id", "input#item.active"],
        ["id", "#item"],
        ["class-order", ".a.z"],
        ["class-z", ".z"],
        ["repeated", ".active.active"],
        ["attribute", "[array]"],
        ["attribute-value", '[array="users"]'],
        ["no-match", "input.inactive[array]"],
        ["list", ".active, input.active[array]"]
    ];
    for (const [name, selector] of selectors) {
        observer.init({ name, types: "addedNodes", selector, callback: () => calls.push(name) });
    }

    observer.executeCallbacks({ type: "addedNodes", target });
    assert.deepEqual(calls, [
        "compound-tag", "tag", "compound-id", "list",
        "id", "class-order", "class-z", "class", "repeated", "attribute", "attribute-value"
    ]);
}

testMoves();
testAttributeAndText();
testDispatchOrder();
testAttributeFilterMembership();
testCompoundOrder();
console.log("Observer contract: move, payload, filtering and dispatch-order checks passed.");

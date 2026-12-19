// Run: node test/large-bucket.mjs [path/to/observer/src/index.js]
// A large index bucket must not be expanded as function arguments.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

globalThis.Node = { ELEMENT_NODE: 1 };
globalThis.document = {};
globalThis.MutationObserver = class { observe() {} };

const sourceUrl = process.argv[2]
    ? pathToFileURL(resolve(process.argv[2]))
    : new URL("../src/index.js", import.meta.url);
const { default: instance } = await import(sourceUrl);
const observer = new instance.constructor(document);
const registrations = 150000;
let callbacks = 0;
const callback = () => callbacks++;
for (let i = 0; i < registrations; i++) {
    observer.init({ types: "addedNodes", selector: ".active", callback });
}

const target = { nodeType: 1, tagName: "DIV", id: "", classList: ["active"], attributes: [] };
observer.executeCallbacks({ type: "addedNodes", target });
assert.equal(callbacks, registrations);
console.log("Large selector bucket: " + callbacks + " callbacks passed.");

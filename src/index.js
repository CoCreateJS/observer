/**
 * A highly optimized MutationObserver wrapper that allows for targeted observation
 * based on CSS selectors, specific attribute filters, and mutation types.
 *
 * It maintains internal maps for tags, IDs, classes, and attributes to minimize
 * the performance overhead of checking mutations against selectors.
 *
 * @class
 * @param {Document|Element} doc - The root DOM element to observe.
 */
function observer(doc) {
    /** @type {number} Unique index counter for callback IDs. */
    this.index = 0;

    /** @type {number} Unique index counter for native mutation records. */
    this.mutationIndex = 0;
    this.selectorIndex = 0;

    /** @type {Map<string, object>} Map of configuration objects by their generated ID. */
    this.configs = new Map();

    /** @type {Map<string, object>} Map of configuration objects by their user-provided name. */
    this.configByName = new Map();

    // Each mutation type has independent selector indexes.
    for (const type of mutationTypes) {
        this[type] = createIndex();
    }
    this.attributes.attributeFilter = new Map();

    // Index membership is retained only for named, removable registrations.
    this.pendingRemovals = new Map();

    // Initialize the native MutationObserver
    const observer = new MutationObserver((mutationsList) => {
        requestAnimationFrame(() => {
            this.processMutations(mutationsList);
        });
    });

    // Start observing the target document/element
    observer.observe(doc, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeOldValue: true,
        characterData: true,
        characterDataOldValue: true
    });
}

function createIndex() {
    return {
        undefined: [],
        complexSelectors: new Map(),
        compounds: new Map(),
        tagName: new Map(),
        id: new Map(),
        class: new Map(),
        attribute: new Map()
    };
}

const mutationTypes = ["childList", "addedNodes", "removedNodes", "attributes", "characterData"];
const indexLocations = Symbol("indexLocations");
const complexAnchorThreshold = 1000;

function addIndexEntry(index, key, entry, locations) {
    let bucket = index.get(key);
    if (bucket) {
        bucket.push(entry);
    } else {
        bucket = [entry];
        index.set(key, bucket);
    }
    if (locations) locations.push(index, key);
    return bucket;
}

/**
 * Initializes the observer with the provided configuration(s).
 * Parses selectors and distributes configurations into the internal optimized maps.
 *
 * @param {object|object[]} config - The configuration object or an array of configuration objects.
 * @param {string} [config.name] - The unique name of the observer (used for un-init).
 * @param {string|string[]} config.types - The MutationObserver type(s) to observe (e.g., 'childList', 'attributes', 'addedNodes', 'removedNodes').
 * @param {string[]} [config.attributeFilter] - The attributes to observe (only used for 'attributes' mutations).
 * @param {string} [config.selector] - The CSS selector to target elements.
 * @param {function} config.callback - The callback function to execute when mutations occur.
 * @returns {void}
 * @public
 * @environment client
 */
observer.prototype.init = function (config) {
    if (!Array.isArray(config)) {
        config = [config];
    }

    for (const conf of config) {
        if (!conf.types || !conf.types.length || !conf.callback) {
            console.error(
                "Invalid observer configuration: Missing types or callback."
            );
            return;
        }

        // Generate a unique internal ID for this configuration
        conf.id = "cbId" + ++this.index;

        if (!Array.isArray(conf.types)) {
            conf.types = [conf.types];
        }

        this.configs.set(conf.id, conf);
        let locations;
        if (conf.name) {
            this.configByName.set(conf.name, conf);
            locations = conf[indexLocations] = [];
        }

        if (conf.selector) {
            this.parseSelector(conf, true);
        } else {
            // If no selector is provided, add to the 'undefined' bucket (global listener)
            conf.types.forEach((type) => {
                const bucket = this[type].undefined;
                bucket.push(conf);
                if (locations) locations.push(bucket, undefined);
            });
        }

        // Handle specific attribute filters if applicable
        if (conf.types.includes("attributes")) {
            let attributeFilter = conf.attributeFilter;
            if (!attributeFilter || !attributeFilter.length) {
                attributeFilter = [""];
            }

            let targetMap = this.attributes.attributeFilter;
            for (let i = 0; i < attributeFilter.length; i++) {
                const attributeName = attributeFilter[i];
                addIndexEntry(targetMap, attributeName, conf.id, locations);
            }
        }

        // Keep only the occupied location slots, not the growing array's spare capacity.
        if (locations) conf[indexLocations] = locations.slice();
    }
};

/**
 * Parses a CSS selector string into optimized buckets (ID, Class, Tag, Attribute).
 * Complex selectors that cannot be easily bucketed are marked for slower `matches()` execution.
 *
 * @param {object} config - The configuration object containing the selector string.
 * @returns {void}
 * @public
 * @environment client
 */
observer.prototype.parseSelector = function (config, initializing = false) {
    const complexSelectors = [];
    const compoundSelectors = [];
    const locations = config[indexLocations];

    for (const selector of splitSelectorList(config.selector)) {
        const parts = parseSimpleSelector(selector);
        if (!parts) {
            complexSelectors.push(selector);
            continue;
        }

        // Direct IDs need no per-selector order: callback order follows init order.
        // An explicit later parse retains its own insertion order.
        const order = initializing ? this.index : this.index + 0.5;
        const sequence = initializing ? 0 : ++this.selectorIndex;
        if (parts.length === 2) {
            compoundSelectors.push({ entry: initializing ? config.id : { id: config.id, order, sequence }, parts });
        } else {
            const entry = { id: config.id, selector, order, parts };
            if (!initializing) entry.sequence = sequence;
            compoundSelectors.push({ entry, parts });
        }
    }

    // Only track complex callbacks that may occur in more than one bucket entry.
    if (complexSelectors.length) {
        config.deduplicateComplex = complexSelectors.length > 1 ||
            (config.types.length > 1 && new Set(config.types).size !== config.types.length);
    }

    const observerTypes = config.types.length > 1 ? new Set(config.types) : config.types;
    for (const observerType of observerTypes) {
        const targetMap = this[observerType];

        for (const selector of complexSelectors) {
            addIndexEntry(targetMap.complexSelectors, selector, config.id, locations);
        }

        for (const { entry, parts } of compoundSelectors) {
            if (parts.length === 2) {
                addIndexEntry(targetMap[parts[0]], parts[1], entry, locations);
                continue;
            }
            let metadata = targetMap.compounds.get(entry.selector);
            if (!metadata) {
                metadata = { parts, anchor: selectAnchor(parts, targetMap), count: 0, index: targetMap.compounds };
                targetMap.compounds.set(entry.selector, metadata);
            }
            metadata.count++;
            const anchor = metadata.anchor;
            addIndexEntry(targetMap[metadata.parts[anchor]], metadata.parts[anchor + 1],
                { ...entry, parts: metadata.parts, metadata }, locations);
        }
    }
};

const anchorPriority = { id: 0, class: 1, attribute: 2, tagName: 3 };

function selectAnchor(parts, index) {
    let anchor = 0;
    let size = index[parts[0]].get(parts[1])?.length || 0;
    for (let i = 2; i < parts.length; i += 2) {
        const nextSize = index[parts[i]].get(parts[i + 1])?.length || 0;
        if (nextSize < size || (nextSize === size && anchorPriority[parts[i]] < anchorPriority[parts[anchor]])) {
            anchor = i;
            size = nextSize;
        }
    }
    return anchor;
}

// Verify the complete compound against the pre-callback element snapshot.
// The earliest matching property reproduces the previous bucket traversal order.
function matchIndexed(buckets, tag, id, classes, attributes) {
    const registrations = [];
    let compound = false;
    for (let i = 0; i < buckets.length; i += 2) {
        for (const entry of buckets[i]) {
            if (entry.parts) compound = true;
            registrations.push(entry);
        }
    }
    if (!compound) return registrations;

    const ranks = {
        tagName: new Map(), id: new Map(), class: new Map(), attribute: new Map()
    };
    let rank = 0;
    if (tag) ranks.tagName.set(tag, rank++);
    if (id) ranks.id.set(id, rank++);
    if (classes) {
        for (const name of classes) ranks.class.set(name, rank++);
    }
    if (attributes) {
        for (let i = 0; i < attributes.length; i++) {
            const attribute = attributes[i];
            ranks.attribute.set(attribute.name, rank++);
            ranks.attribute.set(`${attribute.name}="${attribute.value}"`, rank++);
        }
    }

    // A shared compound only needs one verification.
    const first = registrations[0];
    if (first.parts && registrations.every(entry => entry.selector === first.selector)) {
        if (getFirstRank(first.parts, ranks) === -1) registrations.length = 0;
        else if (buckets.length > 2) mergeCompoundBuckets(registrations, buckets);
        return registrations;
    }

    // Simple entries already match their bucket. Compound entries may need to move
    // to an earlier property rank before callbacks are invoked.
    const verified = new Map();
    const ranked = [];
    for (let i = 0; i < buckets.length; i += 2) {
        for (const entry of buckets[i]) {
            let first = buckets[i + 1];
            if (entry.parts) {
                first = verified.get(entry.selector);
                if (first === undefined) {
                    first = getFirstRank(entry.parts, ranks);
                    verified.set(entry.selector, first);
                }
                if (first === -1) continue;
            }
            (ranked[first] ||= []).push(entry);
        }
    }

    registrations.length = 0;
    for (const entries of ranked) {
        if (!entries) continue;
        for (let i = 1; i < entries.length; i++) {
            if (compareRegistrationOrder(entries[i - 1], entries[i]) > 0) {
                entries.sort(compareRegistrationOrder);
                break;
            }
        }
        for (const entry of entries) registrations.push(entry);
    }
    return registrations;
}

// Each bucket is already in registration order. Merge only the matching buckets.
function mergeCompoundBuckets(registrations, buckets) {
    registrations.length = 0;
    const positions = new Array(buckets.length / 2).fill(0);
    while (true) {
        let next, selected = -1;
        for (let i = 0; i < positions.length; i++) {
            const entry = buckets[i * 2][positions[i]];
            if (entry && (!next || compareRegistrationOrder(entry, next) < 0)) {
                next = entry;
                selected = i;
            }
        }
        if (selected === -1) return;
        registrations.push(next);
        positions[selected]++;
    }
}

function compareRegistrationOrder(a, b) {
    if (typeof a === "string") {
        if (typeof b === "string") return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
        return Number(a.slice(4)) - b.order;
    }
    if (typeof b === "string") return a.order - Number(b.slice(4));
    return a.order - b.order || (a.sequence || 0) - (b.sequence || 0);
}

function getFirstRank(parts, ranks) {
    let first = Infinity;
    for (let i = 0; i < parts.length; i += 2) {
        const position = ranks[parts[i]].get(parts[i + 1]);
        if (position === undefined) return -1;
        if (position < first) first = position;
    }
    return first;
}

// Only optimize chains of plain ASCII compounds. Anything ambiguous remains native-only.
const plainCompound = /^(?:[a-zA-Z][\w-]*)?(?:#[a-zA-Z_][\w-]*)?(?:\.[a-zA-Z_][\w-]*)*(?:\[[a-zA-Z_][\w-]*\])?$/;

function getComplexAnchor(selector) {
    const compounds = selector.split(/[ \t\r\n\f]*[>+~][ \t\r\n\f]*|[ \t\r\n\f]+/);
    if (compounds.length < 2 || compounds.some(part => !part || !plainCompound.test(part))) return;

    const parts = parseSimpleSelector(compounds[compounds.length - 1]);
    if (!parts) return;

    let anchor = 0;
    for (let i = 2; i < parts.length; i += 2) {
        if (anchorPriority[parts[i]] < anchorPriority[parts[anchor]]) anchor = i;
    }
    return { type: parts[anchor], name: parts[anchor + 1] };
}

function matchesAnchor(target, anchor) {
    if (anchor.type === "tagName") return target.tagName?.toLowerCase() === anchor.name;

    // ID and class matching may be ASCII case-insensitive in a quirks-mode document.
    if (anchor.type === "id" || anchor.type === "class") {
        if (target.ownerDocument?.compatMode === "BackCompat") return true;
        if (anchor.type === "id") return target.id === anchor.name;
        const classes = target.classList;
        return classes?.contains ? classes.contains(anchor.name) : classes?.includes(anchor.name);
    }

    if (target.hasAttribute) return target.hasAttribute(anchor.name);
    for (const attribute of target.attributes || []) {
        if (attribute.name === anchor.name) return true;
    }
    return false;
}

function splitSelectorList(selector) {
    const selectors = [];
    let start = 0;
    let brackets = 0;
    let parentheses = 0;
    let quote = "";

    for (let i = 0; i < selector.length; i++) {
        const char = selector[i];
        if (char === "\\") {
            i++;
        } else if (quote) {
            if (char === quote) quote = "";
        } else if (char === "'" || char === '"') {
            quote = char;
        } else if (char === "[") {
            brackets++;
        } else if (char === "]") {
            brackets--;
        } else if (char === "(") {
            parentheses++;
        } else if (char === ")") {
            parentheses--;
        } else if (char === "," && !brackets && !parentheses) {
            selectors.push(selector.slice(start, i).trim());
            start = i + 1;
        }
    }

    selectors.push(selector.slice(start).trim());
    return selectors;
}

function parseSimpleSelector(selector) {
    const match = /^([a-zA-Z][\w-]*)?(#[\w-]+)?((?:\.[\w-]+)*)(\[[^\]]+\])?$/.exec(selector);
    if (!match) return;

    const parts = [];
    if (match[1]) parts.push("tagName", match[1].toLowerCase());
    if (match[2]) parts.push("id", match[2].slice(1));
    if (match[3]) {
        for (const name of match[3].slice(1).split(".")) {
            parts.push("class", name);
        }
    }
    if (match[4]) {
        const attribute = /^([\w-]+)(?:\s*=\s*(?:"([^"\\]*)"|'([^'\\]*)'|([^\s"'\\=]+)))?$/.exec(match[4].slice(1, -1));
        if (!attribute) return;
        const value = attribute[2] ?? attribute[3] ?? attribute[4];
        parts.push("attribute", value === undefined ? attribute[1] : `${attribute[1]}="${value}"`);
    }

    return parts.length ? parts : undefined;
}

/**
 * Processes the list of mutations received from the native MutationObserver.
 * Normalizes mutation objects and delegates processing to specific handlers
 * (childList, attributes, etc.).
 *
 * @param {MutationRecord[]} mutationsList - Array of MutationRecords.
 * @returns {void}
 * @public
 * @environment client
 */
observer.prototype.processMutations = function (mutationsList) {
    const moves = findMoves(mutationsList);

    for (const mutation of mutationsList) {
        const mutationId = `mutation-${++this.mutationIndex}`;
        const type = mutation.type;

        if (type === "characterData" && !mutation.target.isConnected) continue;
        if (type !== "childList" && type !== "attributes" && type !== "characterData") continue;

        this.executeCallbacks(createMutation(mutation.target, mutation, type, mutationId));

        if (type === "childList") {
            dispatchNodes(this, mutation, "addedNodes", mutationId, moves?.added);
            dispatchNodes(this, mutation, "removedNodes", mutationId, moves?.removed);
        }
    }
};

function createMutation(node, mutation, type, mutationId) {
    return {
        mutationId,
        type,
        target: node,
        mutationOrigin: mutation.target,
        parentElement: node.parentElement,
        previousSibling: node.previousSibling,
        nextSibling: node.nextSibling,
        attributeName: mutation.attributeName,
        oldValue: mutation.oldValue,
        addedNodes: mutation.addedNodes,
        removedNodes: mutation.removedNodes
    };
}

// Native mutation siblings describe the boundaries of the node list.
function createPosition(nodes, index, mutation) {
    return {
        parentElement: mutation.target,
        previousSibling: index > 0 ? nodes[index - 1] : mutation.previousSibling,
        nextSibling: index < nodes.length - 1 ? nodes[index + 1] : mutation.nextSibling
    };
}

function setRecordMove(recordMoves, mutation, node, move) {
    let moves = recordMoves.get(mutation);
    if (!moves) recordMoves.set(mutation, moves = new Map());
    moves.set(node, move);
}

function findMoves(mutationsList) {
    // Pure additions, pure removals and non-child-list batches cannot contain a move.
    let hasRemoval = false;
    let possibleMove = false;
    for (const mutation of mutationsList) {
        if (mutation.type !== "childList") continue;
        if (mutation.removedNodes.length) hasRemoval = true;
        if (hasRemoval && mutation.addedNodes.length) {
            possibleMove = true;
            break;
        }
    }
    if (!possibleMove) return;

    const removed = new WeakMap();
    const added = new WeakMap();
    const pending = new Map();

    // Pair only nodes removed and subsequently added in this native batch.
    for (const mutation of mutationsList) {
        if (mutation.type !== "childList") continue;

        const removedNodes = mutation.removedNodes;
        for (let i = 0; i < removedNodes.length; i++) {
            const node = removedNodes[i];
            if (!(node instanceof Element)) continue;

            let removals = pending.get(node);
            if (!removals) pending.set(node, removals = []);
            removals.push({ mutation, index: i });
        }

        const addedNodes = mutation.addedNodes;
        for (let i = 0; i < addedNodes.length && pending.size; i++) {
            const node = addedNodes[i];
            if (!(node instanceof Element)) continue;

            const removals = pending.get(node);
            if (!removals?.length) continue;

            const removal = removals.shift();
            if (!removals.length) pending.delete(node);

            const move = {
                movedElement: node,
                from: createPosition(removal.mutation.removedNodes, removal.index, removal.mutation),
                to: createPosition(addedNodes, i, mutation)
            };

            setRecordMove(removed, removal.mutation, node, move);
            setRecordMove(added, mutation, node, move);
        }
    }

    return { added, removed };
}

function dispatchNodes(observer, mutation, type, mutationId, recordMoves) {
    const moves = recordMoves?.get(mutation);
    for (const node of mutation[type]) {
        if (!(node instanceof Element)) continue;
        const move = moves?.get(node);
        observer.everyElement(node, element => {
            const data = createMutation(element, mutation, type, mutationId);
            if (move) data.move = { ...move, isDescendant: element !== move.movedElement };
            observer.executeCallbacks(data);
        });
    }
}

/**
 * Traverses an element and all its descendants (depth-first), executing a callback for each.
 *
 * @param {Element} el - The root element to traverse.
 * @param {function} callback - The function to execute for each element.
 * @returns {void}
 * @public
 * @environment client
 */
observer.prototype.everyElement = function everyElement(el, callback) {
    let stack;
    let current = el;

    while (current) {
        callback(current);

        const children = current.children;
        if (children.length) {
            if (children.length > 1) {
                if (!stack) stack = [];
                for (let i = children.length - 1; i > 0; i--) stack.push(children[i]);
            }
            current = children[0];
        } else {
            current = stack?.pop();
        }
    }
};

function collectBucket(buckets, index, key, rank) {
    const bucket = index.get(key);
    if (bucket) buckets.push(bucket, rank);
}

/**
 * Executes the registered callbacks for a specific mutation.
 * Uses the optimized maps (tag, id, class) to quickly identify which configs match the target.
 *
 * @param {object} mutation - The mutation object (normalized or native).
 * @returns {void}
 * @public
 * @environment client
 */
observer.prototype.executeCallbacks = function (mutation) {
    try {
        let target = mutation.target;
        if (target?.nodeType !== Node.ELEMENT_NODE) target = target?.parentElement;
        if (target?.nodeType !== Node.ELEMENT_NODE) return;

        const targetMap = this[mutation.type];
        if (!targetMap) return;
        const tag = target.tagName?.toLowerCase();
        const id = target.id;
        const classes = target.classList;
        const attributes = target.attributes;
        let attributeCallbackIds;

        // Keep the eligible callback IDs as a set for constant-time membership checks.
        if (mutation.type === "attributes") {
            const exact = targetMap.attributeFilter.get(mutation.attributeName);
            const wildcard = targetMap.attributeFilter.get("");
            if (!exact?.length && !wildcard?.length) return;

            attributeCallbackIds = new Set(exact || wildcard);
            if (exact && wildcard && exact !== wildcard) {
                for (const id of wildcard) attributeCallbackIds.add(id);
            }
        }

        const buckets = [];
        let rank = 0;

        // Collect indexed candidates in tag, ID, class and attribute order.
        if (tag) collectBucket(buckets, targetMap.tagName, tag, rank++);
        if (id) collectBucket(buckets, targetMap.id, id, rank++);
        if (classes) {
            for (const name of classes) collectBucket(buckets, targetMap.class, name, rank++);
        }
        if (attributes) {
            for (let i = 0; i < attributes.length; i++) {
                const attribute = attributes[i];
                collectBucket(buckets, targetMap.attribute, attribute.name, rank++);
                collectBucket(buckets, targetMap.attribute, `${attribute.name}="${attribute.value}"`, rank++);
            }
        }

        const matchingRegistrations = matchIndexed(buckets, tag, id, classes, attributes);

        const executedConfigIds = new Set(); // Track executed config IDs to prevent duplicates

        // A. Execute callbacks for 'undefined' selectors (Global listeners) - Fastest
        const undefinedConfigs = targetMap.undefined;
        if (undefinedConfigs) {
            for (const config of undefinedConfigs) {
                if (
                    mutation.type === "attributes" &&
                    !attributeCallbackIds.has(config.id)
                )
                    continue;

                executedConfigIds.add(config.id);
                config.callback(mutation);
            }
        }

        for (const registration of matchingRegistrations) {
            const configId = typeof registration === "string" ? registration : registration.id;
            if (
                executedConfigIds.has(configId) ||
                (mutation.type === "attributes" &&
                    !attributeCallbackIds.has(configId))
            ) continue;

            const config = this.configs.get(configId);
            if (config) {
                executedConfigIds.add(config.id);
                config.callback(mutation);
            }
        }

        // C. Execute callbacks for complex selectors (using matches()) - Slowest
        const complexSelectors = targetMap.complexSelectors;
        if (complexSelectors) {
            const filterComplex = complexSelectors.size >= complexAnchorThreshold;
            for (const [selector, configIds] of complexSelectors) {
                if (filterComplex) {
                    if (configIds.anchor === undefined) configIds.anchor = getComplexAnchor(selector) || null;
                    if (configIds.anchor && !matchesAnchor(target, configIds.anchor)) continue;
                }
                for (const configId of configIds) {
                    if (
                        executedConfigIds.has(configId) ||
                        (mutation.type === "attributes" &&
                            !attributeCallbackIds.has(configId))
                    ) {
                        continue;
                    }

                    if (target.matches(selector)) {
                        const config = this.configs.get(configId);
                        if (config) {
                            if (config.deduplicateComplex) {
                                executedConfigIds.add(configId);
                            }
                            config.callback(mutation);
                        }
                    }
                }
            }
        }
    } catch(error) {
        // Fail silently or log error as needed
    }
};

/**
 * Uninitializes a specific observer configuration by its name.
 * Schedules a cleanup (debounced) to remove unused internal map entries.
 *
 * @param {string} name - The name of the observer configuration to remove.
 * @returns {void}
 * @public
 * @environment client
 */
observer.prototype.uninit = function (name) {
    const config = this.configByName.get(name);
    if (!config) {
        return;
    }

    if (!this.pendingRemovals.has(config.id)) {
        this.pendingRemovals.set(config.id, { name, locations: config[indexLocations] || [] });
        delete config[indexLocations];
    }
    this.configs.delete(config.id);

    // Keep one timer per observer. Later removals move the trailing deadline.
    this.cleanupDeadline = performance.now() + 1000;
    if (this.debounceTimer == null) {
        const cleanup = () => {
            const remaining = this.cleanupDeadline - performance.now();
            if (remaining > 0) {
                this.debounceTimer = setTimeout(cleanup, Math.ceil(remaining));
                return;
            }
            this.debounceTimer = null;
            this.removeObserver();
        };
        this.debounceTimer = setTimeout(cleanup, 1000);
    }
};

/**
 * Cleans up internal data structures by removing references to uninitialized observers.
 * Removes recorded keys directly, or sweeps affected indexes for large batches.
 *
 * @returns {void}
 * @public
 * @environment client
 */
observer.prototype.removeObserver = function () {
    // Explicit cleanup also releases the scheduled timer.
    if (this.debounceTimer != null) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
    }
    const removedIds = this.pendingRemovals;
    if (!removedIds.size) return;

    // No active registrations remain: clear the existing indexes in place.
    if (!this.configs.size) {
        for (const type of mutationTypes) {
            for (const index of Object.values(this[type])) {
                if (Array.isArray(index)) index.length = 0;
                else index.clear();
            }
        }
        this.configByName.clear();
        removedIds.clear();
        return;
    }

    const indexes = new Map();
    const scan = removedIds.size >= this.configs.size;

    for (const [id, { name, locations }] of removedIds) {
        for (let i = 0; i < locations.length; i += 2) {
            const index = locations[i];
            if (scan) {
                indexes.set(index, null);
            } else {
                let keys = indexes.get(index);
                if (!keys) indexes.set(index, keys = new Set());
                keys.add(locations[i + 1]);
            }
        }

        if (this.configByName.get(name)?.id === id) {
            this.configByName.delete(name);
        }
    }

    for (const [index, keys] of indexes) {
        if (Array.isArray(index)) {
            removeRegistrations(index, removedIds);
            continue;
        }
        for (const key of keys || index.keys()) {
            const bucket = index.get(key);
            if (!bucket) continue;
            removeRegistrations(bucket, removedIds);
            if (!bucket.length) index.delete(key);
        }
    }
    removedIds.clear();
};

function removeRegistrations(entries, removedIds) {
    let write = 0;
    for (let read = 0; read < entries.length; read++) {
        const entry = entries[read];
        if (removedIds.has(typeof entry === "string" ? entry : entry.id)) {
            const metadata = entry.metadata;
            if (metadata && --metadata.count === 0) metadata.index.delete(entry.selector);
            continue;
        }
        if (write !== read) entries[write] = entry;
        write++;
    }
    entries.length = write;
}

export default new observer(document);

/**
 * Register a components init function & observe selector. The init function will be fired immedietly after detection of selector.
 *
 * @module observer
 * @environment client
 */

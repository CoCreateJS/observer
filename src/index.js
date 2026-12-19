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
    for (const type of ["childList", "addedNodes", "removedNodes", "attributes", "characterData"]) {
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
        tagName: new Map(),
        id: new Map(),
        class: new Map(),
        attribute: new Map()
    };
}

const indexLocations = Symbol("indexLocations");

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
            this.parseSelector(conf);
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
observer.prototype.parseSelector = function (config) {
    const complexSelectors = [];
    const compoundSelectors = [];
    const locations = config[indexLocations];

    for (const selector of splitSelectorList(config.selector)) {
        const parts = parseSimpleSelector(selector);
        if (!parts) {
            complexSelectors.push(selector);
            continue;
        }

        compoundSelectors.push({ id: config.id, selector, parts, order: ++this.selectorIndex });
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
            const bucket = addIndexEntry(targetMap.complexSelectors, selector, config.id, locations);
            if (bucket.length === 1) bucket.anchor = getComplexAnchor(selector);
        }

        for (const registration of compoundSelectors) {
            const anchor = selectAnchor(registration.parts, targetMap);
            addIndexEntry(targetMap[anchor.type], anchor.name, registration, locations);
        }
    }
};

const anchorPriority = { id: 0, class: 1, attribute: 2, tagName: 3 };

function selectAnchor(parts, index) {
    let anchor = parts[0];
    let size = index[anchor.type].get(anchor.name)?.length || 0;
    for (let i = 1; i < parts.length; i++) {
        const part = parts[i];
        const nextSize = index[part.type].get(part.name)?.length || 0;
        if (nextSize < size || (nextSize === size && anchorPriority[part.type] < anchorPriority[anchor.type])) {
            anchor = part;
            size = nextSize;
        }
    }
    return anchor;
}

// Verify the complete compound against the pre-callback element snapshot.
// The earliest matching property reproduces the previous bucket traversal order.
function matchIndexed(registrations, tag, id, classes, attributes) {
    if (!registrations.some(registration => registration.parts.length > 1)) return;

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
        for (const attribute of Array.from(attributes)) {
            ranks.attribute.set(attribute.name, rank++);
            ranks.attribute.set(`${attribute.name}="${attribute.value}"`, rank++);
        }
    }

    // A shared selector bucket only needs one verification, and its order is already correct.
    const firstRegistration = registrations[0];
    if (registrations.every(registration => registration.selector === firstRegistration.selector)) {
        if (getFirstRank(firstRegistration.parts, ranks) === -1) registrations.length = 0;
        return;
    }

    const order = new Map();
    let write = 0;
    let previousRank = -1;
    let previousOrder = -1;
    let sort = false;

    for (const registration of registrations) {
        let first = order.get(registration.selector);
        if (first === undefined) {
            first = getFirstRank(registration.parts, ranks);
            order.set(registration.selector, first);
        }
        if (first === -1) continue;

        if (first < previousRank || (first === previousRank && registration.order < previousOrder)) sort = true;
        previousRank = first;
        previousOrder = registration.order;
        registrations[write++] = registration;
    }
    registrations.length = write;
    if (sort) {
        registrations.sort((a, b) => order.get(a.selector) - order.get(b.selector) || a.order - b.order);
    }
}

function getFirstRank(parts, ranks) {
    let first = Infinity;
    for (const part of parts) {
        const position = ranks[part.type].get(part.name);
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

    let anchor = parts[0];
    for (const part of parts) {
        if (anchorPriority[part.type] < anchorPriority[anchor.type]) anchor = part;
    }
    return anchor;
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
    if (match[1]) parts.push({ type: "tagName", name: match[1].toLowerCase() });
    if (match[2]) parts.push({ type: "id", name: match[2].slice(1) });
    if (match[3]) {
        for (const name of match[3].slice(1).split(".")) {
            parts.push({ type: "class", name });
        }
    }
    if (match[4]) {
        const attribute = /^([\w-]+)(?:\s*=\s*(?:"([^"\\]*)"|'([^'\\]*)'|([^\s"'\\=]+)))?$/.exec(match[4].slice(1, -1));
        if (!attribute) return;
        const value = attribute[2] ?? attribute[3] ?? attribute[4];
        parts.push({
            type: "attribute",
            name: value === undefined ? attribute[1] : `${attribute[1]}="${value}"`
        });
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
    /**
     * Creates a normalized mutation object tailored for the callback.
     * @param {Node} node - The target node.
     * @param {MutationRecord} mutation - The original mutation record.
     * @param {string} type - The type of mutation (e.g., 'addedNodes').
     * @returns {object} The normalized mutation object.
 * @private
 * @environment client
 */
    const createMutation = (node, mutation, type, mutationId) => {
        return {
            mutationId: mutationId,
            type: type,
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
    };

    /**
     * Reconstructs a node's position within a child-list mutation. Native
     * previous/next sibling values describe the mutation boundaries, so nodes
     * inside a multi-node mutation use their adjacent mutation nodes.
 * @private
 * @environment client
 */
    const createPosition = (node, nodes, mutation) => {
        const index = Array.prototype.indexOf.call(nodes, node);
        return {
            parentElement: mutation.target,
            previousSibling:
                index > 0 ? nodes[index - 1] : mutation.previousSibling,
            nextSibling:
                index > -1 && index < nodes.length - 1
                    ? nodes[index + 1]
                    : mutation.nextSibling
        };
    };

    const removedMoves = new WeakMap();
    const addedMoves = new WeakMap();
    const pendingRemovals = new Map();

    const setRecordMove = (recordMoves, mutation, node, move) => {
        let moves = recordMoves.get(mutation);
        if (!moves) {
            moves = new Map();
            recordMoves.set(mutation, moves);
        }
        moves.set(node, move);
    };

    const getRecordMove = (recordMoves, mutation, node) => {
        return recordMoves.get(mutation)?.get(node);
    };

    // Pair only nodes removed and subsequently added in this native batch.
    for (const mutation of mutationsList) {
        if (mutation.type !== "childList") continue;

        for (const removedNode of mutation.removedNodes) {
            if (!(removedNode instanceof Element)) continue;

            let removals = pendingRemovals.get(removedNode);
            if (!removals) {
                removals = [];
                pendingRemovals.set(removedNode, removals);
            }
            removals.push({
                mutation,
                from: createPosition(
                    removedNode,
                    mutation.removedNodes,
                    mutation
                )
            });
        }

        for (const addedNode of mutation.addedNodes) {
            if (!(addedNode instanceof Element)) continue;

            const removals = pendingRemovals.get(addedNode);
            if (!removals?.length) continue;

            const removal = removals.shift();
            if (!removals.length) pendingRemovals.delete(addedNode);

            const move = {
                movedElement: addedNode,
                from: removal.from,
                to: createPosition(
                    addedNode,
                    mutation.addedNodes,
                    mutation
                )
            };

            setRecordMove(
                removedMoves,
                removal.mutation,
                addedNode,
                move
            );
            setRecordMove(addedMoves, mutation, addedNode, move);
        }
    }

    for (const mutation of mutationsList) {
        const mutationId = `mutation-${++this.mutationIndex}`;

        switch (mutation.type) {
            case "childList":
                this.executeCallbacks(
                    createMutation(
                        mutation.target,
                        mutation,
                        mutation.type,
                        mutationId
                    )
                );

                // Handle Added Nodes
                if (mutation.addedNodes.length > 0) {
                    for (const addedNode of mutation.addedNodes) {
                        if (addedNode instanceof Element) {
                            const move = getRecordMove(
                                addedMoves,
                                mutation,
                                addedNode
                            );

                            // Recursively check added node and its children
                            this.everyElement(addedNode, (el) => {
                                const mutationObject = createMutation(
                                    el,
                                    mutation,
                                    "addedNodes",
                                    mutationId
                                );

                                if (move) {
                                    mutationObject.move = {
                                        ...move,
                                        isDescendant: el !== move.movedElement
                                    };
                                }

                                this.executeCallbacks(mutationObject);
                            });
                        }
                    }
                }

                // Handle Removed Nodes
                if (mutation.removedNodes.length > 0) {
                    for (const removedNode of mutation.removedNodes) {
                        if (removedNode instanceof Element) {
                            const move = getRecordMove(
                                removedMoves,
                                mutation,
                                removedNode
                            );

                            // Recursively check removed node and its children
                            this.everyElement(removedNode, (el) => {
                                const mutationObject = createMutation(
                                    el,
                                    mutation,
                                    "removedNodes",
                                    mutationId
                                );

                                if (move) {
                                    mutationObject.move = {
                                        ...move,
                                        isDescendant: el !== move.movedElement
                                    };
                                }

                                this.executeCallbacks(mutationObject);
                            });
                        }
                    }
                }
                break;
            case "attributes":
                this.executeCallbacks(
                    createMutation(
                        mutation.target,
                        mutation,
                        mutation.type,
                        mutationId
                    )
                );
                break;

            case "characterData":
                if (mutation.target.isConnected) {
                    this.executeCallbacks(
                        createMutation(
                            mutation.target,
                            mutation,
                            mutation.type,
                            mutationId
                        )
                    );
                }
                break;
        }
    }
};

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
    const stack = [el];

    while (stack.length > 0) {
        const currentNode = stack.pop();

        callback(currentNode);

        if (currentNode.children.length) {
            const children = currentNode.children;
            for (let i = children.length - 1; i >= 0; i--) {
                stack.push(children[i]);
            }
        }
    }
};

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
        // Ensure we are dealing with an Element node
        if (target && target.nodeType !== Node.ELEMENT_NODE) {
            target = target.parentElement;
            if (target && target.nodeType !== Node.ELEMENT_NODE) {
                return;
            }
        }

        const targetMap = this[mutation.type];
        const tag = target.tagName && target.tagName.toLowerCase();
        const id = target.id;
        const classes = target.classList;
        const attributes = target.attributes;
        let attributeCallbackIds;

        // Keep the eligible callback IDs as a set for constant-time membership checks.
        if (mutation.type === "attributes") {
            attributeCallbackIds = new Set([
                ...(targetMap.attributeFilter.get(mutation.attributeName) || []),
                ...(targetMap.attributeFilter.get("") || [])
            ]);
            if (!attributeCallbackIds.size) return;
        }

        const matchingRegistrations = [];

        // 1. Collect potential matches from Tag Name map
        if (tag && targetMap.tagName.has(tag)) {
            matchingRegistrations.push(...targetMap.tagName.get(tag));
        }

        // 2. Collect potential matches from ID map
        if (id && targetMap.id.has(id)) {
            matchingRegistrations.push(...targetMap.id.get(id));
        }

        // 3. Collect potential matches from Class map
        if (classes) {
            for (const className of classes) {
                if (targetMap.class.has(className)) {
                    matchingRegistrations.push(...targetMap.class.get(className));
                }
            }
        }

        // 4. Collect potential matches from Attribute presence/value map
        if (attributes) {
            for (const attr of Array.from(attributes)) {
                const attrStringName = attr.name;
                const attrStringNameValue = `${attr.name}="${attr.value}"`;

                if (targetMap.attribute.has(attrStringName)) {
                    matchingRegistrations.push(
                        ...targetMap.attribute.get(attrStringName)
                    );
                }
                if (targetMap.attribute.has(attrStringNameValue)) {
                    matchingRegistrations.push(
                        ...targetMap.attribute.get(attrStringNameValue)
                    );
                }
            }
        }

        if (matchingRegistrations.length) {
            matchIndexed(matchingRegistrations, tag, id, classes, attributes);
        }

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
            if (
                executedConfigIds.has(registration.id) ||
                (mutation.type === "attributes" &&
                    !attributeCallbackIds.has(registration.id))
            ) continue;

            const config = this.configs.get(registration.id);
            if (config) {
                executedConfigIds.add(config.id);
                config.callback(mutation);
            }
        }

        // C. Execute callbacks for complex selectors (using matches()) - Slowest
        const complexSelectors = targetMap.complexSelectors;
        if (complexSelectors) {
            for (const [selector, configIds] of complexSelectors) {
                if (configIds.anchor && !matchesAnchor(target, configIds.anchor)) continue;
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

    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.removeObserver();
    }, 1000);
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
    const removedIds = this.pendingRemovals;
    const indexes = new Map();
    const complete = !this.configs.size;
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
            if (complete) index.length = 0;
            else removeRegistrations(index, removedIds);
            continue;
        }
        if (complete) {
            index.clear();
            continue;
        }
        for (const key of keys || index.keys()) {
            const bucket = index.get(key);
            if (!bucket) continue;
            removeRegistrations(bucket, removedIds, typeof bucket[0] === "string");
            if (!bucket.length) index.delete(key);
        }
    }
    removedIds.clear();
};

function removeRegistrations(entries, removedIds, directId) {
    let write = 0;
    for (let read = 0; read < entries.length; read++) {
        const entry = entries[read];
        if (removedIds.has(directId ? entry : entry.id)) continue;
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

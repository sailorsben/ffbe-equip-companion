(function (root) {
    "use strict";

    /**
     * Exact bounded-cardinality label DP for repeated equipment slots.
     *
     * Each item supplies:
     *   {
     *     id/key,
     *     available,
     *     requirements: number[],
     *     objectives: number[],
     *     structuralMask?: number|bigint,
     *     nonStackMask?: number|bigint,
     *     signature?: any
     *   }
     *
     * Requirements and objectives are maximized. Requirement values are
     * saturated at requirementCaps. Objective values can optionally be
     * saturated at objectiveCaps.
     *
     * structuralMask is OR-combined and forms part of the state identity.
     * nonStackMask is also OR-combined, but overlapping masks are rejected.
     * Arbitrary structural state can instead be managed by signatureTransition.
     */
    class CardinalityLabelDp {
        static solve(options) {
            return new CardinalityLabelDp(options).solve();
        }

        constructor(options) {
            this.options = options || {};
            this.slots = CardinalityLabelDp.requireNonNegativeInteger(
                this.options.slots,
                "slots"
            );
            this.widthRestricted = Number.isFinite(this.options.width);
            if (this.widthRestricted) {
                this.width = CardinalityLabelDp.requirePositiveInteger(
                    this.options.width,
                    "width"
                );
            } else {
                this.width = Number.POSITIVE_INFINITY;
            }

            const inputItems = Array.isArray(this.options.items)
                ? this.options.items
                : [];
            this.requirementCount = this.getVectorLength(
                "requirements",
                this.options.requirementCaps
            );
            this.objectiveCount = this.getVectorLength(
                "objectives",
                this.options.objectiveCaps
            );
            this.originalRequirementCaps = this.normalizeCaps(
                this.options.requirementCaps,
                this.requirementCount,
                "requirementCaps"
            );
            this.originalObjectiveCaps = this.normalizeCaps(
                this.options.objectiveCaps,
                this.objectiveCount,
                "objectiveCaps"
            );

            this.initialRequirements = this.normalizeVector(
                this.options.initialRequirements,
                this.requirementCount,
                "initialRequirements"
            );
            this.initialObjectives = this.normalizeVector(
                this.options.initialObjectives,
                this.objectiveCount,
                "initialObjectives"
            );
            this.items = this.normalizeItems(inputItems);
            this.requirementScales = this.getWidthScales(
                this.originalRequirementCaps,
                this.items.map(item => item.requirements)
            );
            this.objectiveScales = this.getWidthScales(
                this.originalObjectiveCaps,
                this.items.map(item => item.objectives)
            );

            this.requirementCaps = this.getEffectiveCaps(
                this.originalRequirementCaps,
                this.initialRequirements,
                this.items.map(item => item.requirements),
                this.options.negativeRequirementMode,
                "requirement"
            );
            this.objectiveCaps = this.getEffectiveCaps(
                this.originalObjectiveCaps,
                this.initialObjectives,
                this.items.map(item => item.objectives),
                this.options.negativeObjectiveMode || "uncapped",
                "objective"
            );
            if (this.options.preserveRawRequirements) {
                this.requirementCaps =
                    this.requirementCaps.map(() =>
                        Number.POSITIVE_INFINITY
                    );
            }
            if (this.options.preserveRawObjectives) {
                this.objectiveCaps =
                    this.objectiveCaps.map(() =>
                        Number.POSITIVE_INFINITY
                    );
            }

            this.signatureTransition =
                typeof this.options.signatureTransition === "function"
                    ? this.options.signatureTransition
                    : null;
            this.signatureKeyFunction =
                typeof this.options.signatureKey === "function"
                    ? this.options.signatureKey
                    : CardinalityLabelDp.stableStringify;
            this.compatibility =
                typeof this.options.compatibility === "function"
                    ? this.options.compatibility
                    : null;
            this.widthComparator =
                typeof this.options.widthComparator === "function"
                    ? this.options.widthComparator
                    : null;
            this.anchorDepth = this.options.anchorDepth === undefined
                ? 2
                : CardinalityLabelDp.requireNonNegativeInteger(
                    this.options.anchorDepth,
                    "anchorDepth"
                );
            this.structuralAnchorLimit =
                this.options.structuralAnchorLimit === undefined
                    ? Math.min(32, Math.max(1, Math.floor(this.width / 4)))
                    : CardinalityLabelDp.requireNonNegativeInteger(
                        this.options.structuralAnchorLimit,
                        "structuralAnchorLimit"
                    );
            this.priorityStructuralMask = CardinalityLabelDp.toMask(
                this.options.priorityStructuralMask
            );
            this.priorityStructuralAnchorLimit =
                this.options.priorityStructuralAnchorLimit === undefined
                    ? Math.min(64, Math.max(1, Math.floor(this.width / 4)))
                    : CardinalityLabelDp.requireNonNegativeInteger(
                        this.options.priorityStructuralAnchorLimit,
                        "priorityStructuralAnchorLimit"
                    );

            this.serial = 0;
            this.instrumentation = {
                itemsProcessed: 0,
                transitionsConsidered: 0,
                transitionsGenerated: 0,
                invalidTransitions: 0,
                duplicateLabelsPruned: 0,
                dominatedLabelsPruned: 0,
                widthLabelsPruned: 0,
                anchorLabelsRetained: 0,
                peakTotalLabels: 1,
                peakLayerLabels: 1,
                finalLabels: 0,
                stages: []
            };
        }

        solve() {
            const initialSignature = this.createInitialSignature();
            const initialLabel = {
                requirements: this.capVector(
                    this.initialRequirements,
                    this.requirementCaps
                ),
                objectives: this.capVector(
                    this.initialObjectives,
                    this.objectiveCaps
                ),
                structuralMask: CardinalityLabelDp.toMask(
                    this.options.initialStructuralMask
                ),
                nonStackMask: CardinalityLabelDp.toMask(
                    this.options.initialNonStackMask
                ),
                signature: initialSignature,
                signatureKey: this.getSignatureKey(initialSignature),
                cardinality: 0,
                parent: null,
                choice: null,
                pathKey: "",
                widthScore: null,
                serial: this.serial++
            };

            let layers = Array.from(
                { length: this.slots + 1 },
                () => []
            );
            layers[0].push(initialLabel);

            for (let itemIndex = 0; itemIndex < this.items.length; itemIndex++) {
                const item = this.items[itemIndex];
                const nextLayers = layers.map(layer => layer.slice());
                const stage = {
                    itemKey: item.key,
                    itemIndex,
                    transitionsConsidered: 0,
                    transitionsGenerated: 0,
                    invalidTransitions: 0,
                    duplicateLabelsPruned: 0,
                    dominatedLabelsPruned: 0,
                    widthLabelsPruned: 0,
                    anchorLabelsRetained: 0,
                    candidateLabels: 0,
                    labelCounts: []
                };

                for (let cardinality = 0;
                    cardinality <= this.slots;
                    cardinality++
                ) {
                    const sourceLabels = layers[cardinality];
                    if (!sourceLabels.length) {
                        continue;
                    }
                    const maxTake = Math.min(
                        item.available,
                        this.slots - cardinality
                    );
                    for (let labelIndex = 0;
                        labelIndex < sourceLabels.length;
                        labelIndex++
                    ) {
                        const label = sourceLabels[labelIndex];
                        for (let take = 1; take <= maxTake; take++) {
                            stage.transitionsConsidered++;
                            this.instrumentation.transitionsConsidered++;
                            const next = this.transition(label, item, take);
                            if (!next) {
                                stage.invalidTransitions++;
                                this.instrumentation.invalidTransitions++;
                                continue;
                            }
                            stage.transitionsGenerated++;
                            this.instrumentation.transitionsGenerated++;
                            nextLayers[cardinality + take].push(next);
                        }
                    }
                }

                for (let cardinality = 0;
                    cardinality <= this.slots;
                    cardinality++
                ) {
                    stage.candidateLabels += nextLayers[cardinality].length;
                    nextLayers[cardinality] = this.prune(
                        nextLayers[cardinality],
                        stage
                    );
                    stage.labelCounts.push(nextLayers[cardinality].length);
                }

                layers = nextLayers;
                this.instrumentation.itemsProcessed++;
                this.instrumentation.stages.push(stage);
                const totalLabels = layers.reduce(
                    (sum, layer) => sum + layer.length,
                    0
                );
                const largestLayer = layers.reduce(
                    (largest, layer) => Math.max(largest, layer.length),
                    0
                );
                this.instrumentation.peakTotalLabels = Math.max(
                    this.instrumentation.peakTotalLabels,
                    totalLabels
                );
                this.instrumentation.peakLayerLabels = Math.max(
                    this.instrumentation.peakLayerLabels,
                    largestLayer
                );
            }

            let finalLabels = layers[this.slots].slice();
            if (this.options.minimumRequirements) {
                const minimums = this.normalizeVector(
                    this.options.minimumRequirements,
                    this.requirementCount,
                    "minimumRequirements"
                );
                finalLabels = finalLabels.filter(label =>
                    CardinalityLabelDp.vectorAtLeast(
                        label.requirements,
                        minimums
                    )
                );
            }
            finalLabels.sort((a, b) => this.compareLabels(a, b));
            this.instrumentation.finalLabels = finalLabels.length;

            return {
                mode: this.widthRestricted
                    ? "width-restricted"
                    : "exact",
                exact: !this.widthRestricted,
                truncated:
                    this.instrumentation.widthLabelsPruned > 0,
                cardinality: this.slots,
                effectiveRequirementCaps: this.requirementCaps.slice(),
                effectiveObjectiveCaps: this.objectiveCaps.slice(),
                frontier: finalLabels.map(label =>
                    this.toPublicLabel(label)
                ),
                instrumentation: this.instrumentation
            };
        }

        transition(label, item, take) {
            if (
                item.nonStackMask !== 0n &&
                (
                    take > 1 ||
                    (label.nonStackMask & item.nonStackMask) !== 0n
                )
            ) {
                return null;
            }
            if (
                this.compatibility &&
                !this.compatibility(
                    this.toCompatibilityLabel(label),
                    item.original,
                    take
                )
            ) {
                return null;
            }

            const nextSignature = this.getNextSignature(
                label.signature,
                item,
                take,
                label
            );
            if (nextSignature === CardinalityLabelDp.INVALID_SIGNATURE) {
                return null;
            }

            return {
                requirements: this.addVector(
                    label.requirements,
                    item.requirements,
                    take,
                    this.requirementCaps
                ),
                objectives: this.addVector(
                    label.objectives,
                    item.objectives,
                    take,
                    this.objectiveCaps
                ),
                structuralMask:
                    label.structuralMask | item.structuralMask,
                nonStackMask:
                    label.nonStackMask | item.nonStackMask,
                signature: nextSignature,
                signatureKey: this.getSignatureKey(nextSignature),
                cardinality: label.cardinality + take,
                parent: label,
                choice: {
                    item,
                    count: take
                },
                pathKey:
                    `${label.pathKey}|${item.key}*${take}`,
                widthScore: null,
                serial: this.serial++
            };
        }

        prune(candidates, stage) {
            if (candidates.length < 2) {
                return candidates;
            }

            if (this.widthRestricted) {
                candidates.sort((a, b) => {
                    if (this.widthComparator) {
                        const customResult = this.widthComparator(
                            this.toCompatibilityLabel(a),
                            this.toCompatibilityLabel(b)
                        );
                        if (customResult !== 0) {
                            return customResult;
                        }
                    } else {
                        const scoreDifference =
                            this.getWidthScore(b)
                            - this.getWidthScore(a);
                        if (scoreDifference !== 0) {
                            return scoreDifference;
                        }
                    }
                    return a.pathKey.localeCompare(b.pathKey)
                        || a.serial - b.serial;
                });
                if (candidates.length <= this.width) {
                    return candidates;
                }

                const selected = [];
                const selectedLabels = new Set();
                const addLabel = label => {
                    if (selected.length < this.width
                            && !selectedLabels.has(label)) {
                        selectedLabels.add(label);
                        selected.push(label);
                    }
                };

                // Always preserve the best blended state. Then reserve a
                // small part of the beam for specialists in every active
                // dimension. This prevents the bounded search from dropping
                // obvious ATK/TDW/killer champions while requirements happen
                // to dominate the blended score.
                addLabel(candidates[0]);
                if (this.anchorDepth > 0) {
                    const dimensionAnchors = [];
                    for (let dimension = 0;
                        dimension < this.requirementCount;
                        dimension++
                    ) {
                        dimensionAnchors.push(this.getDimensionAnchors(
                            candidates,
                            "requirements",
                            dimension,
                            this.anchorDepth
                        ));
                    }
                    for (let dimension = 0;
                        dimension < this.objectiveCount;
                        dimension++
                    ) {
                        dimensionAnchors.push(this.getDimensionAnchors(
                            candidates,
                            "objectives",
                            dimension,
                            this.anchorDepth
                        ));
                    }
                    for (let depthIndex = 0;
                        depthIndex < this.anchorDepth;
                        depthIndex++
                    ) {
                        for (let dimensionIndex = 0;
                            dimensionIndex < dimensionAnchors.length;
                            dimensionIndex++
                        ) {
                            if (dimensionAnchors[dimensionIndex][depthIndex]) {
                                addLabel(
                                    dimensionAnchors[dimensionIndex][depthIndex]
                                );
                            }
                        }
                    }
                }
                this.getStructuralAnchors(candidates).forEach(addLabel);
                const anchorCount = selected.length;
                for (let index = 0;
                    index < candidates.length
                        && selected.length < this.width;
                    index++
                ) {
                    addLabel(candidates[index]);
                }
                stage.anchorLabelsRetained += anchorCount;
                this.instrumentation.anchorLabelsRetained +=
                    anchorCount;
                if (candidates.length > this.width) {
                    const removed = candidates.length - this.width;
                    stage.widthLabelsPruned += removed;
                    this.instrumentation.widthLabelsPruned += removed;
                }
                return selected;
            }

            candidates.sort((a, b) => this.compareLabels(a, b));
            const unique = [];
            const exactKeys = new Set();
            for (let index = 0; index < candidates.length; index++) {
                const label = candidates[index];
                const exactKey = this.getExactLabelKey(label);
                if (exactKeys.has(exactKey)) {
                    stage.duplicateLabelsPruned++;
                    this.instrumentation.duplicateLabelsPruned++;
                } else {
                    exactKeys.add(exactKey);
                    unique.push(label);
                }
            }

            const buckets = new Map();
            for (let index = 0; index < unique.length; index++) {
                const label = unique[index];
                const bucketKey =
                    `${CardinalityLabelDp.maskKey(label.structuralMask)}|` +
                    label.signatureKey;
                let frontier = buckets.get(bucketKey);
                if (!frontier) {
                    frontier = [];
                    buckets.set(bucketKey, frontier);
                }

                let rejected = false;
                for (let frontierIndex = 0;
                    frontierIndex < frontier.length;
                    frontierIndex++
                ) {
                    if (this.dominates(frontier[frontierIndex], label)) {
                        rejected = true;
                        break;
                    }
                }
                if (rejected) {
                    stage.dominatedLabelsPruned++;
                    this.instrumentation.dominatedLabelsPruned++;
                    continue;
                }

                const survivors = [];
                for (let frontierIndex = 0;
                    frontierIndex < frontier.length;
                    frontierIndex++
                ) {
                    if (this.dominates(label, frontier[frontierIndex])) {
                        stage.dominatedLabelsPruned++;
                        this.instrumentation.dominatedLabelsPruned++;
                    } else {
                        survivors.push(frontier[frontierIndex]);
                    }
                }
                survivors.push(label);
                buckets.set(bucketKey, survivors);
            }

            let result = [];
            buckets.forEach(frontier => {
                result = result.concat(frontier);
            });
            result.sort((a, b) => this.compareLabels(a, b));

            return result;
        }

        getDimensionAnchors(
            candidates,
            vectorName,
            dimension,
            depth
        ) {
            const best = [];
            let minimum = Number.POSITIVE_INFINITY;
            let maximum = Number.NEGATIVE_INFINITY;
            const compare = (left, right) => {
                const difference =
                    right[vectorName][dimension]
                    - left[vectorName][dimension];
                if (difference !== 0) {
                    return difference;
                }
                const scoreDifference =
                    this.getWidthScore(right)
                    - this.getWidthScore(left);
                if (scoreDifference !== 0) {
                    return scoreDifference;
                }
                return left.pathKey.localeCompare(right.pathKey)
                    || left.serial - right.serial;
            };
            for (let candidateIndex = 0;
                candidateIndex < candidates.length;
                candidateIndex++
            ) {
                const candidate = candidates[candidateIndex];
                const value = candidate[vectorName][dimension];
                minimum = Math.min(minimum, value);
                maximum = Math.max(maximum, value);
                let insertionIndex = best.length;
                while (insertionIndex > 0
                        && compare(
                            candidate,
                            best[insertionIndex - 1]
                        ) < 0) {
                    insertionIndex--;
                }
                if (insertionIndex < depth) {
                    best.splice(insertionIndex, 0, candidate);
                    if (best.length > depth) {
                        best.pop();
                    }
                }
            }
            return minimum === maximum ? [] : best;
        }

        getStructuralAnchors(candidates) {
            if (this.structuralAnchorLimit === 0) {
                return [];
            }
            const bestByMask = new Map();
            for (let index = 0; index < candidates.length; index++) {
                const candidate = candidates[index];
                const key = CardinalityLabelDp.maskKey(
                    candidate.structuralMask
                );
                if (!bestByMask.has(key)) {
                    bestByMask.set(key, candidate);
                }
            }
            const ordered = Array.from(bestByMask.values())
                .sort((left, right) => this.compareForWidth(left, right));
            const selected = [];
            const selectedLabels = new Set();
            const add = label => {
                if (label && !selectedLabels.has(label)) {
                    selectedLabels.add(label);
                    selected.push(label);
                }
            };
            if (this.priorityStructuralMask !== 0n) {
                ordered.filter(label =>
                    (label.structuralMask
                        & this.priorityStructuralMask) !== 0n
                ).slice(
                    0,
                    this.priorityStructuralAnchorLimit
                ).forEach(add);
            }
            ordered.slice(0, this.structuralAnchorLimit).forEach(add);
            return selected;
        }

        dominates(left, right) {
            if (left.structuralMask !== right.structuralMask) {
                return false;
            }
            if (left.signatureKey !== right.signatureKey) {
                return false;
            }
            if (
                (left.nonStackMask & right.nonStackMask) !==
                left.nonStackMask
            ) {
                return false;
            }
            return CardinalityLabelDp.vectorAtLeast(
                left.requirements,
                right.requirements
            ) && CardinalityLabelDp.vectorAtLeast(
                left.objectives,
                right.objectives
            );
        }

        compareForWidth(left, right) {
            if (this.widthComparator) {
                const customResult = this.widthComparator(
                    this.toCompatibilityLabel(left),
                    this.toCompatibilityLabel(right)
                );
                if (customResult !== 0) {
                    return customResult;
                }
            } else {
                const leftCoverage = this.requirementCoverage(left);
                const rightCoverage = this.requirementCoverage(right);
                if (leftCoverage !== rightCoverage) {
                    return rightCoverage - leftCoverage;
                }
                const objectiveComparison =
                    CardinalityLabelDp.compareVectorsDescending(
                        left.objectives,
                        right.objectives
                    );
                if (objectiveComparison !== 0) {
                    return objectiveComparison;
                }
            }
            return this.compareLabels(left, right);
        }

        getWidthScore(label) {
            if (label.widthScore !== null) {
                return label.widthScore;
            }
            let requirementScore = 0;
            for (let index = 0;
                index < label.requirements.length;
                index++
            ) {
                const cap = this.originalRequirementCaps[index];
                if (Number.isFinite(cap) && cap > 0) {
                    requirementScore += Math.min(
                        1,
                        Math.max(0, label.requirements[index]) / cap
                    );
                } else {
                    requirementScore +=
                        label.requirements[index]
                        / this.requirementScales[index];
                }
            }
            let objectiveScore = 0;
            for (let index = 0;
                index < label.objectives.length;
                index++
            ) {
                objectiveScore +=
                    label.objectives[index]
                    / this.objectiveScales[index];
            }
            label.widthScore = requirementScore * 100
                + objectiveScore
                    / Math.max(1, label.objectives.length);
            return label.widthScore;
        }

        getWidthScales(caps, vectors) {
            return caps.map((cap, index) => {
                if (Number.isFinite(cap) && Math.abs(cap) > 0) {
                    return Math.abs(cap);
                }
                let largest = 1;
                for (let vectorIndex = 0;
                    vectorIndex < vectors.length;
                    vectorIndex++
                ) {
                    largest = Math.max(
                        largest,
                        Math.abs(vectors[vectorIndex][index])
                            * Math.max(1, this.slots)
                    );
                }
                return largest;
            });
        }

        compareLabels(left, right) {
            let comparison =
                CardinalityLabelDp.compareVectorsDescending(
                    left.requirements,
                    right.requirements
                );
            if (comparison !== 0) {
                return comparison;
            }
            comparison = CardinalityLabelDp.compareVectorsDescending(
                left.objectives,
                right.objectives
            );
            if (comparison !== 0) {
                return comparison;
            }
            comparison = CardinalityLabelDp.maskKey(
                left.structuralMask
            ).localeCompare(
                CardinalityLabelDp.maskKey(right.structuralMask)
            );
            if (comparison !== 0) {
                return comparison;
            }
            comparison = left.signatureKey.localeCompare(
                right.signatureKey
            );
            if (comparison !== 0) {
                return comparison;
            }
            comparison = CardinalityLabelDp.maskKey(
                left.nonStackMask
            ).localeCompare(
                CardinalityLabelDp.maskKey(right.nonStackMask)
            );
            if (comparison !== 0) {
                return comparison;
            }
            comparison = left.pathKey.localeCompare(right.pathKey);
            if (comparison !== 0) {
                return comparison;
            }
            return left.serial - right.serial;
        }

        requirementCoverage(label) {
            let result = 0;
            for (let index = 0;
                index < this.requirementCount;
                index++
            ) {
                const cap = this.originalRequirementCaps[index];
                const value = Math.min(
                    cap,
                    label.requirements[index]
                );
                if (Number.isFinite(cap) && cap > 0) {
                    result += Math.max(0, value) / cap;
                } else {
                    result += value;
                }
            }
            return result;
        }

        getNextSignature(signature, item, take, label) {
            if (this.signatureTransition) {
                const next = this.signatureTransition(
                    signature,
                    item.original,
                    take,
                    this.toCompatibilityLabel(label)
                );
                return next === null || next === undefined
                    ? CardinalityLabelDp.INVALID_SIGNATURE
                    : next;
            }
            if (item.signatureTokens.length === 0) {
                return signature;
            }
            const tokens = new Set(signature);
            for (let index = 0;
                index < item.signatureTokens.length;
                index++
            ) {
                tokens.add(item.signatureTokens[index]);
            }
            return Array.from(tokens).sort();
        }

        createInitialSignature() {
            if (this.signatureTransition) {
                return this.options.initialSignature === undefined
                    ? null
                    : this.options.initialSignature;
            }
            return CardinalityLabelDp.signatureTokens(
                this.options.initialSignature
            );
        }

        getSignatureKey(signature) {
            const key = this.signatureKeyFunction(signature);
            return typeof key === "string"
                ? key
                : String(key);
        }

        getExactLabelKey(label) {
            return [
                CardinalityLabelDp.vectorKey(label.requirements),
                CardinalityLabelDp.vectorKey(label.objectives),
                CardinalityLabelDp.maskKey(label.structuralMask),
                CardinalityLabelDp.maskKey(label.nonStackMask),
                label.signatureKey
            ].join("|");
        }

        toPublicLabel(label) {
            return {
                requirements: label.requirements.slice(),
                cappedRequirements: this.capVector(
                    label.requirements,
                    this.originalRequirementCaps
                ),
                objectives: label.objectives.slice(),
                cappedObjectives: this.capVector(
                    label.objectives,
                    this.originalObjectiveCaps
                ),
                structuralMask: CardinalityLabelDp.publicMask(
                    label.structuralMask
                ),
                nonStackMask: CardinalityLabelDp.publicMask(
                    label.nonStackMask
                ),
                signature: label.signature,
                signatureKey: label.signatureKey,
                cardinality: label.cardinality,
                selection: this.reconstruct(label)
            };
        }

        toCompatibilityLabel(label) {
            return {
                requirements: label.requirements.slice(),
                objectives: label.objectives.slice(),
                structuralMask: CardinalityLabelDp.publicMask(
                    label.structuralMask
                ),
                nonStackMask: CardinalityLabelDp.publicMask(
                    label.nonStackMask
                ),
                signature: label.signature,
                cardinality: label.cardinality
            };
        }

        reconstruct(label) {
            const selection = [];
            let current = label;
            while (current && current.choice) {
                const item = current.choice.item;
                selection.push({
                    key: item.key,
                    id: item.id,
                    count: current.choice.count,
                    sourceIndex: item.sourceIndex
                });
                current = current.parent;
            }
            selection.reverse();
            return selection;
        }

        addVector(base, contribution, multiplier, caps) {
            const result = new Array(base.length);
            for (let index = 0; index < base.length; index++) {
                result[index] = Math.min(
                    caps[index],
                    base[index] +
                        contribution[index] * multiplier
                );
                if (Object.is(result[index], -0)) {
                    result[index] = 0;
                }
            }
            return result;
        }

        capVector(vector, caps) {
            return vector.map((value, index) =>
                Math.min(value, caps[index])
            );
        }

        normalizeItems(inputItems) {
            const keys = new Set();
            const normalized = inputItems.map((item, sourceIndex) => {
                const rawKey = item && item.key !== undefined
                    ? item.key
                    : item && item.id !== undefined
                        ? item.id
                        : sourceIndex;
                const key = String(rawKey);
                if (keys.has(key)) {
                    throw new Error(
                        `items must have unique keys; duplicate "${key}"`
                    );
                }
                keys.add(key);
                const availability = item &&
                    item.available !== undefined
                    ? item.available
                    : 1;
                return {
                    key,
                    id: item && item.id !== undefined
                        ? item.id
                        : rawKey,
                    order: item && Number.isFinite(item.order)
                        ? item.order
                        : 0,
                    available: Math.min(
                        this.slots,
                        CardinalityLabelDp.requireNonNegativeInteger(
                            availability,
                            `items[${sourceIndex}].available`
                        )
                    ),
                    requirements: this.normalizeVector(
                        item && item.requirements,
                        this.requirementCount,
                        `items[${sourceIndex}].requirements`
                    ),
                    objectives: this.normalizeVector(
                        item && item.objectives,
                        this.objectiveCount,
                        `items[${sourceIndex}].objectives`
                    ),
                    structuralMask: CardinalityLabelDp.toMask(
                        item && item.structuralMask
                    ),
                    nonStackMask: CardinalityLabelDp.toMask(
                        item && item.nonStackMask
                    ),
                    signatureTokens:
                        CardinalityLabelDp.signatureTokens(
                            item && item.signature
                        ),
                    original: item || {},
                    sourceIndex
                };
            });
            normalized.sort((left, right) =>
                left.order - right.order ||
                left.key.localeCompare(right.key) ||
                left.sourceIndex - right.sourceIndex
            );
            return normalized;
        }

        getVectorLength(field, caps) {
            let length = Array.isArray(caps) ? caps.length : 0;
            const inputItems = Array.isArray(this.options.items)
                ? this.options.items
                : [];
            for (let index = 0; index < inputItems.length; index++) {
                const vector = inputItems[index] &&
                    inputItems[index][field];
                if (Array.isArray(vector)) {
                    length = Math.max(length, vector.length);
                }
            }
            const initialField = field === "requirements"
                ? this.options.initialRequirements
                : this.options.initialObjectives;
            if (Array.isArray(initialField)) {
                length = Math.max(length, initialField.length);
            }
            return length;
        }

        normalizeVector(vector, length, name) {
            if (vector !== undefined && !Array.isArray(vector)) {
                throw new TypeError(`${name} must be an array`);
            }
            const result = new Array(length).fill(0);
            if (!vector) {
                return result;
            }
            if (vector.length > length) {
                throw new RangeError(
                    `${name} has more than ${length} dimensions`
                );
            }
            for (let index = 0; index < vector.length; index++) {
                if (!Number.isFinite(vector[index])) {
                    throw new TypeError(
                        `${name}[${index}] must be finite`
                    );
                }
                result[index] = vector[index];
            }
            return result;
        }

        normalizeCaps(caps, length, name) {
            if (caps !== undefined && !Array.isArray(caps)) {
                throw new TypeError(`${name} must be an array`);
            }
            const result = new Array(length).fill(
                Number.POSITIVE_INFINITY
            );
            if (!caps) {
                return result;
            }
            if (caps.length !== length) {
                throw new RangeError(
                    `${name} must have ${length} dimensions`
                );
            }
            for (let index = 0; index < caps.length; index++) {
                const value = caps[index];
                if (
                    value !== Number.POSITIVE_INFINITY &&
                    (!Number.isFinite(value) || value < 0)
                ) {
                    throw new TypeError(
                        `${name}[${index}] must be non-negative`
                    );
                }
                result[index] = value;
            }
            return result;
        }

        getEffectiveCaps(
            caps,
            initial,
            vectors,
            negativeMode,
            vectorName
        ) {
            const result = caps.slice();
            for (let dimension = 0;
                dimension < result.length;
                dimension++
            ) {
                let hasNegative = initial[dimension] < 0;
                for (let itemIndex = 0;
                    !hasNegative && itemIndex < vectors.length;
                    itemIndex++
                ) {
                    hasNegative =
                        vectors[itemIndex][dimension] < 0;
                }
                if (!hasNegative) {
                    continue;
                }
                if (negativeMode === "uncapped") {
                    result[dimension] =
                        Number.POSITIVE_INFINITY;
                } else {
                    throw new RangeError(
                        `negative ${vectorName} contribution in ` +
                        `dimension ${dimension}; use ` +
                        `negative${vectorName === "requirement"
                            ? "Requirement"
                            : "Objective"}Mode: "uncapped"`
                    );
                }
            }
            return result;
        }

        static vectorAtLeast(left, right) {
            for (let index = 0; index < left.length; index++) {
                if (left[index] < right[index]) {
                    return false;
                }
            }
            return true;
        }

        static compareVectorsDescending(left, right) {
            for (let index = 0; index < left.length; index++) {
                if (left[index] !== right[index]) {
                    return right[index] - left[index];
                }
            }
            return 0;
        }

        static vectorKey(vector) {
            return vector.map(value =>
                Object.is(value, -0) ? "0" : String(value)
            ).join(",");
        }

        static signatureTokens(signature) {
            if (signature === undefined || signature === null) {
                return [];
            }
            const values = Array.isArray(signature)
                ? signature
                : [signature];
            return Array.from(
                new Set(values.map(value => String(value)))
            ).sort();
        }

        static stableStringify(value) {
            if (value === null || typeof value !== "object") {
                return JSON.stringify(value);
            }
            if (Array.isArray(value)) {
                return "[" + value.map(
                    CardinalityLabelDp.stableStringify
                ).join(",") + "]";
            }
            const keys = Object.keys(value).sort();
            return "{" + keys.map(key =>
                JSON.stringify(key) + ":" +
                CardinalityLabelDp.stableStringify(value[key])
            ).join(",") + "}";
        }

        static toMask(value) {
            if (value === undefined || value === null) {
                return 0n;
            }
            if (typeof value === "bigint") {
                if (value < 0n) {
                    throw new RangeError(
                        "masks must be non-negative"
                    );
                }
                return value;
            }
            if (
                typeof value !== "number" ||
                !Number.isSafeInteger(value) ||
                value < 0
            ) {
                throw new TypeError(
                    "masks must be non-negative safe integers or bigint"
                );
            }
            return BigInt(value);
        }

        static publicMask(mask) {
            return mask <= BigInt(Number.MAX_SAFE_INTEGER)
                ? Number(mask)
                : mask.toString();
        }

        static maskKey(mask) {
            return mask.toString(16);
        }

        static requireNonNegativeInteger(value, name) {
            if (!Number.isInteger(value) || value < 0) {
                throw new TypeError(
                    `${name} must be a non-negative integer`
                );
            }
            return value;
        }

        static requirePositiveInteger(value, name) {
            if (!Number.isInteger(value) || value <= 0) {
                throw new TypeError(
                    `${name} must be a positive integer`
                );
            }
            return value;
        }
    }

    CardinalityLabelDp.INVALID_SIGNATURE = {};

    root.CardinalityLabelDp = CardinalityLabelDp;
    if (typeof module !== "undefined" && module.exports) {
        module.exports = {
            CardinalityLabelDp
        };
    }
})(typeof globalThis !== "undefined" ? globalThis : this);

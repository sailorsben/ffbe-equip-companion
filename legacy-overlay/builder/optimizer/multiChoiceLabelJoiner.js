(function (root) {
    "use strict";

    /**
     * Deterministic multi-choice label joiner.
     *
     * Selects exactly one choice from every layer and returns the
     * nondominated aggregate frontier. Numeric dimensions are maximized.
     *
     * A finite width enables an intentionally inexact restricted decision
     * diagram. Dropped prefixes are covered by a separate component-wise
     * relaxation using independent suffix maxima. That relaxation is useful
     * as a vector upper envelope; it is deliberately not a scalar optimality
     * certificate.
     */
    class MultiChoiceLabelJoiner {
        static solve(options) {
            return new MultiChoiceLabelJoiner(options).solve();
        }

        constructor(options) {
            this.options = options || {};
            this.inputLayers = Array.isArray(this.options.layers)
                ? this.options.layers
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
            this.layers = this.normalizeLayers(this.inputLayers);
            const requirementVectors = [];
            const objectiveVectors = [];
            for (let layerIndex = 0;
                layerIndex < this.layers.length;
                layerIndex++
            ) {
                for (let choiceIndex = 0;
                    choiceIndex < this.layers[layerIndex].choices.length;
                    choiceIndex++
                ) {
                    const choice =
                        this.layers[layerIndex].choices[choiceIndex];
                    requirementVectors.push(choice.requirements);
                    objectiveVectors.push(choice.objectives);
                }
            }
            this.requirementCaps = this.getEffectiveCaps(
                this.originalRequirementCaps,
                this.initialRequirements,
                requirementVectors,
                this.options.negativeRequirementMode,
                "requirement"
            );
            this.objectiveCaps = this.getEffectiveCaps(
                this.originalObjectiveCaps,
                this.initialObjectives,
                objectiveVectors,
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
            this.requirementScales = this.getWidthScales(
                this.originalRequirementCaps,
                requirementVectors
            );
            this.objectiveScales = this.getWidthScales(
                this.originalObjectiveCaps,
                objectiveVectors
            );

            this.widthRestricted = Number.isFinite(this.options.width);
            if (this.widthRestricted) {
                this.width = MultiChoiceLabelJoiner.requirePositiveInteger(
                    this.options.width,
                    "width"
                );
                this.widthExpansionFactor =
                    this.options.widthExpansionFactor === undefined
                        ? 4
                        : MultiChoiceLabelJoiner
                            .requirePositiveInteger(
                                this.options
                                    .widthExpansionFactor,
                                "widthExpansionFactor"
                            );
                this.expansionWidth =
                    this.width * this.widthExpansionFactor;
            } else {
                this.width = Number.POSITIVE_INFINITY;
                this.widthExpansionFactor =
                    Number.POSITIVE_INFINITY;
                this.expansionWidth =
                    Number.POSITIVE_INFINITY;
            }
            this.signatureTransition =
                typeof this.options.signatureTransition === "function"
                    ? this.options.signatureTransition
                    : null;
            this.signatureKeyFunction =
                typeof this.options.signatureKey === "function"
                    ? this.options.signatureKey
                    : MultiChoiceLabelJoiner.stableStringify;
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
                : MultiChoiceLabelJoiner.requireNonNegativeInteger(
                    this.options.anchorDepth,
                    "anchorDepth"
                );
            this.structuralAnchorLimit =
                this.options.structuralAnchorLimit === undefined
                    ? Math.min(32, Math.max(1, Math.floor(this.width / 4)))
                    : MultiChoiceLabelJoiner.requireNonNegativeInteger(
                        this.options.structuralAnchorLimit,
                        "structuralAnchorLimit"
                    );
            this.priorityStructuralAnchorLimit =
                this.options.priorityStructuralAnchorLimit === undefined
                    ? Math.min(64, Math.max(1, Math.floor(this.width / 4)))
                    : MultiChoiceLabelJoiner.requireNonNegativeInteger(
                        this.options.priorityStructuralAnchorLimit,
                        "priorityStructuralAnchorLimit"
                    );

            this.serial = 0;
            this.relaxedEnvelope = null;
            this.prepareSuffixRelaxation();
            this.instrumentation = {
                layersProcessed: 0,
                transitionsConsidered: 0,
                transitionsGenerated: 0,
                invalidTransitions: 0,
                duplicateLabelsPruned: 0,
                dominatedLabelsPruned: 0,
                widthLabelsPruned: 0,
                preDominanceWidthLabelsPruned: 0,
                widthDroppedPrefixesBounded: 0,
                anchorLabelsRetained: 0,
                peakLabels: 1,
                finalLabels: 0,
                stages: []
            };
        }

        solve() {
            const initialSignature = this.createInitialSignature();
            let frontier = [{
                requirements: this.capVector(
                    this.initialRequirements,
                    this.requirementCaps
                ),
                objectives: this.capVector(
                    this.initialObjectives,
                    this.objectiveCaps
                ),
                structuralMask: MultiChoiceLabelJoiner.toMask(
                    this.options.initialStructuralMask
                ),
                nonStackMask: MultiChoiceLabelJoiner.toMask(
                    this.options.initialNonStackMask
                ),
                priorityAnchor: false,
                signature: initialSignature,
                signatureKey: this.getSignatureKey(initialSignature),
                layerCount: 0,
                parent: null,
                decision: null,
                pathKey: "",
                widthScore: null,
                serial: this.serial++
            }];

            for (let layerIndex = 0;
                layerIndex < this.layers.length;
                layerIndex++
            ) {
                const layer = this.layers[layerIndex];
                const candidates = [];
                const anchorState = this.widthRestricted
                    ? this.createAnchorState()
                    : null;
                const stage = {
                    layerKey: layer.key,
                    layerIndex,
                    inputLabels: frontier.length,
                    choices: layer.choices.length,
                    transitionsConsidered: 0,
                    transitionsGenerated: 0,
                    invalidTransitions: 0,
                    duplicateLabelsPruned: 0,
                    dominatedLabelsPruned: 0,
                    widthLabelsPruned: 0,
                    preDominanceWidthLabelsPruned: 0,
                    anchorLabelsRetained: 0,
                    candidateLabels: 0,
                    outputLabels: 0
                };

                for (let labelIndex = 0;
                    labelIndex < frontier.length;
                    labelIndex++
                ) {
                    const label = frontier[labelIndex];
                    for (let choiceIndex = 0;
                        choiceIndex < layer.choices.length;
                        choiceIndex++
                    ) {
                        const choice = layer.choices[choiceIndex];
                        stage.transitionsConsidered++;
                        this.instrumentation.transitionsConsidered++;
                        const next = this.transition(
                            label,
                            layer,
                            choice
                        );
                        if (!next) {
                            stage.invalidTransitions++;
                            this.instrumentation.invalidTransitions++;
                            continue;
                        }
                        stage.transitionsGenerated++;
                        this.instrumentation.transitionsGenerated++;
                        this.considerCandidate(
                            candidates,
                            next,
                            stage,
                            layerIndex + 1,
                            anchorState
                        );
                    }
                }

                stage.candidateLabels = candidates.length;
                frontier = this.prune(
                    candidates,
                    stage,
                    layerIndex + 1,
                    anchorState
                );
                stage.outputLabels = frontier.length;
                this.instrumentation.layersProcessed++;
                this.instrumentation.stages.push(stage);
                this.instrumentation.peakLabels = Math.max(
                    this.instrumentation.peakLabels,
                    frontier.length
                );
            }

            if (this.options.minimumRequirements) {
                const minimums = this.normalizeVector(
                    this.options.minimumRequirements,
                    this.requirementCount,
                    "minimumRequirements"
                );
                frontier = frontier.filter(label =>
                    MultiChoiceLabelJoiner.vectorAtLeast(
                        label.requirements,
                        minimums
                    )
                );
            }
            frontier.sort((left, right) =>
                this.compareLabels(left, right)
            );
            for (let index = 0; index < frontier.length; index++) {
                this.includeInRelaxedEnvelope(
                    frontier[index],
                    this.layers.length
                );
            }
            this.instrumentation.finalLabels = frontier.length;

            return {
                mode: this.widthRestricted
                    ? "width-restricted"
                    : "exact",
                exact: !this.widthRestricted,
                truncated:
                    this.instrumentation.widthLabelsPruned > 0,
                layerCount: this.layers.length,
                effectiveRequirementCaps:
                    this.requirementCaps.slice(),
                effectiveObjectiveCaps:
                    this.objectiveCaps.slice(),
                frontier: frontier.map(label =>
                    this.toPublicLabel(label)
                ),
                relaxedUpperEnvelope:
                    this.toPublicRelaxedEnvelope(),
                instrumentation: this.instrumentation
            };
        }

        considerCandidate(
            candidates,
            candidate,
            stage,
            nextLayerIndex,
            anchorState
        ) {
            if (!this.widthRestricted) {
                candidates.push(candidate);
                return;
            }
            this.updateAnchorState(anchorState, candidate);
            if (candidates.length < this.expansionWidth) {
                this.heapPushWorstFirst(candidates, candidate);
                return;
            }
            if (
                this.compareForWidth(candidate, candidates[0]) < 0
            ) {
                const dropped = candidates[0];
                candidates[0] = candidate;
                this.heapDownWorstFirst(candidates, 0);
                this.recordWidthDrop(
                    dropped,
                    stage,
                    nextLayerIndex,
                    true
                );
            } else {
                this.recordWidthDrop(
                    candidate,
                    stage,
                    nextLayerIndex,
                    true
                );
            }
        }

        heapPushWorstFirst(heap, label) {
            heap.push(label);
            let index = heap.length - 1;
            while (index > 0) {
                const parent = Math.floor((index - 1) / 2);
                if (
                    this.compareForWidth(
                        heap[index],
                        heap[parent]
                    ) <= 0
                ) {
                    break;
                }
                const temporary = heap[parent];
                heap[parent] = heap[index];
                heap[index] = temporary;
                index = parent;
            }
        }

        heapDownWorstFirst(heap, startIndex) {
            let index = startIndex;
            while (true) {
                const left = index * 2 + 1;
                const right = left + 1;
                let worst = index;
                if (
                    left < heap.length &&
                    this.compareForWidth(
                        heap[left],
                        heap[worst]
                    ) > 0
                ) {
                    worst = left;
                }
                if (
                    right < heap.length &&
                    this.compareForWidth(
                        heap[right],
                        heap[worst]
                    ) > 0
                ) {
                    worst = right;
                }
                if (worst === index) {
                    return;
                }
                const temporary = heap[index];
                heap[index] = heap[worst];
                heap[worst] = temporary;
                index = worst;
            }
        }

        recordWidthDrop(
            label,
            stage,
            nextLayerIndex,
            beforeDominance
        ) {
            if (label.widthDropRecorded) {
                return;
            }
            label.widthDropRecorded = true;
            this.includeInRelaxedEnvelope(
                label,
                nextLayerIndex
            );
            stage.widthLabelsPruned++;
            this.instrumentation.widthLabelsPruned++;
            this.instrumentation.widthDroppedPrefixesBounded++;
            if (beforeDominance) {
                stage.preDominanceWidthLabelsPruned++;
                this.instrumentation
                    .preDominanceWidthLabelsPruned++;
            }
        }

        transition(label, layer, choice) {
            if (
                choice.nonStackMask !== 0n &&
                (label.nonStackMask & choice.nonStackMask) !== 0n
            ) {
                return null;
            }
            if (
                this.compatibility &&
                !this.compatibility(
                    this.toCompatibilityLabel(label),
                    choice.original,
                    layer.original
                )
            ) {
                return null;
            }
            const nextSignature = this.getNextSignature(
                label.signature,
                layer,
                choice,
                label
            );
            if (
                nextSignature ===
                MultiChoiceLabelJoiner.INVALID_SIGNATURE
            ) {
                return null;
            }

            const deferVectors = this.widthRestricted;
            return {
                requirements: deferVectors
                    ? null
                    : this.addVector(
                        label.requirements,
                        choice.requirements,
                        this.requirementCaps
                    ),
                objectives: deferVectors
                    ? null
                    : this.addVector(
                        label.objectives,
                        choice.objectives,
                        this.objectiveCaps
                    ),
                structuralMask:
                    label.structuralMask | choice.structuralMask,
                nonStackMask:
                    label.nonStackMask | choice.nonStackMask,
                priorityAnchor:
                    label.priorityAnchor || choice.priorityAnchor,
                signature: nextSignature,
                signatureKey: this.getSignatureKey(nextSignature),
                layerCount: label.layerCount + 1,
                parent: label,
                decision: {
                    layer,
                    choice
                },
                pathKey:
                    `${label.pathKey}|${layer.key}:${choice.key}`,
                widthScore: deferVectors
                    ? this.getTransitionWidthScore(label, choice)
                    : null,
                serial: this.serial++
            };
        }

        prune(candidates, stage, nextLayerIndex, anchorState) {
            if (candidates.length === 0) {
                return candidates;
            }
            if (this.widthRestricted) {
                const merged = this.mergeAnchorCandidates(
                    candidates,
                    anchorState
                );
                merged.sort((left, right) =>
                    this.compareForWidth(left, right)
                );
                const selected = [];
                const selectedLabels = new Set();
                const addLabel = label => {
                    if (label
                            && selected.length < this.width
                            && !selectedLabels.has(label)) {
                        selectedLabels.add(label);
                        selected.push(label);
                    }
                };
                addLabel(merged[0]);
                if (anchorState && this.anchorDepth > 0) {
                    for (let depthIndex = 0;
                        depthIndex < this.anchorDepth;
                        depthIndex++
                    ) {
                        for (let poolIndex = 0;
                            poolIndex < anchorState.pools.length;
                            poolIndex++
                        ) {
                            if (anchorState.pools[poolIndex][depthIndex]) {
                                addLabel(
                                    anchorState.pools[poolIndex][depthIndex]
                                );
                            }
                        }
                    }
                }
                this.getStructuralAnchors(anchorState).forEach(addLabel);
                const anchorCount = selected.length;
                for (let index = 0;
                    index < merged.length && selected.length < this.width;
                    index++
                ) {
                    addLabel(merged[index]);
                }
                for (let index = 0;
                    index < merged.length;
                    index++
                ) {
                    if (!selectedLabels.has(merged[index])) {
                        this.recordWidthDrop(
                            merged[index],
                            stage,
                            nextLayerIndex,
                            false
                        );
                    }
                }
                stage.anchorLabelsRetained += anchorCount;
                this.instrumentation.anchorLabelsRetained +=
                    anchorCount;
                selected.sort((left, right) =>
                    this.compareForWidth(left, right)
                );
                for (let index = 0;
                    index < selected.length;
                    index++
                ) {
                    this.materializeLabel(selected[index]);
                }
                return selected;
            }

            candidates.sort((left, right) =>
                this.compareLabels(left, right)
            );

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
                    MultiChoiceLabelJoiner.maskKey(
                        label.structuralMask
                    ) + "|" + label.signatureKey;
                let skyline = buckets.get(bucketKey);
                if (!skyline) {
                    skyline = [];
                    buckets.set(bucketKey, skyline);
                }

                let rejected = false;
                for (let skylineIndex = 0;
                    skylineIndex < skyline.length;
                    skylineIndex++
                ) {
                    if (this.dominates(skyline[skylineIndex], label)) {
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
                for (let skylineIndex = 0;
                    skylineIndex < skyline.length;
                    skylineIndex++
                ) {
                    if (this.dominates(label, skyline[skylineIndex])) {
                        stage.dominatedLabelsPruned++;
                        this.instrumentation.dominatedLabelsPruned++;
                    } else {
                        survivors.push(skyline[skylineIndex]);
                    }
                }
                survivors.push(label);
                buckets.set(bucketKey, survivors);
            }

            let result = [];
            buckets.forEach(skyline => {
                result = result.concat(skyline);
            });
            result.sort((left, right) =>
                this.compareLabels(left, right)
            );

            return result;
        }

        createAnchorState() {
            const dimensionCount =
                this.requirementCount + this.objectiveCount;
            return {
                pools: Array.from(
                    { length: dimensionCount },
                    () => []
                ),
                minimums: new Array(dimensionCount).fill(
                    Number.POSITIVE_INFINITY
                ),
                maximums: new Array(dimensionCount).fill(
                    Number.NEGATIVE_INFINITY
                ),
                structuralBest: new Map(),
                priorityStructuralBest: new Map()
            };
        }

        updateAnchorState(state, candidate) {
            if (!state) {
                return;
            }
            for (let dimension = 0;
                dimension < state.pools.length;
                dimension++
            ) {
                const value = this.getAnchorCoordinate(
                    candidate,
                    dimension
                );
                state.minimums[dimension] = Math.min(
                    state.minimums[dimension],
                    value
                );
                state.maximums[dimension] = Math.max(
                    state.maximums[dimension],
                    value
                );
                if (this.anchorDepth === 0) {
                    continue;
                }
                const pool = state.pools[dimension];
                let insertionIndex = pool.length;
                while (insertionIndex > 0
                        && this.compareForAnchor(
                            candidate,
                            pool[insertionIndex - 1],
                            dimension
                        ) < 0) {
                    insertionIndex--;
                }
                if (insertionIndex < this.anchorDepth) {
                    pool.splice(insertionIndex, 0, candidate);
                    if (pool.length > this.anchorDepth) {
                        pool.pop();
                    }
                }
            }
            if (this.structuralAnchorLimit > 0) {
                const structuralKey =
                    MultiChoiceLabelJoiner.maskKey(
                        candidate.structuralMask
                    );
                const existing = state.structuralBest.get(
                    structuralKey
                );
                if (!existing
                        || this.compareForAnchorTie(
                            candidate,
                            existing
                        ) < 0) {
                    state.structuralBest.set(
                        structuralKey,
                        candidate
                    );
                }
                if (candidate.priorityAnchor) {
                    const priorityExisting =
                        state.priorityStructuralBest.get(
                            structuralKey
                        );
                    if (!priorityExisting
                            || this.compareForAnchorTie(
                                candidate,
                                priorityExisting
                            ) < 0) {
                        state.priorityStructuralBest.set(
                            structuralKey,
                            candidate
                        );
                    }
                }
            }
        }

        getAnchorCoordinate(label, dimension) {
            const parentVector = dimension < this.requirementCount
                ? label.parent.requirements
                : label.parent.objectives;
            const choiceVector = dimension < this.requirementCount
                ? label.decision.choice.requirements
                : label.decision.choice.objectives;
            const vectorIndex = dimension < this.requirementCount
                ? dimension
                : dimension - this.requirementCount;
            const caps = dimension < this.requirementCount
                ? this.requirementCaps
                : this.objectiveCaps;
            return Math.min(
                caps[vectorIndex],
                parentVector[vectorIndex] + choiceVector[vectorIndex]
            );
        }

        compareForAnchor(left, right, dimension) {
            const difference =
                this.getAnchorCoordinate(right, dimension)
                - this.getAnchorCoordinate(left, dimension);
            if (difference !== 0) {
                return difference;
            }
            return this.compareForAnchorTie(left, right);
        }

        compareForAnchorTie(left, right) {
            const scoreDifference =
                this.getWidthScore(right)
                - this.getWidthScore(left);
            if (scoreDifference !== 0) {
                return scoreDifference;
            }
            return left.pathKey.localeCompare(right.pathKey)
                || left.serial - right.serial;
        }

        mergeAnchorCandidates(candidates, state) {
            if (!state) {
                return candidates;
            }
            const merged = [];
            const included = new Set();
            const include = label => {
                if (label && !included.has(label)) {
                    included.add(label);
                    merged.push(label);
                }
            };
            candidates.forEach(include);
            for (let dimension = 0;
                dimension < state.pools.length;
                dimension++
            ) {
                if (state.minimums[dimension]
                        !== state.maximums[dimension]) {
                    state.pools[dimension].forEach(include);
                } else {
                    state.pools[dimension].length = 0;
                }
            }
            this.getStructuralAnchors(state).forEach(include);
            return merged;
        }

        getStructuralAnchors(state) {
            if (!state || this.structuralAnchorLimit === 0) {
                return [];
            }
            const priority = Array.from(
                state.priorityStructuralBest.values()
            )
                .sort((left, right) =>
                    this.compareForAnchorTie(left, right)
                )
                .slice(0, this.priorityStructuralAnchorLimit);
            const general = Array.from(state.structuralBest.values())
                .sort((left, right) =>
                    this.compareForAnchorTie(left, right)
                )
                .slice(0, this.structuralAnchorLimit);
            const selected = [];
            const included = new Set();
            priority.concat(general).forEach(label => {
                if (!included.has(label)) {
                    included.add(label);
                    selected.push(label);
                }
            });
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
            return MultiChoiceLabelJoiner.vectorAtLeast(
                left.requirements,
                right.requirements
            ) && MultiChoiceLabelJoiner.vectorAtLeast(
                left.objectives,
                right.objectives
            );
        }

        includeInRelaxedEnvelope(label, nextLayerIndex) {
            if (!this.suffixFeasible[nextLayerIndex]) {
                return;
            }
            if (!this.relaxedEnvelope) {
                this.relaxedEnvelope = {
                    requirements:
                        new Array(this.requirementCount).fill(
                            Number.NEGATIVE_INFINITY
                        ),
                    objectives:
                        new Array(this.objectiveCount).fill(
                            Number.NEGATIVE_INFINITY
                        )
                };
            }
            const suffixRequirements =
                this.suffixRequirementMax[nextLayerIndex];
            const suffixObjectives =
                this.suffixObjectiveMax[nextLayerIndex];
            const lazyChoice = label.requirements === null
                ? label.decision.choice
                : null;
            const baseRequirements = lazyChoice
                ? label.parent.requirements
                : label.requirements;
            const baseObjectives = lazyChoice
                ? label.parent.objectives
                : label.objectives;
            for (let index = 0;
                index < this.requirementCount;
                index++
            ) {
                const labelValue = lazyChoice
                    ? Math.min(
                        this.requirementCaps[index],
                        baseRequirements[index]
                            + lazyChoice.requirements[index]
                    )
                    : baseRequirements[index];
                const upperValue = Math.min(
                    this.requirementCaps[index],
                    labelValue
                        + suffixRequirements[index]
                );
                if (
                    upperValue >
                    this.relaxedEnvelope.requirements[index]
                ) {
                    this.relaxedEnvelope.requirements[index] =
                        upperValue;
                }
            }
            for (let index = 0;
                index < this.objectiveCount;
                index++
            ) {
                const labelValue = lazyChoice
                    ? Math.min(
                        this.objectiveCaps[index],
                        baseObjectives[index]
                            + lazyChoice.objectives[index]
                    )
                    : baseObjectives[index];
                const upperValue = Math.min(
                    this.objectiveCaps[index],
                    labelValue
                        + suffixObjectives[index]
                );
                if (
                    upperValue >
                    this.relaxedEnvelope.objectives[index]
                ) {
                    this.relaxedEnvelope.objectives[index] =
                        upperValue;
                }
            }
        }

        prepareSuffixRelaxation() {
            const count = this.layers.length;
            this.suffixRequirementMax =
                new Array(count + 1);
            this.suffixObjectiveMax =
                new Array(count + 1);
            this.suffixFeasible = new Array(count + 1);
            this.suffixRequirementMax[count] =
                new Array(this.requirementCount).fill(0);
            this.suffixObjectiveMax[count] =
                new Array(this.objectiveCount).fill(0);
            this.suffixFeasible[count] = true;

            for (let layerIndex = count - 1;
                layerIndex >= 0;
                layerIndex--
            ) {
                const choices = this.layers[layerIndex].choices;
                this.suffixFeasible[layerIndex] =
                    choices.length > 0 &&
                    this.suffixFeasible[layerIndex + 1];
                const requirementMax =
                    new Array(this.requirementCount).fill(
                        Number.NEGATIVE_INFINITY
                    );
                const objectiveMax =
                    new Array(this.objectiveCount).fill(
                        Number.NEGATIVE_INFINITY
                    );
                for (let choiceIndex = 0;
                    choiceIndex < choices.length;
                    choiceIndex++
                ) {
                    const choice = choices[choiceIndex];
                    for (let dimension = 0;
                        dimension < this.requirementCount;
                        dimension++
                    ) {
                        requirementMax[dimension] = Math.max(
                            requirementMax[dimension],
                            choice.requirements[dimension]
                        );
                    }
                    for (let dimension = 0;
                        dimension < this.objectiveCount;
                        dimension++
                    ) {
                        objectiveMax[dimension] = Math.max(
                            objectiveMax[dimension],
                            choice.objectives[dimension]
                        );
                    }
                }

                this.suffixRequirementMax[layerIndex] =
                    new Array(this.requirementCount);
                this.suffixObjectiveMax[layerIndex] =
                    new Array(this.objectiveCount);
                for (let dimension = 0;
                    dimension < this.requirementCount;
                    dimension++
                ) {
                    this.suffixRequirementMax[layerIndex][dimension] =
                        this.suffixFeasible[layerIndex]
                            ? requirementMax[dimension] +
                                this.suffixRequirementMax[
                                    layerIndex + 1
                                ][dimension]
                            : 0;
                }
                for (let dimension = 0;
                    dimension < this.objectiveCount;
                    dimension++
                ) {
                    this.suffixObjectiveMax[layerIndex][dimension] =
                        this.suffixFeasible[layerIndex]
                            ? objectiveMax[dimension] +
                                this.suffixObjectiveMax[
                                    layerIndex + 1
                                ][dimension]
                            : 0;
                }
            }
        }

        compareForWidth(left, right) {
            if (this.widthComparator) {
                const custom = this.widthComparator(
                    this.toCompatibilityLabel(left),
                    this.toCompatibilityLabel(right)
                );
                if (custom !== 0) {
                    return custom;
                }
            } else {
                const scoreDifference =
                    this.getWidthScore(right)
                    - this.getWidthScore(left);
                if (scoreDifference !== 0) {
                    return scoreDifference;
                }
            }
            return this.compareLabels(left, right);
        }

        getWidthScore(label) {
            if (label.widthScore !== null) {
                return label.widthScore;
            }
            this.materializeLabel(label);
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

        getTransitionWidthScore(label, choice) {
            this.materializeLabel(label);
            let requirementScore = 0;
            for (let index = 0;
                index < this.requirementCount;
                index++
            ) {
                const value = Math.min(
                    this.requirementCaps[index],
                    label.requirements[index]
                        + choice.requirements[index]
                );
                const cap = this.originalRequirementCaps[index];
                if (Number.isFinite(cap) && cap > 0) {
                    requirementScore += Math.min(
                        1,
                        Math.max(0, value) / cap
                    );
                } else {
                    requirementScore +=
                        value / this.requirementScales[index];
                }
            }
            let objectiveScore = 0;
            for (let index = 0;
                index < this.objectiveCount;
                index++
            ) {
                const value = Math.min(
                    this.objectiveCaps[index],
                    label.objectives[index]
                        + choice.objectives[index]
                );
                objectiveScore +=
                    value / this.objectiveScales[index];
            }
            return requirementScore * 100
                + objectiveScore
                    / Math.max(1, this.objectiveCount);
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
                            * Math.max(1, this.layers.length)
                    );
                }
                return largest;
            });
        }

        compareLabels(left, right) {
            this.materializeLabel(left);
            this.materializeLabel(right);
            let comparison =
                MultiChoiceLabelJoiner.compareVectorsDescending(
                    left.requirements,
                    right.requirements
                );
            if (comparison !== 0) {
                return comparison;
            }
            comparison =
                MultiChoiceLabelJoiner.compareVectorsDescending(
                    left.objectives,
                    right.objectives
                );
            if (comparison !== 0) {
                return comparison;
            }
            comparison = MultiChoiceLabelJoiner.maskKey(
                left.structuralMask
            ).localeCompare(
                MultiChoiceLabelJoiner.maskKey(
                    right.structuralMask
                )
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
            comparison = MultiChoiceLabelJoiner.maskKey(
                left.nonStackMask
            ).localeCompare(
                MultiChoiceLabelJoiner.maskKey(
                    right.nonStackMask
                )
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
            this.materializeLabel(label);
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

        getNextSignature(signature, layer, choice, label) {
            if (this.signatureTransition) {
                const next = this.signatureTransition(
                    signature,
                    choice.original,
                    layer.original,
                    this.toCompatibilityLabel(label)
                );
                return next === null || next === undefined
                    ? MultiChoiceLabelJoiner.INVALID_SIGNATURE
                    : next;
            }
            if (choice.signatureTokens.length === 0) {
                return signature;
            }
            const tokens = new Set(signature);
            for (let index = 0;
                index < choice.signatureTokens.length;
                index++
            ) {
                tokens.add(choice.signatureTokens[index]);
            }
            return Array.from(tokens).sort();
        }

        createInitialSignature() {
            if (this.signatureTransition) {
                return this.options.initialSignature === undefined
                    ? null
                    : this.options.initialSignature;
            }
            return MultiChoiceLabelJoiner.signatureTokens(
                this.options.initialSignature
            );
        }

        getSignatureKey(signature) {
            const key = this.signatureKeyFunction(signature);
            return typeof key === "string" ? key : String(key);
        }

        getExactLabelKey(label) {
            return [
                MultiChoiceLabelJoiner.vectorKey(
                    label.requirements
                ),
                MultiChoiceLabelJoiner.vectorKey(label.objectives),
                MultiChoiceLabelJoiner.maskKey(
                    label.structuralMask
                ),
                MultiChoiceLabelJoiner.maskKey(
                    label.nonStackMask
                ),
                label.signatureKey
            ].join("|");
        }

        toPublicLabel(label) {
            this.materializeLabel(label);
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
                structuralMask:
                    MultiChoiceLabelJoiner.publicMask(
                        label.structuralMask
                    ),
                nonStackMask:
                    MultiChoiceLabelJoiner.publicMask(
                        label.nonStackMask
                    ),
                signature: label.signature,
                signatureKey: label.signatureKey,
                layerCount: label.layerCount,
                decisions: this.reconstruct(label)
            };
        }

        toPublicRelaxedEnvelope() {
            if (!this.relaxedEnvelope) {
                return null;
            }
            return {
                kind: "component-wise-relaxation",
                componentWiseOnly: true,
                scalarCertificate: false,
                includesWidthDroppedStates:
                    this.instrumentation
                        .widthDroppedPrefixesBounded > 0,
                widthDroppedPrefixesBounded:
                    this.instrumentation
                        .widthDroppedPrefixesBounded,
                requirements:
                    this.relaxedEnvelope.requirements.slice(),
                cappedRequirements: this.capVector(
                    this.relaxedEnvelope.requirements,
                    this.originalRequirementCaps
                ),
                objectives:
                    this.relaxedEnvelope.objectives.slice(),
                cappedObjectives: this.capVector(
                    this.relaxedEnvelope.objectives,
                    this.originalObjectiveCaps
                )
            };
        }

        toCompatibilityLabel(label) {
            this.materializeLabel(label);
            return {
                requirements: label.requirements.slice(),
                objectives: label.objectives.slice(),
                structuralMask:
                    MultiChoiceLabelJoiner.publicMask(
                        label.structuralMask
                    ),
                nonStackMask:
                    MultiChoiceLabelJoiner.publicMask(
                        label.nonStackMask
                    ),
                signature: label.signature,
                layerCount: label.layerCount
            };
        }

        reconstruct(label) {
            const decisions = [];
            let current = label;
            while (current && current.decision) {
                const layer = current.decision.layer;
                const choice = current.decision.choice;
                decisions.push({
                    layerKey: layer.key,
                    choiceKey: choice.key,
                    id: choice.id,
                    sourceLayerIndex: layer.sourceIndex,
                    sourceChoiceIndex: choice.sourceIndex
                });
                current = current.parent;
            }
            decisions.reverse();
            return decisions;
        }

        addVector(base, contribution, caps) {
            const result = new Array(base.length);
            for (let index = 0; index < base.length; index++) {
                result[index] = Math.min(
                    caps[index],
                    base[index] + contribution[index]
                );
                if (Object.is(result[index], -0)) {
                    result[index] = 0;
                }
            }
            return result;
        }

        materializeLabel(label) {
            if (label.requirements !== null) {
                return label;
            }
            const choice = label.decision.choice;
            label.requirements = this.addVector(
                label.parent.requirements,
                choice.requirements,
                this.requirementCaps
            );
            label.objectives = this.addVector(
                label.parent.objectives,
                choice.objectives,
                this.objectiveCaps
            );
            return label;
        }

        capVector(vector, caps) {
            return vector.map((value, index) =>
                Math.min(value, caps[index])
            );
        }

        normalizeLayers(inputLayers) {
            const layerKeys = new Set();
            return inputLayers.map((inputLayer, sourceIndex) => {
                const layerObject = Array.isArray(inputLayer)
                    ? { choices: inputLayer }
                    : inputLayer || {};
                const rawKey = layerObject.key !== undefined
                    ? layerObject.key
                    : layerObject.id !== undefined
                        ? layerObject.id
                        : sourceIndex;
                const key = String(rawKey);
                if (layerKeys.has(key)) {
                    throw new Error(
                        `layers must have unique keys; duplicate "${key}"`
                    );
                }
                layerKeys.add(key);
                const inputChoices = Array.isArray(
                    layerObject.choices
                )
                    ? layerObject.choices
                    : Array.isArray(layerObject.options)
                        ? layerObject.options
                        : [];
                const choiceKeys = new Set();
                const choices = inputChoices.map(
                    (inputChoice, choiceIndex) => {
                        const choice = inputChoice || {};
                        const rawChoiceKey =
                            choice.key !== undefined
                                ? choice.key
                                : choice.id !== undefined
                                    ? choice.id
                                    : choiceIndex;
                        const choiceKey = String(rawChoiceKey);
                        if (choiceKeys.has(choiceKey)) {
                            throw new Error(
                                `choices in layer "${key}" must ` +
                                `have unique keys; duplicate ` +
                                `"${choiceKey}"`
                            );
                        }
                        choiceKeys.add(choiceKey);
                        return {
                            key: choiceKey,
                            id: choice.id !== undefined
                                ? choice.id
                                : rawChoiceKey,
                            order: Number.isFinite(choice.order)
                                ? choice.order
                                : 0,
                            requirements: this.normalizeVector(
                                choice.requirements,
                                this.requirementCount,
                                `layers[${sourceIndex}].choices[` +
                                    `${choiceIndex}].requirements`
                            ),
                            objectives: this.normalizeVector(
                                choice.objectives,
                                this.objectiveCount,
                                `layers[${sourceIndex}].choices[` +
                                    `${choiceIndex}].objectives`
                            ),
                            structuralMask:
                                MultiChoiceLabelJoiner.toMask(
                                    choice.structuralMask
                                ),
                            nonStackMask:
                                MultiChoiceLabelJoiner.toMask(
                                    choice.nonStackMask
                                ),
                            priorityAnchor:
                                choice.priorityAnchor === true,
                            signatureTokens:
                                MultiChoiceLabelJoiner
                                    .signatureTokens(
                                        choice.signature
                                    ),
                            original: choice,
                            sourceIndex: choiceIndex
                        };
                    }
                );
                choices.sort((left, right) =>
                    left.order - right.order ||
                    left.key.localeCompare(right.key) ||
                    left.sourceIndex - right.sourceIndex
                );
                return {
                    key,
                    choices,
                    original: layerObject,
                    sourceIndex
                };
            });
        }

        getVectorLength(field, caps) {
            let length = Array.isArray(caps) ? caps.length : 0;
            for (let layerIndex = 0;
                layerIndex < this.inputLayers.length;
                layerIndex++
            ) {
                const layer = Array.isArray(
                    this.inputLayers[layerIndex]
                )
                    ? this.inputLayers[layerIndex]
                    : (
                        this.inputLayers[layerIndex] &&
                        (
                            this.inputLayers[layerIndex].choices ||
                            this.inputLayers[layerIndex].options
                        )
                    ) || [];
                for (let choiceIndex = 0;
                    choiceIndex < layer.length;
                    choiceIndex++
                ) {
                    const vector = layer[choiceIndex] &&
                        layer[choiceIndex][field];
                    if (Array.isArray(vector)) {
                        length = Math.max(length, vector.length);
                    }
                }
            }
            const initial = field === "requirements"
                ? this.options.initialRequirements
                : this.options.initialObjectives;
            if (Array.isArray(initial)) {
                length = Math.max(length, initial.length);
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
                for (let vectorIndex = 0;
                    !hasNegative && vectorIndex < vectors.length;
                    vectorIndex++
                ) {
                    hasNegative =
                        vectors[vectorIndex][dimension] < 0;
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
                    MultiChoiceLabelJoiner.stableStringify
                ).join(",") + "]";
            }
            const keys = Object.keys(value).sort();
            return "{" + keys.map(key =>
                JSON.stringify(key) + ":" +
                MultiChoiceLabelJoiner.stableStringify(value[key])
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

        static requirePositiveInteger(value, name) {
            if (!Number.isInteger(value) || value <= 0) {
                throw new TypeError(
                    `${name} must be a positive integer`
                );
            }
            return value;
        }

        static requireNonNegativeInteger(value, name) {
            if (!Number.isInteger(value) || value < 0) {
                throw new TypeError(
                    `${name} must be a non-negative integer`
                );
            }
            return value;
        }
    }

    MultiChoiceLabelJoiner.INVALID_SIGNATURE = {};

    root.MultiChoiceLabelJoiner = MultiChoiceLabelJoiner;
    if (typeof module !== "undefined" && module.exports) {
        module.exports = {
            MultiChoiceLabelJoiner
        };
    }
})(typeof globalThis !== "undefined" ? globalThis : this);

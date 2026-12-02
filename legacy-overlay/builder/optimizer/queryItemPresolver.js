/*
 * Query-specific, exact item presolver.
 *
 * The presolver deliberately knows nothing about FFBE formulas.  Its caller
 * compiles every additive, outcome-relevant value into one of three groups:
 *
 *   - objectives: values which continue to matter after a requirement is met;
 *   - requirements: values whose surplus can stop mattering at a safe cap;
 *   - structural values: non-additive facts which must match exactly.
 *
 * Requirement caps are opt-in.  A minimum requirement is capped only when its
 * descriptor supplies `certifiedRemainingLowerBound`, the lowest contribution
 * all other still-open slots can make together.  This makes the saturation
 * point:
 *
 *     minimum - baseline - certifiedRemainingLowerBound
 *
 * Negative values are never clamped to zero.  If no lower bound is known, the
 * raw value is used and surplus is preserved.
 */
var QueryItemPresolver = (function() {
    "use strict";

    var COMPILED_QUERY_MARKER = "__queryItemPresolverCompiledQuery";

    function hasOwn(object, property) {
        return Object.prototype.hasOwnProperty.call(object, property);
    }

    function assertArray(value, label) {
        if (!Array.isArray(value)) {
            throw new TypeError(label + " must be an array");
        }
    }

    function finiteNumber(value, label, defaultValue) {
        if (value === undefined || value === null || value === "") {
            if (defaultValue !== undefined) {
                return defaultValue;
            }
            throw new TypeError(label + " must be a finite number");
        }
        var number = Number(value);
        if (!Number.isFinite(number)) {
            throw new TypeError(label + " must be a finite number");
        }
        return number;
    }

    function numericContribution(value, label) {
        return finiteNumber(value, label, 0);
    }

    function readPath(object, path) {
        var parts = Array.isArray(path) ? path : String(path).split(".");
        var value = object;
        for (var index = 0; index < parts.length; index++) {
            if (value === undefined || value === null) {
                return undefined;
            }
            value = value[parts[index]];
        }
        return value;
    }

    function normalizeDescriptor(descriptor, label) {
        if (typeof descriptor === "string") {
            return {
                name: descriptor,
                path: descriptor
            };
        }
        if (!descriptor || typeof descriptor !== "object") {
            throw new TypeError(label + " must be a string or an object");
        }
        if (!descriptor.name || typeof descriptor.name !== "string") {
            throw new TypeError(label + ".name must be a non-empty string");
        }
        return descriptor;
    }

    function compileValueReader(descriptor) {
        if (typeof descriptor.read === "function") {
            return descriptor.read;
        }
        var path = hasOwn(descriptor, "path") ? descriptor.path : descriptor.name;
        return function(source) {
            return readPath(source, path);
        };
    }

    function assertUniqueNames(definitions, label) {
        var names = new Set();
        for (var index = 0; index < definitions.length; index++) {
            if (names.has(definitions[index].name)) {
                throw new TypeError(label + " contains duplicate name \"" + definitions[index].name + "\"");
            }
            names.add(definitions[index].name);
        }
    }

    function stableEncode(value, ancestors) {
        var type = typeof value;
        if (value === null) {
            return "null";
        }
        if (type === "undefined") {
            return "undefined";
        }
        if (type === "string") {
            return "string:" + JSON.stringify(value);
        }
        if (type === "boolean") {
            return "boolean:" + (value ? "1" : "0");
        }
        if (type === "number") {
            if (Number.isNaN(value)) {
                return "number:NaN";
            }
            if (value === Infinity) {
                return "number:Infinity";
            }
            if (value === -Infinity) {
                return "number:-Infinity";
            }
            if (Object.is(value, -0)) {
                return "number:-0";
            }
            return "number:" + String(value);
        }
        if (type === "bigint") {
            return "bigint:" + String(value);
        }
        if (type !== "object") {
            throw new TypeError("Structural values must contain only data");
        }

        ancestors = ancestors || [];
        if (ancestors.indexOf(value) !== -1) {
            throw new TypeError("Structural values cannot contain a cycle");
        }
        ancestors.push(value);

        var encoded;
        if (Array.isArray(value)) {
            encoded = "array:[" + value.map(function(entry) {
                return stableEncode(entry, ancestors);
            }).join(",") + "]";
        } else if (value instanceof Date) {
            encoded = "date:" + value.toISOString();
        } else {
            var keys = Object.keys(value).sort();
            encoded = "object:{" + keys.map(function(key) {
                return JSON.stringify(key) + ":" + stableEncode(value[key], ancestors);
            }).join(",") + "}";
        }

        ancestors.pop();
        return encoded;
    }

    function normalizeUnorderedArray(value) {
        if (value === undefined || value === null) {
            return [];
        }
        if (!Array.isArray(value)) {
            throw new TypeError("An unordered structural value must be an array");
        }
        var bySignature = new Map();
        for (var index = 0; index < value.length; index++) {
            var signature = stableEncode(value[index]);
            if (!bySignature.has(signature)) {
                bySignature.set(signature, value[index]);
            }
        }
        return Array.from(bySignature.keys()).sort().map(function(signature) {
            return bySignature.get(signature);
        });
    }

    function compileObjectives(specifications) {
        assertArray(specifications, "objectives");
        var objectives = specifications.map(function(specification, index) {
            var descriptor = normalizeDescriptor(specification, "objectives[" + index + "]");
            var direction = descriptor.direction || "max";
            if (direction !== "max" && direction !== "min") {
                throw new TypeError("objectives[" + index + "].direction must be \"max\" or \"min\"");
            }
            return {
                name: descriptor.name,
                direction: direction,
                multiplier: direction === "max" ? 1 : -1,
                read: compileValueReader(descriptor)
            };
        });
        assertUniqueNames(objectives, "objectives");
        return objectives;
    }

    function compileRequirements(specifications) {
        assertArray(specifications, "requirements");
        var requirements = specifications.map(function(specification, index) {
            var descriptor = normalizeDescriptor(specification, "requirements[" + index + "]");
            var minimum = finiteNumber(descriptor.minimum, "requirements[" + index + "].minimum");
            var baseline = finiteNumber(descriptor.baseline, "requirements[" + index + "].baseline", 0);
            var hasSaturation = hasOwn(descriptor, "saturation");
            var hasRemainingLowerBound = hasOwn(descriptor, "certifiedRemainingLowerBound");

            if (hasSaturation && hasRemainingLowerBound) {
                throw new TypeError(
                    "requirements[" + index + "] must use either saturation or " +
                    "certifiedRemainingLowerBound, not both"
                );
            }

            var saturation = Infinity;
            var capSource = "none";
            if (hasSaturation) {
                saturation = finiteNumber(
                    descriptor.saturation,
                    "requirements[" + index + "].saturation"
                );
                capSource = "explicit";
            } else if (hasRemainingLowerBound) {
                var lowerBound = finiteNumber(
                    descriptor.certifiedRemainingLowerBound,
                    "requirements[" + index + "].certifiedRemainingLowerBound"
                );
                saturation = minimum - baseline - lowerBound;
                capSource = "certifiedRemainingLowerBound";
            }

            return {
                name: descriptor.name,
                minimum: minimum,
                baseline: baseline,
                saturation: saturation,
                capped: Number.isFinite(saturation),
                capSource: capSource,
                read: compileValueReader(descriptor)
            };
        });
        assertUniqueNames(requirements, "requirements");
        return requirements;
    }

    function compileStructuralValues(specifications) {
        assertArray(specifications, "structural");
        var structural = specifications.map(function(specification, index) {
            var descriptor = normalizeDescriptor(specification, "structural[" + index + "]");
            var normalize = null;
            if (descriptor.unordered) {
                normalize = normalizeUnorderedArray;
            } else if (typeof descriptor.normalize === "function") {
                normalize = descriptor.normalize;
            } else if (descriptor.normalize !== undefined) {
                throw new TypeError("structural[" + index + "].normalize must be a function");
            }
            return {
                name: descriptor.name,
                read: compileValueReader(descriptor),
                normalize: normalize
            };
        });
        assertUniqueNames(structural, "structural");
        return structural;
    }

    function compileEntryReader(specification, fallback) {
        if (typeof specification === "function") {
            return specification;
        }
        if (typeof specification === "string" || Array.isArray(specification)) {
            return function(entry) {
                return readPath(entry, specification);
            };
        }
        if (specification !== undefined) {
            throw new TypeError("Entry readers must be functions or paths");
        }
        return fallback;
    }

    function normalizeAvailability(value, label) {
        if (value === undefined || value === null || value === "") {
            return 1;
        }
        if (value === Infinity) {
            return Infinity;
        }
        var number = Number(value);
        if (!Number.isInteger(number) || number < 0) {
            throw new TypeError(label + " must be a non-negative integer or Infinity");
        }
        return number;
    }

    function defaultSource(entry) {
        return entry && entry.item ? entry.item : entry;
    }

    function defaultAvailability(entry) {
        return entry && hasOwn(entry, "available") ? entry.available : 1;
    }

    function defaultResourceKey(entry, source, index) {
        if (entry && hasOwn(entry, "resourceKey")) {
            return {
                kind: "entryResourceKey",
                value: entry.resourceKey
            };
        }
        if (source && source.id !== undefined && source.id !== null) {
            return {
                kind: "itemId",
                value: source.id
            };
        }
        if (entry && entry.id !== undefined && entry.id !== null) {
            return {
                kind: "entryId",
                value: entry.id
            };
        }
        return {
            kind: "inputIndex",
            value: index
        };
    }

    function compileQuery(specification) {
        specification = specification || {};
        var objectives = compileObjectives(specification.objectives || []);
        var requirements = compileRequirements(specification.requirements || []);
        var structural = compileStructuralValues(specification.structural || []);
        if (objectives.length === 0 && requirements.length === 0) {
            throw new TypeError("A query needs at least one objective or requirement");
        }

        var sourceReader = compileEntryReader(specification.source, defaultSource);
        var availabilityReader = compileEntryReader(specification.availability, defaultAvailability);
        var resourceKeyReader = compileEntryReader(specification.resourceKey, defaultResourceKey);

        function vectorize(entry, index) {
            index = index === undefined ? 0 : index;
            var source = sourceReader(entry, index);
            var objectiveValues = objectives.map(function(objective) {
                return numericContribution(
                    objective.read(source, entry, index),
                    "Objective \"" + objective.name + "\""
                );
            });
            var requirementRaw = [];
            var requirementProgress = [];
            var requirementStates = [];
            for (var requirementIndex = 0; requirementIndex < requirements.length; requirementIndex++) {
                var requirement = requirements[requirementIndex];
                var raw = numericContribution(
                    requirement.read(source, entry, index),
                    "Requirement \"" + requirement.name + "\""
                );
                var progress = requirement.capped ? Math.min(raw, requirement.saturation) : raw;
                requirementRaw.push(raw);
                requirementProgress.push(progress);
                requirementStates.push({
                    name: requirement.name,
                    raw: raw,
                    progress: progress,
                    saturation: requirement.saturation,
                    capped: requirement.capped
                });
            }

            var structuralValues = structural.map(function(dimension) {
                var rawValue = dimension.read(source, entry, index);
                return dimension.normalize ?
                    dimension.normalize(rawValue, source, entry, index) :
                    rawValue;
            });
            var resourceKey = resourceKeyReader(entry, source, index);
            if (resourceKey === undefined) {
                resourceKey = {
                    kind: "inputIndex",
                    value: index
                };
            }

            var dominanceValues = objectiveValues.map(function(value, objectiveIndex) {
                return value * objectives[objectiveIndex].multiplier;
            }).concat(requirementProgress);

            return {
                entry: entry,
                source: source,
                index: index,
                available: normalizeAvailability(
                    availabilityReader(entry, source, index),
                    "Availability for input " + index
                ),
                resourceKey: resourceKey,
                resourceSignature: stableEncode(resourceKey),
                structuralValues: structuralValues,
                structuralSignature: stableEncode(structuralValues),
                objectiveValues: objectiveValues,
                requirementRaw: requirementRaw,
                requirementProgress: requirementProgress,
                requirements: requirementStates,
                dominanceValues: dominanceValues
            };
        }

        var compiled = {
            objectives: objectives.map(function(objective) {
                return {
                    name: objective.name,
                    direction: objective.direction
                };
            }),
            requirements: requirements.map(function(requirement) {
                return {
                    name: requirement.name,
                    minimum: requirement.minimum,
                    baseline: requirement.baseline,
                    saturation: requirement.saturation,
                    capped: requirement.capped,
                    capSource: requirement.capSource
                };
            }),
            structural: structural.map(function(dimension) {
                return {
                    name: dimension.name
                };
            }),
            vectorize: vectorize,
            vectorizeAll: function(entries) {
                assertArray(entries, "entries");
                return entries.map(vectorize);
            }
        };
        compiled[COMPILED_QUERY_MARKER] = true;
        compiled.compare = function(first, second) {
            return compareVectors(first, second);
        };
        compiled.dominates = function(first, second) {
            return compareVectors(first, second) === "strictlyBetter";
        };
        compiled.presolve = function(entries, options) {
            return presolveSlotFamily(entries, compiled, options);
        };
        return compiled;
    }

    function compareDominanceCoordinates(first, second) {
        var firstBetter = false;
        var secondBetter = false;
        for (var index = 0; index < first.dominanceValues.length; index++) {
            if (first.dominanceValues[index] > second.dominanceValues[index]) {
                firstBetter = true;
            } else if (first.dominanceValues[index] < second.dominanceValues[index]) {
                secondBetter = true;
            }
            if (firstBetter && secondBetter) {
                return "incomparable";
            }
        }
        if (firstBetter) {
            return "strictlyBetter";
        }
        if (secondBetter) {
            return "strictlyWorse";
        }
        return "equivalent";
    }

    function compareVectors(first, second) {
        if (!first || !second || !Array.isArray(first.dominanceValues) ||
            !Array.isArray(second.dominanceValues)) {
            throw new TypeError("compareVectors expects two compiled item vectors");
        }
        if (first.structuralSignature !== second.structuralSignature) {
            return "differentStructure";
        }
        if (first.dominanceValues.length !== second.dominanceValues.length) {
            throw new TypeError("Cannot compare vectors compiled by different queries");
        }
        return compareDominanceCoordinates(first, second);
    }

    function lexicographicDominanceOrder(first, second) {
        for (var index = 0; index < first.dominanceValues.length; index++) {
            if (first.dominanceValues[index] > second.dominanceValues[index]) {
                return -1;
            }
            if (first.dominanceValues[index] < second.dominanceValues[index]) {
                return 1;
            }
        }
        return first.index - second.index;
    }

    function positiveCapacity(availability, slotCapacity) {
        return availability === Infinity ? slotCapacity : Math.min(availability, slotCapacity);
    }

    function validateSlotCapacity(options) {
        options = options || {};
        var slotCapacity = hasOwn(options, "slotCapacity") ? options.slotCapacity : 1;
        if (!Number.isInteger(slotCapacity) || slotCapacity < 1) {
            throw new TypeError("slotCapacity must be a positive integer");
        }
        return slotCapacity;
    }

    function isCompiledQuery(query) {
        return !!(query && query[COMPILED_QUERY_MARKER]);
    }

    function presolveSlotFamily(entries, query, options) {
        assertArray(entries, "entries");
        var compiled = isCompiledQuery(query) ? query : compileQuery(query);
        var slotCapacity = validateSlotCapacity(options);
        var vectors = compiled.vectorizeAll(entries);
        if (options && options.preserveRawRequirements) {
            vectors.forEach(function(vector) {
                vector.dominanceValues = vector.dominanceValues
                    .slice(0, compiled.objectives.length)
                    .concat(vector.requirementRaw);
            });
        }
        var groupsBySignature = new Map();
        var removedByIndex = new Map();
        var comparisons = 0;

        for (var vectorIndex = 0; vectorIndex < vectors.length; vectorIndex++) {
            var vector = vectors[vectorIndex];
            if (vector.available === 0) {
                removedByIndex.set(vector.index, {
                    vector: vector,
                    entry: vector.entry,
                    reason: "unavailable",
                    dominatingCapacity: 0,
                    witnesses: []
                });
                continue;
            }
            if (!groupsBySignature.has(vector.structuralSignature)) {
                groupsBySignature.set(vector.structuralSignature, []);
            }
            groupsBySignature.get(vector.structuralSignature).push(vector);
        }

        var groupStats = [];
        var orderedVectors = [];
        groupsBySignature.forEach(function(group, signature) {
            var ordered = group.slice().sort(lexicographicDominanceOrder);
            orderedVectors = orderedVectors.concat(ordered);
            var removedInGroup = 0;

            for (var candidateIndex = 0; candidateIndex < ordered.length; candidateIndex++) {
                var candidate = ordered[candidateIndex];
                var capacityByResource = new Map();
                var witnessByResource = new Map();
                var dominatingCapacity = 0;
                var hasStrictWitness = false;

                /*
                 * A strict dominator must occur before the candidate in this
                 * lexicographic order.  Exact equivalents are ordered by input
                 * index so only earlier equivalents consume the k-copy budget.
                 */
                for (var priorIndex = 0; priorIndex < candidateIndex; priorIndex++) {
                    var prior = ordered[priorIndex];
                    comparisons++;
                    var relation = compareDominanceCoordinates(prior, candidate);
                    if (relation !== "strictlyBetter" && relation !== "equivalent") {
                        continue;
                    }

                    var resourceCapacity = positiveCapacity(prior.available, slotCapacity);
                    var previousCapacity = capacityByResource.get(prior.resourceSignature) || 0;
                    if (resourceCapacity > previousCapacity) {
                        capacityByResource.set(prior.resourceSignature, resourceCapacity);
                        witnessByResource.set(prior.resourceSignature, {
                            vector: prior,
                            relation: relation,
                            capacity: resourceCapacity
                        });
                        dominatingCapacity += resourceCapacity - previousCapacity;
                    }
                    if (relation === "strictlyBetter") {
                        hasStrictWitness = true;
                    }
                    if (dominatingCapacity >= slotCapacity) {
                        break;
                    }
                }

                if (dominatingCapacity >= slotCapacity) {
                    removedInGroup++;
                    removedByIndex.set(candidate.index, {
                        vector: candidate,
                        entry: candidate.entry,
                        reason: hasStrictWitness ? "k-dominated" : "equivalent-capacity",
                        dominatingCapacity: dominatingCapacity,
                        witnesses: Array.from(witnessByResource.values()).map(function(witness) {
                            return {
                                entry: witness.vector.entry,
                                index: witness.vector.index,
                                resourceKey: witness.vector.resourceKey,
                                capacity: witness.capacity,
                                relation: witness.relation
                            };
                        })
                    });
                }
            }

            groupStats.push({
                structuralSignature: signature,
                inputEntries: group.length,
                keptEntries: group.length - removedInGroup,
                removedEntries: removedInGroup
            });
        });

        var keptVectors = vectors.filter(function(vector) {
            return !removedByIndex.has(vector.index);
        });
        var removed = vectors.filter(function(vector) {
            return removedByIndex.has(vector.index);
        }).map(function(vector) {
            return removedByIndex.get(vector.index);
        });
        var negativeRequirementContributions = vectors.reduce(function(total, vector) {
            return total + vector.requirementRaw.filter(function(value) {
                return value < 0;
            }).length;
        }, 0);

        return {
            query: compiled,
            slotCapacity: slotCapacity,
            vectors: vectors,
            orderedVectors: orderedVectors,
            keptVectors: keptVectors,
            keptEntries: keptVectors.map(function(vector) {
                return vector.entry;
            }),
            removed: removed,
            removedEntries: removed.map(function(removal) {
                return removal.entry;
            }),
            stats: {
                inputEntries: entries.length,
                availableEntries: vectors.length - removed.filter(function(removal) {
                    return removal.reason === "unavailable";
                }).length,
                structuralGroups: groupsBySignature.size,
                comparisons: comparisons,
                keptEntries: keptVectors.length,
                removedEntries: removed.length,
                negativeRequirementContributions: negativeRequirementContributions,
                groups: groupStats
            }
        };
    }

    return {
        compileQuery: compileQuery,
        presolveSlotFamily: presolveSlotFamily,
        compareVectors: compareVectors,
        stableSignature: stableEncode
    };
})();

if (typeof module !== "undefined" && module.exports) {
    module.exports = QueryItemPresolver;
}

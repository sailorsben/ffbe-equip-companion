/*
 * Compiles FFBE equipment into the small additive vectors consumed by the
 * query presolver and label-DP solvers. Non-additive mechanics are rejected
 * explicitly so the caller can use the legacy evaluator/search instead.
 */
var FfbeOptimizerItemAdapter = (function() {
    "use strict";

    var BASE_STATS = ["hp", "mp", "atk", "def", "mag", "spr"];
    var DIRECT_STATS = new Set([
        "chainMastery",
        "lbDamage",
        "jumpDamage",
        "evoMag",
        "mpRefresh",
        "lbFillRate",
        "drawAttacks"
    ]);
    var UNSUPPORTED_STATS = new Set([
        "evade.magical",
        "monsterDamage"
    ]);

    function valueAtPath(object, path) {
        var value = object;
        var parts = String(path).split(".");
        for (var index = 0; index < parts.length; index++) {
            if (!value) {
                return 0;
            }
            value = value[parts[index]];
        }
        return Number(value) || 0;
    }

    function namedArrayValue(item, property, name, valueProperty) {
        var values = item && item[property];
        if (!Array.isArray(values)) {
            return 0;
        }
        for (var index = 0; index < values.length; index++) {
            if (values[index] && values[index].name === name) {
                return Number(values[index][valueProperty]) || 0;
            }
        }
        return 0;
    }

    function addDescriptor(descriptors, names, descriptor) {
        if (!names.has(descriptor.name)) {
            names.add(descriptor.name);
            descriptors.push(descriptor);
        }
    }

    function addBaseStatDescriptors(descriptors, names, stat) {
        addDescriptor(descriptors, names, {
            name: stat + ".equipmentFlat",
            read: function(item) {
                return item && item.type !== "visionCard"
                    ? Number(item[stat]) || 0
                    : 0;
            }
        });
        addDescriptor(descriptors, names, {
            name: stat + ".visionCardFlat",
            read: function(item) {
                return item && item.type === "visionCard"
                    ? Number(item[stat]) || 0
                    : 0;
            }
        });
        [
            [stat + ".percent", stat + "%"],
            [stat + ".total", "total_" + stat],
            [stat + ".static", "staticStats." + stat],
            [stat + ".singleWielding", "singleWielding." + stat],
            [stat + ".singleWieldingOneHanded",
                "singleWieldingOneHanded." + stat],
            [stat + ".dualWielding", "dualWielding." + stat],
            [stat + ".oneWeaponMastery", "oneWeaponMastery." + stat],
            [stat + ".esperBonus", "esperStatsBonus.all." + stat]
        ].forEach(function(definition) {
            addDescriptor(descriptors, names, {
                name: definition[0],
                read: function(item) {
                    return valueAtPath(item, definition[1]);
                }
            });
        });
    }

    function addKillerDescriptors(descriptors, names, killerType, races) {
        races.forEach(function(race) {
            addDescriptor(descriptors, names, {
                name: killerType + "Killer." + race,
                read: function(item) {
                    return namedArrayValue(
                        item,
                        "killers",
                        race,
                        killerType
                    );
                }
            });
        });
    }

    function addResistDescriptor(descriptors, names, statName) {
        var match = /^resist\|([^.]+)\.percent$/.exec(statName);
        if (!match) {
            return false;
        }
        addDescriptor(descriptors, names, {
            name: statName,
            read: function(item) {
                return namedArrayValue(
                    item,
                    "resist",
                    match[1],
                    "percent"
                );
            }
        });
        return true;
    }

    function addSkillEnhancementDescriptor(descriptors, names, skillId) {
        addDescriptor(descriptors, names, {
            name: "skillEnhancement." + skillId,
            read: function(item) {
                return valueAtPath(
                    item,
                    "skillEnhancement." + skillId
                );
            }
        });
    }

    function formulaUsesStat(formula, stat) {
        if (!formula || typeof formula !== "object") {
            return false;
        }
        if (formula.type === "condition") {
            return formulaUsesStat(formula.formula, stat);
        }
        if (formula.type === "value") {
            return formula.name === stat;
        }
        if (formula.type === "skill") {
            return (formula.lb && stat === "lbDamage")
                || formulaUsesStat(formula.value, stat);
        }
        if (formula.type === "multicast") {
            return (formula.skills || []).some(function(skill) {
                return formulaUsesStat(skill, stat);
            });
        }
        if (formula.type === "heal") {
            return stat === "spr" || stat === "mag";
        }
        if (formula.type === "damage") {
            var value = formula.value || {};
            var used = [
                "chainMastery",
                "meanDamageVariance"
            ];
            if (value.mechanism === "physical") {
                used.push(
                    "weaponElement",
                    "physicalKiller",
                    "skillEnhancement.allPhysicalAttacks"
                );
                if (value.damageType === "mind") {
                    used.push(value.use && value.use.stat || "mag");
                } else {
                    used.push(value.use && value.use.stat || "atk");
                    if (value.use) {
                        used.push("newDamageFormula");
                    }
                }
                if (value.jump) {
                    used.push(
                        "jumpDamage",
                        "skillEnhancement.jumpDamage"
                    );
                }
            } else if (value.mechanism === "magical") {
                used.push(
                    "magicalKiller",
                    "skillEnhancement.allMagicalAttacks",
                    value.damageType === "mind"
                        ? (value.use && value.use.stat || "mag")
                        : "atk"
                );
            } else if (value.mechanism === "hybrid") {
                used.push(
                    "weaponElement",
                    "physicalKiller",
                    "atk",
                    "mag"
                );
            } else if (
                value.mechanism ===
                    "summonerSkillMAG/SPRMechanism"
                || value.mechanism ===
                    "summonerSkillMAGMechanism"
                || value.mechanism ===
                    "summonerSkillSPRMechanism"
            ) {
                used.push("evoMag", "evokeDamageBoost.all");
                if (value.magSplit > 0) {
                    used.push("mag");
                }
                if (value.sprSplit > 0) {
                    used.push("spr");
                }
            } else if (
                value.mechanism === "mpMagPhysicalDamage"
                || value.mechanism === "mpMagMagicalDamage"
            ) {
                used.push(
                    "mag",
                    "mp",
                    value.mechanism === "mpMagPhysicalDamage"
                        ? "physicalKiller"
                        : "magicalKiller"
                );
                if (value.mechanism === "mpMagPhysicalDamage") {
                    used.push("weaponElement");
                }
            } else if (
                value.mechanism === "mpSprPhysicalDamage"
                || value.mechanism === "mpSprMagicalDamage"
            ) {
                used.push(
                    "spr",
                    "mp",
                    value.mechanism === "mpSprPhysicalDamage"
                        ? "physicalKiller"
                        : "magicalKiller"
                );
                if (value.mechanism === "mpSprPhysicalDamage") {
                    used.push("weaponElement");
                }
            }
            return used.includes(stat);
        }
        if (formulaUsesStat(formula.value1, stat)
                || formulaUsesStat(formula.value2, stat)) {
            return true;
        }
        return false;
    }

    function objectiveCap(name) {
        if (/^(hp|mp|atk|def|mag|spr)\.percent$/.test(name)) {
            return 400;
        }
        if (/^(hp|mp|atk|def|mag|spr)\.(singleWielding|singleWieldingOneHanded|dualWielding|oneWeaponMastery)$/.test(name)) {
            return 400;
        }
        if (/^(hp|mp|atk|def|mag|spr)\.esperBonus$/.test(name)) {
            return 200;
        }
        if (/^(physical|magical)Killer\./.test(name)) {
            return 300;
        }
        switch (name) {
            case "chainMastery":
                return 400;
            case "lbDamage":
                return 300;
            case "jumpDamage":
                return 800;
            case "evoMag":
            case "evokeDamageBoost.all":
                return 300;
            default:
                return Infinity;
        }
    }

    function compileObjectiveDescriptors(config, unsupported) {
        var descriptors = [];
        var names = new Set();
        var races = config.enemyRaces || [];
        var skillIds = config.skillIds || [];
        var requirementNames = new Set(
            (config.requirements || []).map(function(requirement) {
                return requirement.name;
            })
        );

        (config.involvedStats || []).forEach(function(stat) {
            if (config.formula
                    && requirementNames.has(stat)
                    && !formulaUsesStat(config.formula, stat)) {
                return;
            }
            if (BASE_STATS.includes(stat)) {
                addBaseStatDescriptors(descriptors, names, stat);
            } else if (stat === "physicalKiller") {
                addKillerDescriptors(
                    descriptors,
                    names,
                    "physical",
                    races
                );
            } else if (stat === "magicalKiller") {
                addKillerDescriptors(
                    descriptors,
                    names,
                    "magical",
                    races
                );
            } else if (addResistDescriptor(descriptors, names, stat)) {
                return;
            } else if (stat === "weaponElement") {
                // Elements are structural and are compiled below.
            } else if (stat === "meanDamageVariance") {
                addDescriptor(descriptors, names, {
                    name: "damageVariance.avg",
                    read: function(item) {
                        return valueAtPath(item, "damageVariance.avg");
                    }
                });
            } else if (stat === "evade.physical") {
                addDescriptor(descriptors, names, {
                    name: stat,
                    read: function(item) {
                        return valueAtPath(item, stat);
                    }
                });
            } else if (stat === "lbPerTurn") {
                ["lbFillRate", "lbPerTurn.min", "lbPerTurn.max"].forEach(
                    function(path) {
                        addDescriptor(descriptors, names, {
                            name: path,
                            read: function(item) {
                                return valueAtPath(item, path);
                            }
                        });
                    }
                );
            } else if (stat === "accuracy") {
                [
                    "accuracy",
                    "singleWielding.accuracy",
                    "singleWieldingOneHanded.accuracy"
                ].forEach(function(path) {
                    addDescriptor(descriptors, names, {
                        name: path,
                        read: function(item) {
                            return valueAtPath(item, path);
                        }
                    });
                });
            } else if (stat === "evokeDamageBoost.all") {
                addDescriptor(descriptors, names, {
                    name: stat,
                    read: function(item) {
                        return valueAtPath(item, stat);
                    }
                });
            } else if (stat.indexOf("skillEnhancement.") === 0) {
                addSkillEnhancementDescriptor(
                    descriptors,
                    names,
                    stat.slice("skillEnhancement.".length)
                );
            } else if (stat === "newDamageFormula") {
                // The relevant weapon ATK is fixed before aggregate completion.
            } else if (DIRECT_STATS.has(stat)) {
                addDescriptor(descriptors, names, {
                    name: stat,
                    read: function(item) {
                        return valueAtPath(item, stat);
                    }
                });
            } else if (UNSUPPORTED_STATS.has(stat)) {
                unsupported.add(stat);
            } else {
                unsupported.add(stat);
            }
        });

        skillIds.forEach(function(skillId) {
            addSkillEnhancementDescriptor(
                descriptors,
                names,
                String(skillId)
            );
        });
        if (!descriptors.length) {
            descriptors.push({
                name: "neutral",
                read: function() {
                    return 0;
                }
            });
        }
        return descriptors;
    }

    function getRequirementReader(name, races) {
        var resistMatch = /^resist\|([^.]+)\.percent$/.exec(name);
        if (resistMatch) {
            return function(item) {
                return namedArrayValue(
                    item,
                    "resist",
                    resistMatch[1],
                    "percent"
                );
            };
        }
        if (name === "physicalKiller" || name === "magicalKiller") {
            var killerType = name === "physicalKiller"
                ? "physical"
                : "magical";
            return function(item) {
                if (!races.length) {
                    return 0;
                }
                return races.reduce(function(total, race) {
                    return total + namedArrayValue(
                        item,
                        "killers",
                        race,
                        killerType
                    );
                }, 0) / races.length;
            };
        }
        if (BASE_STATS.includes(name)) {
            return function(item) {
                return (Number(item && item[name]) || 0)
                    + valueAtPath(item, "staticStats." + name);
            };
        }
        return function(item) {
            return valueAtPath(item, name);
        };
    }

    function compileRequirementDescriptors(config, unsupported) {
        var races = config.enemyRaces || [];
        return (config.requirements || []).map(function(requirement) {
            if (UNSUPPORTED_STATS.has(requirement.name)
                    || BASE_STATS.includes(requirement.name)
                    || requirement.name === "lbPerTurn"
                    || requirement.name === "accuracy") {
                unsupported.add(requirement.name);
            }
            var saturation = requirement.minimum;
            if (requirement.name === "physicalKiller"
                    || requirement.name === "magicalKiller") {
                saturation = 300;
            }
            return {
                name: requirement.name,
                minimum: Number(requirement.minimum) || 0,
                saturation: saturation,
                read: getRequirementReader(requirement.name, races)
            };
        });
    }

    function relevantSpecials(item) {
        var special = item && item.special;
        if (!Array.isArray(special)) {
            return [];
        }
        return special.filter(function(value) {
            return value === "dualWield"
                || value === "twoHanded"
                || value === "notStackable";
        }).sort();
    }

    function compileStructuralDescriptors(config) {
        var desirableItemIds = new Set(
            (config.desirableItemIds || []).map(String)
        );
        var preserveAllElements =
            (config.involvedStats || []).includes("weaponElement");
        var desirableElements = new Set(config.desirableElements || []);
        return [
            {
                name: "activationItemId",
                read: function(item) {
                    return item
                        && desirableItemIds.has(String(item.id))
                        ? String(item.id)
                        : null;
                }
            },
            {
                name: "elements",
                unordered: true,
                read: function(item) {
                    return (item && item.element || []).filter(
                        function(element) {
                            return preserveAllElements
                                || desirableElements.has(element);
                        }
                    );
                }
            },
            {
                name: "equippedConditions",
                read: function(item) {
                    return item && item.equipedConditions || null;
                }
            },
            {
                name: "allowUseOf",
                read: function(item) {
                    return item && item.allowUseOf || null;
                }
            },
            {
                name: "partialDualWield",
                unordered: true,
                read: function(item) {
                    return item && item.partialDualWield || [];
                }
            },
            {
                name: "special",
                unordered: true,
                read: relevantSpecials
            },
            {
                name: "notStackableSkillIds",
                unordered: true,
                read: function(item) {
                    return Object.keys(
                        item && item.notStackableSkills || {}
                    );
                }
            },
            {
                name: "chainCapFlags",
                read: function(item) {
                    return {
                        improvedDW: !!(item && item.improvedDW),
                        improvedTDW: !!(item && item.improvedTDW)
                    };
                }
            }
        ];
    }

    function structuralTokens(vector, query) {
        var tokens = [];
        for (var index = 0;
            index < vector.structuralValues.length;
            index++) {
            var value = vector.structuralValues[index];
            if (value === null
                    || value === undefined
                    || value === false
                    || (Array.isArray(value) && !value.length)
                    || (value
                        && typeof value === "object"
                        && !Array.isArray(value)
                        && Object.keys(value).every(function(key) {
                            return !value[key];
                        }))) {
                continue;
            }
            tokens.push(
                query.structural[index].name + ":"
                + QueryItemPresolver.stableSignature(value)
            );
        }
        return tokens;
    }

    function compile(config) {
        config = config || {};
        var unsupported = new Set();
        var objectives = compileObjectiveDescriptors(
            config,
            unsupported
        );
        var requirements = compileRequirementDescriptors(
            config,
            unsupported
        );
        var query = QueryItemPresolver.compileQuery({
            source: function(entry) {
                return entry && entry.item ? entry.item : entry;
            },
            availability: function(entry) {
                if (entry && entry.currentAvailable !== undefined) {
                    return entry.currentAvailable;
                }
                return entry && entry.available !== undefined
                    ? entry.available
                    : 1;
            },
            resourceKey: function(entry, item, index) {
                return item && item.id !== undefined
                    ? String(item.id)
                    : "entry:" + index;
            },
            objectives: objectives,
            requirements: requirements,
            structural: compileStructuralDescriptors(config)
        });
        var requirementCaps = query.requirements.map(function(requirement) {
            return requirement.saturation;
        });
        var objectiveCaps = objectives.map(function(objective) {
            return objectiveCap(objective.name);
        });
        var structuralBits = new Map();

        function maskForTokens(tokens) {
            var mask = 0n;
            tokens.forEach(function(token) {
                if (!structuralBits.has(token)) {
                    structuralBits.set(
                        token,
                        1n << BigInt(structuralBits.size)
                    );
                }
                mask |= structuralBits.get(token);
            });
            return mask;
        }

        function vectorize(entries) {
            return query.vectorizeAll(entries).map(function(vector) {
                var tokens = structuralTokens(vector, query);
                return {
                    entry: vector.entry,
                    sourceIndex: vector.index,
                    available: vector.available,
                    resourceKey: vector.resourceKey,
                    requirements: vector.requirementRaw,
                    objectives: vector.objectiveValues,
                    signature: tokens,
                    structuralMask: maskForTokens(tokens),
                    structuralSignature: vector.structuralSignature
                };
            });
        }

        function createDpItems(entries, options) {
            options = options || {};
            var slotCapacity = options.slots || 1;
            var presolved = query.presolve(entries, {
                slotCapacity: slotCapacity,
                // Prefix equipment can contain negative resistance or other
                // penalties. Keep raw surplus distinct until the prefix has
                // actually been added; pre-capping +400 and +500 here could
                // otherwise remove the only feasible repair item.
                preserveRawRequirements: true
            });
            var duplicateResources = new Set();
            var seenResources = new Set();
            presolved.keptVectors.forEach(function(vector) {
                if (seenResources.has(vector.resourceSignature)) {
                    duplicateResources.add(vector.resourceSignature);
                }
                seenResources.add(vector.resourceSignature);
            });
            var sharedResourceCapacities = {};
            presolved.keptVectors.forEach(function(vector) {
                if (duplicateResources.has(vector.resourceSignature)) {
                    sharedResourceCapacities[
                        vector.resourceSignature
                    ] = Math.max(
                        sharedResourceCapacities[
                            vector.resourceSignature
                        ] || 0,
                        vector.available
                    );
                }
            });
            return {
                supported: true,
                reasons: [],
                items: presolved.keptVectors.map(function(vector) {
                    var tokens = structuralTokens(vector, query);
                    return {
                        key: String(vector.index),
                        id: vector.source && vector.source.id,
                        available: vector.available,
                        requirements: vector.requirementRaw,
                        objectives: vector.objectiveValues,
                        structuralMask: maskForTokens(tokens),
                        nonStackMask: 0,
                        signature: [],
                        sharedResourceKey:
                            duplicateResources.has(
                                vector.resourceSignature
                            )
                                ? vector.resourceSignature
                                : null,
                        entry: vector.entry,
                        sourceIndex: vector.index
                    };
                }),
                sharedResourceCapacities:
                    sharedResourceCapacities,
                presolved: presolved
            };
        }

        return {
            supported: unsupported.size === 0,
            reasons: Array.from(unsupported).map(function(stat) {
                return "unsupported non-additive or unknown stat: " + stat;
            }),
            query: query,
            objectiveNames: objectives.map(function(objective) {
                return objective.name;
            }),
            requirementNames: requirements.map(function(requirement) {
                return requirement.name;
            }),
            requirementCaps: requirementCaps,
            objectiveCaps: objectiveCaps,
            vectorize: vectorize,
            createDpItems: createDpItems
        };
    }

    return {
        compile: compile
    };
})();

if (typeof module !== "undefined" && module.exports) {
    module.exports = FfbeOptimizerItemAdapter;
}

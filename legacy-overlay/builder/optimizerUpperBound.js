class OptimizerUpperBound {

    // Only formulas that are monotone in positive equipment contributions are safe
    // to evaluate against a component-wise "fantasy" build.
    static isSupportedFormula(formula) {
        if (!formula) {
            return false;
        }
        if (formula.type === "condition") {
            return OptimizerUpperBound.isSupportedFormula(formula.formula);
        }
        if (formula.type === "skill") {
            return !!formula.formulaName && OptimizerUpperBound.supportedFormulaNames.has(formula.formulaName);
        }
        if (formula.type === "value") {
            return OptimizerUpperBound.supportedValues.has(formula.name);
        }
        if (formula.type === "+" || formula.type === "*") {
            return OptimizerUpperBound.isSupportedFormula(formula.value1)
                && OptimizerUpperBound.isSupportedFormula(formula.value2);
        }
        if (formula.type === "/") {
            return OptimizerUpperBound.isSupportedFormula(formula.value1)
                && formula.value2
                && formula.value2.type === "constant"
                && formula.value2.value > 0;
        }
        if (formula.type === "constant" || formula.type === "chainMultiplier") {
            return formula.value >= 0;
        }
        return false;
    }

    static hasSafeFeasibilityConditions(formula) {
        return !!formula
            && formula.type === "condition"
            && OptimizerUpperBound.isSafeFeasibilityCondition(formula.condition);
    }

    static getSafeFeasibilityRequirements(formula) {
        if (!OptimizerUpperBound.hasSafeFeasibilityConditions(formula)) {
            return [];
        }
        const requirementsByName = {};
        OptimizerUpperBound.collectSafeFeasibilityRequirements(
            formula.condition,
            requirementsByName
        );
        return Object.keys(requirementsByName).map(name => ({
            name,
            minimum: requirementsByName[name]
        }));
    }

    static collectSafeFeasibilityRequirements(condition, requirementsByName) {
        if (condition.type === "AND") {
            OptimizerUpperBound.collectSafeFeasibilityRequirements(
                condition.value1,
                requirementsByName
            );
            OptimizerUpperBound.collectSafeFeasibilityRequirements(
                condition.value2,
                requirementsByName
            );
        } else if (condition.type === ">") {
            const name = condition.value1.name;
            requirementsByName[name] = Math.max(
                requirementsByName[name] || Number.NEGATIVE_INFINITY,
                Number(condition.value2.value)
            );
        }
    }

    static isSafeFeasibilityCondition(condition) {
        if (!condition) {
            return false;
        }
        if (condition.type === "AND" || condition.type === "OR") {
            return OptimizerUpperBound.isSafeFeasibilityCondition(condition.value1)
                && OptimizerUpperBound.isSafeFeasibilityCondition(condition.value2);
        }
        if (condition.type !== ">"
                || !condition.value1
                || condition.value1.type !== "value"
                || !condition.value2
                || condition.value2.type !== "constant"
                || !Number.isFinite(Number(condition.value2.value))) {
            return false;
        }

        const name = condition.value1.name;
        return OptimizerUpperBound.safeFeasibilityValues.has(name)
            || /^resist\|[^.]+\.percent$/.test(name);
    }

    static createUpperBoundBuild(build, index, typeCombination, dataWithConditionItems, fixedItems, itemBasedSkills, selectedEspers) {
        const upperBoundBuild = build.slice();

        for (let slotIndex = index; slotIndex <= 10; slotIndex++) {
            if (fixedItems[slotIndex]) {
                upperBoundBuild[slotIndex] = fixedItems[slotIndex];
            } else if (typeCombination[slotIndex]) {
                upperBoundBuild[slotIndex] = OptimizerUpperBound.createFantasyItem(
                    dataWithConditionItems[typeCombination[slotIndex]],
                    typeCombination[slotIndex]
                );
            } else {
                upperBoundBuild[slotIndex] = null;
            }
        }

        for (let skillIndex = itemBasedSkills.length; skillIndex--;) {
            const skill = itemBasedSkills[skillIndex];
            if (!upperBoundBuild.includes(skill)) {
                if (!OptimizerUpperBound.positiveCloneCache.has(skill)) {
                    OptimizerUpperBound.positiveCloneCache.set(skill, OptimizerUpperBound.positiveClone(skill));
                }
                upperBoundBuild.push(OptimizerUpperBound.positiveCloneCache.get(skill));
            }
        }

        if (fixedItems[11]) {
            upperBoundBuild[11] = fixedItems[11];
        } else if (selectedEspers && selectedEspers.length) {
            if (!OptimizerUpperBound.fantasyEsperCache.has(selectedEspers)) {
                const fantasyEsper = {};
                selectedEspers.forEach(esper => OptimizerUpperBound.mergePositiveValues(fantasyEsper, esper));
                OptimizerUpperBound.fantasyEsperCache.set(selectedEspers, fantasyEsper);
            }
            upperBoundBuild[11] = OptimizerUpperBound.fantasyEsperCache.get(selectedEspers);
        } else {
            upperBoundBuild[11] = null;
        }

        return upperBoundBuild;
    }

    static createFantasyItem(itemPool, type) {
        const fantasyItem = {
            name: `Upper bound ${type}`,
            type,
            placeHolder: false
        };
        if (!itemPool) {
            return fantasyItem;
        }
        if (OptimizerUpperBound.fantasyItemCache.has(itemPool)) {
            return OptimizerUpperBound.fantasyItemCache.get(itemPool);
        }

        // This deliberately combines mutually exclusive best properties from
        // different items. No real item can be stronger component-by-component,
        // so its score is a safe upper bound for supported monotone formulas.
        for (let groupIndex = itemPool.keptItems.length; groupIndex--;) {
            const equivalents = itemPool.keptItems[groupIndex].equivalents;
            for (let equivalentIndex = equivalents.length; equivalentIndex--;) {
                OptimizerUpperBound.mergePositiveValues(fantasyItem, equivalents[equivalentIndex].item);
            }
        }
        fantasyItem.name = `Upper bound ${type}`;
        fantasyItem.type = type;
        delete fantasyItem.id;
        OptimizerUpperBound.fantasyItemCache.set(itemPool, fantasyItem);
        return fantasyItem;
    }

    static positiveClone(value, key = "") {
        if (typeof value === "number") {
            return Math.max(0, value);
        }
        if (typeof value === "boolean") {
            return value;
        }
        if (!value || typeof value !== "object") {
            return value;
        }
        if (Array.isArray(value)) {
            if (key === "killers" || key === "resist") {
                return value.map(entry => OptimizerUpperBound.positiveClone(entry));
            }
            return [];
        }

        const result = {};
        Object.keys(value).forEach(childKey => {
            if (!OptimizerUpperBound.ignoredKeys.has(childKey)) {
                result[childKey] = OptimizerUpperBound.positiveClone(value[childKey], childKey);
            }
        });
        return result;
    }

    static mergePositiveValues(target, source) {
        if (!source) {
            return target;
        }
        Object.keys(source).forEach(key => {
            if (OptimizerUpperBound.ignoredKeys.has(key)) {
                return;
            }
            const sourceValue = source[key];
            if (typeof sourceValue === "number") {
                target[key] = Math.max(target[key] || 0, sourceValue, 0);
            } else if (typeof sourceValue === "boolean") {
                target[key] = target[key] || sourceValue;
            } else if (Array.isArray(sourceValue)) {
                if (key === "killers" || key === "resist") {
                    target[key] = OptimizerUpperBound.mergeNamedValues(target[key] || [], sourceValue);
                }
            } else if (sourceValue && typeof sourceValue === "object") {
                if (!target[key] || typeof target[key] !== "object" || Array.isArray(target[key])) {
                    target[key] = {};
                }
                OptimizerUpperBound.mergePositiveValues(target[key], sourceValue);
            }
        });
        return target;
    }

    static mergeNamedValues(target, source) {
        const resultByName = {};
        target.forEach(entry => {
            resultByName[entry.name] = OptimizerUpperBound.positiveClone(entry);
            resultByName[entry.name].name = entry.name;
        });
        source.forEach(entry => {
            if (!resultByName[entry.name]) {
                resultByName[entry.name] = { name: entry.name };
            }
            OptimizerUpperBound.mergePositiveValues(resultByName[entry.name], entry);
            resultByName[entry.name].name = entry.name;
        });
        return Object.keys(resultByName).map(name => resultByName[name]);
    }
}

OptimizerUpperBound.supportedFormulaNames = new Set([
    "physicalDamage",
    "magicalDamage",
    "hybridDamage",
    "jumpDamage",
    "magDamageWithPhysicalMechanism",
    "sprDamageWithPhysicalMechanism",
    "defDamageWithPhysicalMechanism",
    "magDamageWithPhysicalMechanismMultiCast",
    "sprDamageWithPhysicalMechanismMultiCast",
    "defDamageWithPhysicalMechanismMultiCast",
    "atkDamageWithMagicalMechanism",
    "atkDamageWithMagicalMechanismMultiCast",
    "sprDamageWithMagicalMechanism",
    "atkDamageWithFixedMechanism",
    "physicalDamageMultiCast",
    "fixedDamageWithPhysicalMechanism",
    "summonerSkillMAG/SPRMechanism",
    "summonerSkillMAGMechanism",
    "summonerSkillSPRMechanism",
    "mpMagPhysicalDamage",
    "mpMagMagicalDamage",
    "mpSprPhysicalDamage",
    "mpSprMagicalDamage"
]);

OptimizerUpperBound.supportedValues = new Set([
    "hp",
    "mp",
    "atk",
    "def",
    "mag",
    "spr",
    "mpRefresh",
    "evade.physical",
    "evade.magical",
    "physicalKiller",
    "magicalKiller",
    "lbPerTurn",
    "lbFillRate",
    "accuracy",
    "drawAttacks",
    "lbDamage",
    "jumpDamage",
    "evoMag",
    "evokeDamageBoost.all"
]);

OptimizerUpperBound.safeFeasibilityValues = new Set([
    "hp",
    "mp",
    "atk",
    "def",
    "mag",
    "spr",
    "mpRefresh",
    "evade.physical",
    "evade.magical",
    "physicalKiller",
    "magicalKiller",
    "lbPerTurn",
    "lbFillRate",
    "accuracy",
    "drawAttacks",
    "lbDamage",
    "jumpDamage",
    "evoMag",
    "evokeDamageBoost.all"
]);

OptimizerUpperBound.ignoredKeys = new Set([
    "id",
    "name",
    "type",
    "icon",
    "access",
    "special",
    "element",
    "equipedConditions",
    "exclusiveUnits",
    "exclusiveSex",
    "notStackableSkills"
]);

OptimizerUpperBound.fantasyItemCache = new WeakMap();
OptimizerUpperBound.fantasyEsperCache = new WeakMap();
OptimizerUpperBound.positiveCloneCache = new WeakMap();

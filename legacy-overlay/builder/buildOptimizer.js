class BuildOptimizer {
    constructor(allItemVersions, buildCounterUpdateCallback) {
        this.allItemVersions = allItemVersions;
        this.goalVariation = "avg";
        this._alreadyUsedEspers = [];
        this.buildCounter = 0;
        this.warmStartBuildCounter = 0;
        this.exactBuildCounter = 0;
        this.practicalItemsConsidered = 0;
        this.practicalItemsRetained = 0;
        this.excludedImprovementCount = 0;
        this.aggregateDpRuns = 0;
        this.aggregateDpCacheHits = 0;
        this.aggregateLabelsGenerated = 0;
        this.aggregateCompletionsEvaluated = 0;
        this.aggregatePrefixesCollected = 0;
        this.aggregatePrefixesSolved = 0;
        this.aggregatePrefixesUpperBoundSkipped = 0;
        this.buildCounterUpdateCallback = buildCounterUpdateCallback;
    }
    
    set unitBuild(unitBuild) {
        this._unitBuild = unitBuild;
        this.aggregatePackageCache = new Map();
        this.aggregateJoinCache = new Map();
        this.aggregateFamilyInputCache = new WeakMap();
        this.aggregateQueryAdapter = null;
        this.desirableElements = [];
        this.desirableItemIds = [];
        for (var index = 0, len = this._unitBuild.unit.skills.length; index < len; index++) {
            var skill = this._unitBuild.unit.skills[index];
            if (skill.equipedConditions) {
                for (var i = skill.equipedConditions.length; i--;) {
                    if (!elementList.includes(skill.equipedConditions[i]) && !typeList.includes(skill.equipedConditions[i])) {
                        if (!this._unitBuild.fixedItemsIds.includes(skill.equipedConditions[i]) && !this.desirableItemIds.includes(skill.equipedConditions[i])) {
                            if (Array.isArray(skill.equipedConditions[i])) {
                                this.desirableItemIds = this.desirableItemIds.concat(skill.equipedConditions[i]);
                            } else {
                                this.desirableItemIds.push(skill.equipedConditions[i]);
                            }        
                        }
                    }
                }
            }
        }
    }
    
    set alreadyUsedEspers(alreadyUsedEspers) {
        this._alreadyUsedEspers = alreadyUsedEspers;
    }
    
    optimizeFor(typeCombinations, betterBuildFoundCallback) {
        this.buildCounter = 0;
        this.warmStartBuildCounter = 0;
        this.exactBuildCounter = 0;
        this.practicalItemsConsidered = 0;
        this.practicalItemsRetained = 0;
        this.excludedImprovementCount = 0;
        this.aggregateDpRuns = 0;
        this.aggregateDpCacheHits = 0;
        this.aggregateLabelsGenerated = 0;
        this.aggregateCompletionsEvaluated = 0;
        this.aggregatePrefixesCollected = 0;
        this.aggregatePrefixesSolved = 0;
        this.aggregatePrefixesUpperBoundSkipped = 0;
        this.elementalConditionItemsByType = {};
        this.betterBuildFoundCallback = betterBuildFoundCallback;
        this.itemConditionalElements = {};
        this.dataWithConditionByType = this.preprocessDataWithCondition();
        const elementBasedSkills = this.getElementBasedSkills();
        const itemBasedSkills = this.getItemBasedSkills();
        const canBoundFixedItems = !this.hasUnresolvedFixedItems();
        const canBoundEsperIdentity = !this.hasSpecificEsperStatBonus();
        this.useScoreUpperBounds = canBoundFixedItems
            && canBoundEsperIdentity
            && OptimizerUpperBound.isSupportedFormula(this._unitBuild.formula);
        this.useFeasibilityUpperBounds = canBoundFixedItems
            && canBoundEsperIdentity
            && OptimizerUpperBound.hasSafeFeasibilityConditions(this._unitBuild.formula);
        this.useUpperBounds = this.useScoreUpperBounds || this.useFeasibilityUpperBounds;
        this.feasibilityRequirements = OptimizerUpperBound.getSafeFeasibilityRequirements(
            this._unitBuild.formula
        );
        this.warmStartVisitedCount = 0;
        this.exactVisitedCount = 0;
        this.warmStartBestValue = Number.NEGATIVE_INFINITY;
        this.refinedBestValue = Number.NEGATIVE_INFINITY;
        if (!Number.isFinite(this.warmStartNodeBudget)) {
            this.warmStartNodeBudget = 12000;
        }
        if (!Number.isFinite(this.warmStartCandidateLimit)) {
            this.warmStartCandidateLimit = 6;
        }
        if (this.enableNeighborhoodRefinement === undefined) {
            this.enableNeighborhoodRefinement = true;
        }
        this.upperBoundPrunedCount = 0;
        this.dataWithCondition.forEach(entry => {
            entry.item.equipedConditions.forEach(condition => {
                if (elementList.includes(condition)) {
                    if (!this.itemConditionalElements[condition]) {
                        this.itemConditionalElements[condition] = [];
                    }
                    this.itemConditionalElements[condition].push(entry);
                }
            })
        })
        var combinationsNumber = typeCombinations.length;
        for (var index = 0, len = combinationsNumber; index < len; index++) {
            var dataWithdConditionItems = this.createItemPoolsForCombination(
                typeCombinations[index].combination,
                typeCombinations[index].fixedItems,
                typeCombinations[index].forcedItems
            );
            var applicableSkills = this.getApplicableSkillsForCombination(
                typeCombinations[index].combination
            );
            
            if (this.useEspers) {
                this.selectedEspers = this.selectEspers(this._alreadyUsedEspers, this.enemyStats, typeCombinations[index].combination);
            } else {
                this.selectedEspers = [];
            }
            
            var build;
            if (this.warmStartNodeBudget > 0) {
                this.searchMode = "warmStart";
                const aggregateForCombination =
                    this.useAggregateOptimizer === true
                    && this.canUseAggregateCompletion(
                        typeCombinations[index].combination,
                        typeCombinations[index].fixedItems
                    );
                const combinationBudget =
                    this.getWarmStartBudgetPerCombination();
                this.aggregateSolveReserve =
                    aggregateForCombination
                        && combinationBudget >= 64
                        ? Math.min(
                            combinationBudget - 1,
                            Math.max(
                                128,
                                Math.floor(combinationBudget * 0.75)
                            )
                        )
                        : 0;
                this.warmStartNodesRemaining =
                    combinationBudget - this.aggregateSolveReserve;
                this.aggregatePrefixCandidates = [];
                this.collectAggregatePrefixes =
                    aggregateForCombination;
                build = [null, null, null, null, null, null, null, null, null, null,null, null].concat(applicableSkills);
                this.findBestBuildForCombination(0, build, typeCombinations[index].combination, dataWithdConditionItems, typeCombinations[index].fixedItems, elementBasedSkills, itemBasedSkills);
                this.collectAggregatePrefixes = false;
                this.warmStartNodesRemaining +=
                    this.aggregateSolveReserve;
                if (aggregateForCombination
                        && this.aggregatePrefixCandidates.length) {
                    this.processAggregatePrefixes(
                        typeCombinations[index],
                        elementBasedSkills,
                        itemBasedSkills
                    );
                }
                const warmStartValue = this._unitBuild.buildValue
                    && this._unitBuild.buildValue[this.goalVariation];
                if (Number.isFinite(warmStartValue)) {
                    this.warmStartBestValue = Math.max(
                        this.warmStartBestValue,
                        warmStartValue
                    );
                }

                if (this.enableNeighborhoodRefinement
                        && !this.useAggregateOptimizer) {
                    this.refineCurrentBuildForCombination(
                        typeCombinations[index],
                        applicableSkills,
                        elementBasedSkills,
                        itemBasedSkills
                    );
                    const refinedValue = this._unitBuild.buildValue
                        && this._unitBuild.buildValue[this.goalVariation];
                    if (Number.isFinite(refinedValue)) {
                        this.refinedBestValue = Math.max(
                            this.refinedBestValue,
                            refinedValue
                        );
                    }
                }
                if (this.runExactSearch === false
                        && !this.useAggregateOptimizer) {
                    this.refineWithExcludedItems(
                        typeCombinations[index],
                        dataWithdConditionItems,
                        applicableSkills,
                        elementBasedSkills,
                        itemBasedSkills
                    );
                }
            }

            if (this.runExactSearch !== false) {
                this.searchMode = "exact";
                build = [null, null, null, null, null, null, null, null, null, null,null, null].concat(applicableSkills);
                this.findBestBuildForCombination(0, build, typeCombinations[index].combination, dataWithdConditionItems, typeCombinations[index].fixedItems, elementBasedSkills, itemBasedSkills);
            }
        }
        this.searchMode = "exact";
        this.buildCounterUpdateCallback(this.buildCounter);
    }

    getWarmStartBudgetPerCombination() {
        if (this.runExactSearch !== false
                || !Number.isFinite(this.practicalTotalNodeBudget)
                || !Number.isFinite(this.totalTypeCombinations)
                || this.totalTypeCombinations < 1) {
            return this.warmStartNodeBudget;
        }
        const dividedBudget = Math.floor(
            this.practicalTotalNodeBudget / this.totalTypeCombinations
        );
        return Math.max(
            this.practicalMinimumNodesPerCombination || 256,
            Math.min(this.warmStartNodeBudget, dividedBudget)
        );
    }

    createItemPoolsForCombination(typeCombination, fixedItems, forcedItems) {
        const itemPools = {};
        for (let slotIndex = 0; slotIndex < 11; slotIndex++) {
            const type = typeCombination[slotIndex];
            if (type && !itemPools[type]) {
                itemPools[type] = this.selectItems(
                    type,
                    typeCombination,
                    fixedItems,
                    forcedItems,
                    this.dataWithCondition
                );
            }
        }
        return itemPools;
    }

    getApplicableSkillsForCombination(typeCombination) {
        const applicableSkills = [];
        for (let skillIndex = this._unitBuild.unit.skills.length; skillIndex--;) {
            const skill = this._unitBuild.unit.skills[skillIndex];
            if (this.areConditionOKBasedOnTypeCombination(
                skill,
                typeCombination,
                this._unitBuild.level,
                this._unitBuild._exAwakeningLevel
            )) {
                applicableSkills.push(skill);
            }
        }
        return applicableSkills;
    }

    refineCurrentBuildForCombination(typeCombinationEntry, applicableSkills, elementBasedSkills, itemBasedSkills) {
        const incumbent = this._unitBuild.build;
        const incumbentValue = this._unitBuild.buildValue
            && this._unitBuild.buildValue[this.goalVariation];
        const typeCombination = typeCombinationEntry.combination;
        if (!incumbent
                || !Number.isFinite(incumbentValue)
                || incumbentValue < 0
                || !this.buildMatchesTypeCombination(incumbent, typeCombination)) {
            return;
        }

        const neighborhoods = [
            [4, 5],
            [6, 7, 8, 9],
            [0, 1, 6, 7, 8, 9],
            [2, 3, 4, 5, 10]
        ];
        const originalCandidateLimit = this.warmStartCandidateLimit;
        this.warmStartCandidateLimit = Math.max(originalCandidateLimit, 8);

        for (let neighborhoodIndex = 0; neighborhoodIndex < neighborhoods.length; neighborhoodIndex++) {
            const currentIncumbent = this._unitBuild.build.slice();
            const releasedSlots = new Set(neighborhoods[neighborhoodIndex]);
            const neighborhoodFixedItems = typeCombinationEntry.fixedItems.slice();
            for (let slotIndex = 0; slotIndex < 12; slotIndex++) {
                if (!releasedSlots.has(slotIndex) && !neighborhoodFixedItems[slotIndex]) {
                    neighborhoodFixedItems[slotIndex] = currentIncumbent[slotIndex];
                }
            }

            const forcedItemIds = neighborhoodFixedItems
                .slice(0, 11)
                .filter(item => item && item.id)
                .map(item => item.id);
            const itemPools = this.createItemPoolsForCombination(
                typeCombination,
                neighborhoodFixedItems,
                forcedItemIds
            );
            this.searchMode = "warmStart";
            this.warmStartNodesRemaining = Math.max(
                2000,
                Math.floor(this.warmStartNodeBudget / 3)
            );
            const build = [
                null, null, null, null, null, null,
                null, null, null, null, null, null
            ].concat(applicableSkills);
            this.findBestBuildForCombination(
                0,
                build,
                typeCombination,
                itemPools,
                neighborhoodFixedItems,
                elementBasedSkills,
                itemBasedSkills
            );
        }
        this.warmStartCandidateLimit = originalCandidateLimit;
    }

    buildMatchesTypeCombination(build, typeCombination) {
        for (let slotIndex = 0; slotIndex < 11; slotIndex++) {
            const item = build[slotIndex];
            if (typeCombination[slotIndex]) {
                if (!item || item.placeHolder || item.type !== typeCombination[slotIndex]) {
                    return false;
                }
            } else if (item && !item.placeHolder) {
                return false;
            }
        }
        return true;
    }

    refineWithExcludedItems(typeCombinationEntry, itemPools, applicableSkills, elementBasedSkills, itemBasedSkills) {
        const typeCombination = typeCombinationEntry.combination;
        if (!this._unitBuild.build
                || !this._unitBuild.buildValue
                || !Number.isFinite(this._unitBuild.buildValue[this.goalVariation])
                || this._unitBuild.buildValue[this.goalVariation] < 0
                || !this.buildMatchesTypeCombination(this._unitBuild.build, typeCombination)) {
            return;
        }

        for (let pass = 0; pass < 4; pass++) {
            const incumbent = this._unitBuild.build;
            const incumbentValue = this._unitBuild.buildValue[this.goalVariation];
            let bestReplacement = null;

            Object.keys(itemPools).forEach(type => {
                const excludedEntries = itemPools[type].excludedEntries || [];
                if (!excludedEntries.length) {
                    return;
                }
                const compatibleSlots = [];
                for (let slotIndex = 0; slotIndex < 11; slotIndex++) {
                    if (typeCombination[slotIndex] === type
                            && !typeCombinationEntry.fixedItems[slotIndex]) {
                        compatibleSlots.push(slotIndex);
                    }
                }

                excludedEntries.forEach(entry => {
                    compatibleSlots.forEach(slotIndex => {
                        if (incumbent[slotIndex]
                                && incumbent[slotIndex].id === entry.item.id) {
                            return;
                        }
                        const copiesAlreadyUsed = incumbent
                            .slice(0, 11)
                            .filter((item, index) =>
                                index !== slotIndex
                                && item
                                && item.id === entry.item.id
                            ).length;
                        if (copiesAlreadyUsed >= entry.available) {
                            return;
                        }

                        const equipment = incumbent.slice(0, 12);
                        equipment[slotIndex] = entry.item;
                        const candidate = this.addConditionalSkillsToBuild(
                            equipment,
                            applicableSkills,
                            elementBasedSkills,
                            itemBasedSkills
                        );
                        const value = calculateBuildValueWithFormula(
                            candidate,
                            this._unitBuild,
                            this.enemyStats,
                            this._unitBuild.formula,
                            this.goalVariation
                        );
                        if (value !== -1
                                && Number.isFinite(value[this.goalVariation])
                                && value[this.goalVariation] > incumbentValue
                                && (!bestReplacement
                                    || value[this.goalVariation]
                                        > bestReplacement.value[this.goalVariation])) {
                            bestReplacement = {
                                build: candidate,
                                value
                            };
                        }
                    });
                });
            });

            if (!bestReplacement) {
                break;
            }
            if (bestReplacement.value.switchWeapons) {
                const rightHand = bestReplacement.build[0];
                bestReplacement.build[0] = bestReplacement.build[1];
                bestReplacement.build[1] = rightHand;
            }
            this._unitBuild.build = bestReplacement.build.slice();
            this._unitBuild.buildValue = bestReplacement.value;
            this.excludedImprovementCount++;
            this.betterBuildFoundCallback(
                this._unitBuild.build,
                this._unitBuild.buildValue,
                this._unitBuild.freeSlots || 0
            );
        }
    }

    addConditionalSkillsToBuild(equipment, applicableSkills, elementBasedSkills, itemBasedSkills) {
        const build = equipment.slice(0, 12).concat(applicableSkills);
        elementBasedSkills.concat(itemBasedSkills).forEach(skill => {
            if (!build.includes(skill) && areConditionOK(skill, build)) {
                build.push(skill);
            }
        });
        return build;
    }
    
    selectEspers(alreadyUsedEspers, enemyStats, typeCombination) {
        var selectedEspers = [];
        let espersToUse = {};
        Object.keys(this.espers).forEach(name => {
            let e = this.espers[name];
            if (e.conditional && e.conditional.some(c => typeCombination.includes(c.equipedCondition))) {
                e = JSON.parse(JSON.stringify(e));
                e.conditional.filter(c => typeCombination.includes(c.equipedCondition)).forEach(c => {
                   baseStats.forEach(s => {
                       if (c[s+'%']) {
                           addToStat(e, s+'%', c[s+'%']);
                       }
                   }) 
                });
            }
            espersToUse[name] = e;
        })
        var keptEsperRoot = EsperTreeComparator.sort(espersToUse, alreadyUsedEspers, this._unitBuild.involvedStats, enemyStats);
        for (var index = keptEsperRoot.children.length; index--;) {
            if (!selectedEspers.includes(keptEsperRoot.children[index])) {
                selectedEspers.push(keptEsperRoot.children[index].esper);
            }
        }
        this._unitBuild.unit.skills.filter(skill => skill.esperStatsBonus && Object.keys(skill.esperStatsBonus).some(esper => esper != 'all')).forEach(skill => {
            Object.keys(skill.esperStatsBonus)
                .filter(esper => esper != 'all')
                .filter(esperName => !alreadyUsedEspers.includes(esperName))
                .forEach(esperName => {
                if (!selectedEspers.includes(espersToUse[esperName])) {
                    selectedEspers.push(espersToUse[esperName]);
                }
            });
        });
        return selectedEspers;
    }

    preprocessDataWithCondition() {
        var result = {};
    
        for (var index = 0, len = this.dataWithCondition.length; index < len; index++) {
            var entry = this.dataWithCondition[index];
            var item = entry.item;
            var type = item.type;
    
            if (!result[type]) {
                result[type] = {
                    owned: [],
                    notOwned: []
                };
            }
    
            if (entry.owned) {
                result[type].owned.push(entry);
            } else {
                result[type].notOwned.push(entry);
            }
        }
    
        return result;
    }
    
    selectItems(type, typeCombination, fixedItems, forcedItems, dataWithCondition) {
        const forcedItemCounts = {};
        forcedItems.forEach(itemId => {
            forcedItemCounts[itemId] = (forcedItemCounts[itemId] || 0) + 1;
        });
        var itemsOfType = this.dataByType[type];
        var dataWithoutConditionIds = new Set();
        for (var index = itemsOfType.length; index--; ) {
            if (!dataWithoutConditionIds.has(itemsOfType[index].item.id)) {
                dataWithoutConditionIds.add(itemsOfType[index].item.id);
            }
        }
        var tempResult = itemsOfType.slice();
        var dataWithConditionKeyAlreadyAddedOwned = new Set();
        var dataWithConditionKeyAlreadyAddedNotOwned = new Set();
    
        var dataWithConditionForType = this.dataWithConditionByType[type] || { owned: [], notOwned: [] };
    
        for (var index = 0, len = dataWithConditionForType.owned.length; index < len; index++) {
            var entry = dataWithConditionForType.owned[index];
            var item = entry.item;
            var allFound = true;
            for (var conditionIndex in item.equipedConditions) {
                let condition = item.equipedConditions[conditionIndex];
                if (!typeCombination.includes(condition)) {
                    allFound = false;
                    break;
                }
            }
            if (allFound) {
                if (dataWithoutConditionIds && dataWithoutConditionIds.has(entry.item.id)) {
                    for (var alreadyAddedIndex = tempResult.length; alreadyAddedIndex--;) {
                        if (tempResult[alreadyAddedIndex].item.id == entry.item.id) {
                            tempResult.splice(alreadyAddedIndex,1);
                            break;    
                        }
                    }
                }
    
                tempResult.push(entry);
                dataWithConditionKeyAlreadyAddedOwned.add(item.id);
            }
        }
    
        for (var index = 0, len = dataWithConditionForType.notOwned.length; index < len; index++) {
            var entry = dataWithConditionForType.notOwned[index];
            var item = entry.item;
            var allFound = true;
            for (var conditionIndex in item.equipedConditions) {
                let condition = item.equipedConditions[conditionIndex];
                if (!typeCombination.includes(condition)) {
                    allFound = false;
                    break;
                }
            }
            if (allFound) {
                if (dataWithoutConditionIds && dataWithoutConditionIds.has(entry.item.id)) {
                    for (var alreadyAddedIndex = tempResult.length; alreadyAddedIndex--;) {
                        if (tempResult[alreadyAddedIndex].item.id == entry.item.id) {
                            tempResult.splice(alreadyAddedIndex,1);
                            break;    
                        }
                    }
                }
    
                tempResult.push(entry);
                dataWithConditionKeyAlreadyAddedNotOwned.add(item.id);
            }
        }
        
        var numberNeeded = 0;
        for (var slotIndex = typeCombination.length; slotIndex--;) {
            if (typeCombination[slotIndex] == type && !fixedItems[slotIndex]) {
                numberNeeded++;
            }
        }
        var excludedEntries = [];
        if (this.runExactSearch === false
                && !this.useAggregateOptimizer
                && numberNeeded > 0) {
            const practicalSelection = this.selectPracticalEntries(
                tempResult,
                type,
                numberNeeded,
                typeCombination,
                fixedItems
            );
            tempResult = practicalSelection.selected;
            excludedEntries = practicalSelection.excluded;
        }
        var includeSingleWielding = !typeCombination[0] || !typeCombination[1];
        var includeDualWielding = typeCombination[0] && typeCombination[1] && weaponList.includes(typeCombination[0]) && weaponList.includes(typeCombination[1]);
        var skillsIds = getSkillIds(this._unitBuild.formula) || [];
        var itemPool = new ItemPool(numberNeeded, this._unitBuild.involvedStats, this.enemyStats, this.desirableElements, this.desirableItemIds, skillsIds, includeSingleWielding, includeDualWielding, this.forceDoublehand, this._unitBuild.formula);
        for (var i = tempResult.length; i--;) {
            var entry = tempResult[i];
            if (weaponList.includes(type) && (typeCombination[1] || this._unitBuild.fixedItems[0] || this._unitBuild.fixedItems[1]) && isTwoHanded(entry.item) ) {
                continue; // ignore 2 handed weapon if we are in a DW build, or a weapon was already fixed
            }
            let available = entry.available;
            if (forcedItemCounts[entry.item.id]) {
                available -= forcedItemCounts[entry.item.id];
                if (available <= 0) {
                    continue;
                }
            }
            itemPool.addItem(entry, available);
        }
        
        itemPool.prepare();
        itemPool.excludedEntries = excludedEntries;
        /*var resultTree =  ItemTreeComparator.sort(tempResult, numberNeeded, this._unitBuild, this.enemyStats, this.desirableElements, this.desirableItemIds, typeCombination, includeSingleWielding, includeDualWielding);
        return resultTree;*/
        return itemPool;
    }

    selectPracticalEntries(entries, type, numberNeeded, typeCombination, fixedItems) {
        const objectiveCount = 8 + numberNeeded * 4;
        const specialistCount = 4 + numberNeeded * 2;
        const coverageCount = 8 + numberNeeded * 4;
        const representativeSlot = typeCombination.findIndex(
            (slotType, slotIndex) => slotType === type && !fixedItems[slotIndex]
        );
        const baseBuild = Array(12).fill(null);
        for (let slotIndex = 0; slotIndex < 12; slotIndex++) {
            if (fixedItems[slotIndex]) {
                baseBuild[slotIndex] = fixedItems[slotIndex];
            }
        }
        const baseScoringBuild = this.addUnitSkillsForPracticalScoring(baseBuild);
        const baseRequirementValues = this.feasibilityRequirements.map(requirement =>
            this.getPracticalRequirementValue(baseScoringBuild, requirement.name)
        );
        const practicalStats = this._unitBuild.involvedStats.filter(
            stat => stat !== "weaponElement"
        );
        const baseStatValues = practicalStats.map(stat =>
            this.getPracticalStatValue(baseScoringBuild, stat)
        );
        const scoredEntries = entries.map(entry => {
            const equipment = baseBuild.slice();
            equipment[representativeSlot] = entry.item;
            const build = this.addUnitSkillsForPracticalScoring(equipment);
            const objectiveValue = calculateBuildValueWithFormula(
                build,
                this._unitBuild,
                this.enemyStats,
                this._unitBuild.formula,
                this.goalVariation,
                true,
                true
            );
            const objective = objectiveValue !== -1
                    && objectiveValue
                    && Number.isFinite(objectiveValue[this.goalVariation])
                ? objectiveValue[this.goalVariation]
                : Number.NEGATIVE_INFINITY;
            const requirementScores = this.feasibilityRequirements.map(
                (requirement, requirementIndex) => {
                    const deficit = Math.max(
                        0,
                        requirement.minimum - baseRequirementValues[requirementIndex]
                    );
                    if (!deficit) {
                        return 0;
                    }
                    const itemValue = this.getPracticalRequirementValue(
                        build,
                        requirement.name
                    );
                    const contribution = Math.max(
                        0,
                        itemValue - baseRequirementValues[requirementIndex]
                    );
                    return Math.min(1, contribution / deficit);
                }
            );
            const statScores = practicalStats.map((stat, statIndex) =>
                Math.max(
                    0,
                    this.getPracticalStatValue(build, stat)
                        - baseStatValues[statIndex]
                )
            );
            return {
                entry,
                objective,
                requirementScores,
                statScores,
                coverage: requirementScores.reduce((sum, score) => sum + score, 0),
                signature: this.getPracticalItemSignature(entry.item)
            };
        });

        this.practicalItemsConsidered += scoredEntries.length;
        const selected = new Set();
        const addTop = (values, count, scoreFunction, positiveOnly = false) => {
            values
                .slice()
                .filter(value => !positiveOnly || scoreFunction(value) > 0)
                .sort((left, right) => scoreFunction(right) - scoreFunction(left))
                .slice(0, count)
                .forEach(value => selected.add(value.entry));
        };

        addTop(scoredEntries, objectiveCount, value => value.objective);
        addTop(scoredEntries, coverageCount, value => value.coverage, true);
        for (let requirementIndex = 0;
            requirementIndex < this.feasibilityRequirements.length;
            requirementIndex++) {
            addTop(
                scoredEntries,
                specialistCount,
                value => value.requirementScores[requirementIndex],
                true
            );
        }
        for (let statIndex = 0; statIndex < practicalStats.length; statIndex++) {
            addTop(
                scoredEntries,
                specialistCount,
                value => value.statScores[statIndex],
                true
            );
        }

        const finiteObjectives = scoredEntries
            .map(value => value.objective)
            .filter(Number.isFinite);
        const minimumObjective = finiteObjectives.length
            ? Math.min(...finiteObjectives)
            : 0;
        const maximumObjective = finiteObjectives.length
            ? Math.max(...finiteObjectives)
            : 0;
        const objectiveRange = Math.max(1, maximumObjective - minimumObjective);
        const normalizedObjective = value => Number.isFinite(value.objective)
            ? (value.objective - minimumObjective) / objectiveRange
            : 0;
        [0.25, 0.5, 0.75].forEach(objectiveWeight => {
            addTop(
                scoredEntries,
                specialistCount,
                value => objectiveWeight * normalizedObjective(value)
                    + (1 - objectiveWeight)
                    * value.coverage
                    / Math.max(1, this.feasibilityRequirements.length)
            );
        });

        const entriesBySignature = {};
        scoredEntries.forEach(value => {
            if (value.signature) {
                if (!entriesBySignature[value.signature]) {
                    entriesBySignature[value.signature] = [];
                }
                entriesBySignature[value.signature].push(value);
            }
            if (this.desirableItemIds.includes(value.entry.item.id)) {
                selected.add(value.entry);
            }
        });
        Object.keys(entriesBySignature).forEach(signature => {
            addTop(
                entriesBySignature[signature],
                Math.max(1, numberNeeded),
                value => normalizedObjective(value) + value.coverage
            );
        });

        const selectedEntries = entries.filter(entry => selected.has(entry));
        const excludedEntries = entries.filter(entry => !selected.has(entry));
        this.practicalItemsRetained += selectedEntries.length;
        return {
            selected: selectedEntries,
            excluded: excludedEntries
        };
    }

    addUnitSkillsForPracticalScoring(equipment) {
        const build = equipment.slice(0, 12);
        for (let skillIndex = this._unitBuild.unit.skills.length; skillIndex--;) {
            const skill = this._unitBuild.unit.skills[skillIndex];
            if (areConditionOK(
                skill,
                build,
                this._unitBuild.level,
                this._unitBuild._exAwakeningLevel
            )) {
                build.push(skill);
            }
        }
        return build;
    }

    getPracticalRequirementValue(build, name) {
        if (name === "physicalKiller" || name === "magicalKiller") {
            return calculateKillerValue(
                build,
                name === "physicalKiller" ? "physical" : "magical",
                this.enemyStats.races || []
            );
        }
        return calculateStatValue(build, name, this._unitBuild).total;
    }

    getPracticalStatValue(build, name) {
        if (name === "physicalKiller" || name === "magicalKiller") {
            return this.getPracticalRequirementValue(build, name);
        }
        if (name === "meanDamageVariance") {
            const weapon = build[0] || build[1];
            return weapon && weapon.damageVariance
                ? weapon.damageVariance.avg
                : 0;
        }
        return calculateStatValue(build, name, this._unitBuild).total;
    }

    getPracticalItemSignature(item) {
        const signatureParts = [];
        if (item.element && item.element.length) {
            signatureParts.push("element:" + item.element.slice().sort().join(","));
        }
        if (item.special && item.special.length) {
            const relevantSpecials = item.special.filter(value =>
                value === "dualWield"
                || value === "twoHanded"
                || value === "notStackable"
            );
            if (relevantSpecials.length) {
                signatureParts.push("special:" + relevantSpecials.sort().join(","));
            }
        }
        if (item.partialDualWield) {
            signatureParts.push("partialDualWield:" + item.partialDualWield.slice().sort().join(","));
        }
        if (item.allowUseOf) {
            signatureParts.push("allowUseOf:" + JSON.stringify(item.allowUseOf));
        }
        if (item.equipedConditions) {
            signatureParts.push(
                "conditions:" + JSON.stringify(item.equipedConditions)
            );
        }
        if (item.skillEnhancement) {
            const relevantSkillIds = getSkillIds(this._unitBuild.formula) || [];
            const relevantEnhancements = Object.keys(item.skillEnhancement)
                .filter(skillId =>
                    relevantSkillIds.includes(skillId)
                    || skillId === "jumpDamage"
                    || skillId === "allPhysicalAttacks"
                    || skillId === "allMagicalAttacks"
                )
                .sort();
            if (relevantEnhancements.length) {
                signatureParts.push(
                    "skillEnhancement:" + relevantEnhancements.join(",")
                );
            }
        }
        return signatureParts.join("|");
    }

    getAggregateQueryAdapter() {
        if (this.aggregateQueryAdapter !== null) {
            return this.aggregateQueryAdapter || null;
        }
        if (typeof FfbeOptimizerItemAdapter === "undefined") {
            this.aggregateQueryAdapter = false;
            return null;
        }
        const adapter = FfbeOptimizerItemAdapter.compile({
            involvedStats: this._unitBuild.involvedStats || [],
            requirements: this.feasibilityRequirements || [],
            enemyRaces: this.enemyStats.races || [],
            desirableItemIds: this.desirableItemIds || [],
            desirableElements: this.desirableElements || [],
            skillIds: getSkillIds(this._unitBuild.formula) || [],
            formula: this._unitBuild.formula
        });
        this.aggregateQueryAdapter = adapter && adapter.supported
            ? adapter
            : false;
        return this.aggregateQueryAdapter || null;
    }

    canUseAggregateCompletion(typeCombination, fixedItems) {
        return !!(
            this.getAggregateQueryAdapter()
            && !fixedItems.slice(4, 11).some(Boolean)
            && typeCombination[4] === "accessory"
            && typeCombination[5] === "accessory"
            && typeCombination.slice(6, 10).every(
                type => type === "materia"
            )
        );
    }

    collectAggregatePrefix(
        build,
        typeCombination,
        itemPools,
        fixedItems,
        elementBasedSkills,
        itemBasedSkills
    ) {
        const tailPools = {};
        for (let slotIndex = 4; slotIndex <= 10; slotIndex++) {
            const type = typeCombination[slotIndex];
            if (type && itemPools[type]) {
                tailPools[type] = itemPools[type];
            }
        }
        const prefixBuild = build.slice();
        const actualBuild =
            this.addUnitSkillsForPracticalScoring(prefixBuild);
        const actualValue = calculateBuildValueWithFormula(
            actualBuild,
            this._unitBuild,
            this.enemyStats,
            this._unitBuild.formula,
            this.goalVariation,
            true,
            true
        );
        const actualObjective = actualValue !== -1
                && actualValue
                && Number.isFinite(actualValue[this.goalVariation])
            ? actualValue[this.goalVariation]
            : Number.NEGATIVE_INFINITY;

        let upperBound = Number.POSITIVE_INFINITY;
        if (this.useUpperBounds) {
            const upperBoundBuild =
                OptimizerUpperBound.createUpperBoundBuild(
                    prefixBuild,
                    4,
                    typeCombination,
                    tailPools,
                    fixedItems,
                    itemBasedSkills,
                    this.selectedEspers
                );
            const upperBoundValue = calculateBuildValueWithFormula(
                upperBoundBuild,
                this._unitBuild,
                this.enemyStats,
                this._unitBuild.formula,
                this.goalVariation
            );
            if (upperBoundValue === -1
                    && this.useFeasibilityUpperBounds) {
                this.aggregatePrefixesUpperBoundSkipped++;
                return;
            }
            if (this.useScoreUpperBounds
                    && upperBoundValue !== -1
                    && upperBoundValue
                    && Number.isFinite(
                        upperBoundValue[this.goalVariation]
                    )) {
                upperBound = upperBoundValue[this.goalVariation];
            }
        }
        this.aggregatePrefixCandidates.push({
            build: prefixBuild,
            typeCombination,
            itemPools: tailPools,
            fixedItems,
            elementBasedSkills,
            itemBasedSkills,
            upperBound,
            progress:
                this.getWarmStartConstraintProgress(actualBuild),
            actualObjective,
            order: this.aggregatePrefixesCollected++
        });
    }

    processAggregatePrefixes(
        typeCombinationEntry,
        elementBasedSkills,
        itemBasedSkills
    ) {
        const candidates = this.aggregatePrefixCandidates
            .slice()
            .sort((left, right) => {
                if (left.upperBound !== right.upperBound) {
                    return right.upperBound - left.upperBound;
                }
                if (left.progress !== right.progress) {
                    return right.progress - left.progress;
                }
                if (left.actualObjective !== right.actualObjective) {
                    return right.actualObjective
                        - left.actualObjective;
                }
                return left.order - right.order;
            });
        const prefixLimit = Math.max(
            1,
            this.aggregatePrefixLimit || 16
        );
        const feasibilityPrefixLimit = Math.max(
            prefixLimit,
            this.aggregateFeasibilityPrefixLimit || 64
        );
        const repairLimit = Math.max(
            0,
            this.aggregateFeasibilityRepairLimit === undefined
                ? 2
                : this.aggregateFeasibilityRepairLimit
        );
        let repairs = 0;
        let solved = 0;
        for (let index = 0;
            index < candidates.length
                && solved < feasibilityPrefixLimit
                && this.warmStartNodesRemaining > 0;
            index++
        ) {
            const incumbentValue = this._unitBuild.buildValue
                && this._unitBuild.buildValue[this.goalVariation];
            if (solved >= prefixLimit
                    && Number.isFinite(incumbentValue)
                    && incumbentValue >= 0) {
                break;
            }
            const candidate = candidates[index];
            const bestKnown = this._unitBuild.buildValue
                && this._unitBuild.buildValue[this.goalVariation];
            if (this.useScoreUpperBounds
                    && Number.isFinite(candidate.upperBound)
                    && Number.isFinite(bestKnown)
                    && candidate.upperBound < bestKnown) {
                this.aggregatePrefixesUpperBoundSkipped +=
                    candidates.length - index;
                break;
            }
            solved++;
            this.aggregatePrefixesSolved++;
            const found = this.tryAggregateCompletion(
                candidate.build,
                candidate.typeCombination,
                candidate.itemPools,
                candidate.fixedItems,
                candidate.elementBasedSkills || elementBasedSkills,
                candidate.itemBasedSkills || itemBasedSkills
            );
            if (!found
                    && repairs < repairLimit
                    && this.warmStartNodesRemaining > 0) {
                repairs++;
                const savedAggregateMode =
                    this.useAggregateOptimizer;
                this.useAggregateOptimizer = false;
                this.findBestBuildForCombination(
                    4,
                    candidate.build.slice(),
                    candidate.typeCombination,
                    candidate.itemPools,
                    candidate.fixedItems,
                    candidate.elementBasedSkills
                        || elementBasedSkills,
                    candidate.itemBasedSkills
                        || itemBasedSkills
                );
                this.useAggregateOptimizer =
                    savedAggregateMode;
            }
        }
        this.aggregatePrefixCandidates = [];
    }

    getAggregatePrefixVector(build, fixedItems, adapter) {
        const equipment = build.slice(0, 12);
        if (fixedItems && fixedItems[11]) {
            equipment[11] = fixedItems[11];
        }
        const prefixBuild =
            this.addUnitSkillsForPracticalScoring(equipment);
        const requirements = adapter.requirementNames.map(name => {
            const value = this.getPracticalRequirementValue(
                prefixBuild,
                name
            );
            return Number.isFinite(value) ? value : 0;
        });
        const objectives =
            Array(adapter.objectiveCaps.length).fill(0);
        const vectors = adapter.vectorize(
            prefixBuild.filter(Boolean)
        );
        vectors.forEach(vector => {
            for (let index = 0;
                index < objectives.length;
                index++
            ) {
                objectives[index] += vector.objectives[index];
            }
        });
        return {
            requirements,
            objectives
        };
    }

    tryAggregateCompletion(build, typeCombination, itemPools, fixedItems,
            elementBasedSkills, itemBasedSkills) {
        const adapter = this.getAggregateQueryAdapter();
        if (!adapter
                || !this.canUseAggregateCompletion(
                    typeCombination,
                    fixedItems
                )) {
            return false;
        }
        const prefix = this.getAggregatePrefixVector(
            build,
            fixedItems,
            adapter
        );

        const accessoryPackages = this.getAggregateFamilyPackages(
            "accessory",
            2,
            itemPools.accessory,
            adapter,
            prefix
        );
        const materiaPackages = this.getAggregateFamilyPackages(
            "materia",
            4,
            itemPools.materia,
            adapter,
            prefix
        );
        const visionCardPackages = typeCombination[10]
            ? this.getAggregateFamilyPackages(
                typeCombination[10],
                1,
                itemPools[typeCombination[10]],
                adapter,
                prefix
            )
            : this.getEmptyAggregateFamily("visionCard", 1, adapter);

        if (!accessoryPackages
                || !materiaPackages
                || !visionCardPackages) {
            return false;
        }

        const joined = this.joinAggregateFamilies(
            [accessoryPackages, materiaPackages, visionCardPackages],
            adapter,
            prefix
        );
        if (!joined || !joined.completions.length) {
            return false;
        }

        const limit = Math.max(
            1,
            this.aggregateCompletionLimit || 128
        );
        const completions = this.rankAggregateCompletions(
            joined.completions,
            adapter,
            limit,
            build,
            fixedItems
        );
        this.aggregateCompletionFoundFeasible = false;
        this.evaluatingAggregateCompletion = true;
        for (let completionIndex = 0;
            completionIndex < completions.length;
            completionIndex++) {
            if (this.warmStartNodesRemaining-- <= 0) {
                break;
            }
            this.warmStartVisitedCount++;
            const completion = completions[completionIndex];
            this.fillAggregateSlots(
                build,
                [4, 5],
                completion.accessory.items
            );
            this.fillAggregateSlots(
                build,
                [6, 7, 8, 9],
                completion.materia.items
            );
            const visionCard = completion.visionCard.items[0] || null;
            this.aggregateCompletionsEvaluated++;
            this.tryItem(
                10,
                build,
                typeCombination,
                itemPools,
                visionCard,
                fixedItems,
                elementBasedSkills,
                itemBasedSkills,
                []
            );
        }
        this.evaluatingAggregateCompletion = false;
        for (let slotIndex = 4; slotIndex <= 10; slotIndex++) {
            build[slotIndex] = null;
        }
        return this.aggregateCompletionFoundFeasible;
    }

    getAggregateFamilyPackages(
        type,
        slots,
        itemPool,
        adapter,
        prefix
    ) {
        if (!itemPool || typeof itemPool.getEntries !== "function") {
            return null;
        }
        const familyInput = this.getAggregateFamilyInput(
            type,
            slots,
            itemPool,
            adapter
        );
        if (!familyInput) {
            return null;
        }
        const {
            compilation,
            dpItems,
            sourceEntries,
            signature: inputSignature
        } = familyInput;
        const dpPrefix = this.normalizeAggregatePrefix(
            prefix,
            adapter,
            dpItems
        );

        const cacheKey = [
            type,
            slots,
            QueryItemPresolver.stableSignature(dpPrefix),
            inputSignature
        ].join("|");
        if (this.aggregatePackageCache.has(cacheKey)) {
            this.aggregateDpCacheHits++;
            const cached = this.aggregatePackageCache.get(cacheKey);
            this.aggregatePackageCache.delete(cacheKey);
            this.aggregatePackageCache.set(cacheKey, cached);
            return cached;
        }

        const sharedResourceCapacities =
            compilation.sharedResourceCapacities || {};
        const hasSharedResources =
            Object.keys(sharedResourceCapacities).length > 0;
        const priorityStructuralMask = dpItems.reduce(
            (mask, item) => this.desirableItemIds.some(
                id => String(id) === String(item.id)
            )
                ? mask | this.normalizeAggregateMask(
                    item.structuralMask
                )
                : mask,
            0n
        );
        const result = CardinalityLabelDp.solve({
            items: dpItems,
            slots,
            requirementCaps: adapter.requirementCaps,
            objectiveCaps: adapter.objectiveCaps,
            negativeRequirementMode: "uncapped",
            negativeObjectiveMode: "uncapped",
            initialRequirements: dpPrefix.requirements,
            initialObjectives: dpPrefix.objectives,
            initialSignature: hasSharedResources ? {} : undefined,
            signatureTransition: hasSharedResources
                ? (signature, item, count) => {
                    if (!item.sharedResourceKey) {
                        return signature;
                    }
                    const next = Object.assign({}, signature);
                    const used =
                        (next[item.sharedResourceKey] || 0)
                        + count;
                    if (used > sharedResourceCapacities[
                        item.sharedResourceKey
                    ]) {
                        return null;
                    }
                    next[item.sharedResourceKey] = used;
                    return next;
                }
                : undefined,
            signatureKey: hasSharedResources
                ? value =>
                    QueryItemPresolver.stableSignature(value)
                : undefined,
            priorityStructuralMask,
            width: type === "materia"
                ? (this.aggregateMateriaWidth || 512)
                : (this.aggregateAccessoryWidth || 256),
            anchorDepth: 4
        });
        const packages = result.frontier.map((label, packageIndex) => {
            const items = [];
            const requirements =
                Array(adapter.requirementCaps.length).fill(0);
            const objectives =
                Array(adapter.objectiveCaps.length).fill(0);
            label.selection.forEach(selection => {
                const sourceEntry = sourceEntries[selection.sourceIndex];
                const sourceItem = dpItems[selection.sourceIndex];
                for (let copyIndex = 0;
                    copyIndex < selection.count;
                    copyIndex++) {
                    items.push(sourceEntry ? sourceEntry.item : null);
                }
                for (let requirementIndex = 0;
                    requirementIndex < requirements.length;
                    requirementIndex++
                ) {
                    requirements[requirementIndex] +=
                        sourceItem.requirements[requirementIndex]
                        * selection.count;
                }
                for (let objectiveIndex = 0;
                    objectiveIndex < objectives.length;
                    objectiveIndex++
                ) {
                    objectives[objectiveIndex] +=
                        sourceItem.objectives[objectiveIndex]
                        * selection.count;
                }
            });
            while (items.length < slots) {
                items.push(null);
            }
            return {
                key: type + ":package:" + packageIndex,
                id: type + ":package:" + packageIndex,
                requirements,
                objectives,
                structuralMask: this.normalizeAggregateMask(
                    label.structuralMask
                ),
                nonStackMask: 0,
                signature: [],
                priorityAnchor: items.some(item =>
                    item
                    && this.desirableItemIds.some(
                        id => String(id) === String(item.id)
                    )
                ),
                items
            };
        });
        const family = {
            key: cacheKey,
            type,
            slots,
            packages,
            result
        };
        this.aggregateDpRuns++;
        this.aggregateLabelsGenerated += packages.length;
        this.setBoundedAggregateCache(
            this.aggregatePackageCache,
            cacheKey,
            family,
            this.aggregatePackageCacheLimit || 12
        );
        return family;
    }

    getAggregateFamilyInput(type, slots, itemPool, adapter) {
        let inputsByFamily =
            this.aggregateFamilyInputCache.get(itemPool);
        if (!inputsByFamily) {
            inputsByFamily = new Map();
            this.aggregateFamilyInputCache.set(
                itemPool,
                inputsByFamily
            );
        }
        const familyKey = type + "|" + slots;
        if (inputsByFamily.has(familyKey)) {
            this.aggregateDpCacheHits++;
            return inputsByFamily.get(familyKey);
        }
        const entries = itemPool.getEntries().filter(entry =>
            (entry.currentAvailable === undefined
                ? entry.available
                : entry.currentAvailable) > 0
        );
        const compilation = adapter.createDpItems(entries, {
            family: type,
            slots
        });
        if (!compilation
                || compilation.supported === false
                || !Array.isArray(compilation.items)) {
            inputsByFamily.set(familyKey, null);
            return null;
        }
        const sourceEntries = [];
        const dpItems = compilation.items.map((item, index) => {
            const sourceIndex = Number.isInteger(item.sourceIndex)
                ? item.sourceIndex
                : index;
            sourceEntries.push(item.entry || entries[sourceIndex]);
            return Object.assign({}, item, {
                key: type + ":" + index + ":"
                    + String(item.key || item.id || ""),
                available: Math.min(
                    slots,
                    item.available === undefined ? 1 : item.available
                ),
                nonStackMask: 0,
                sourceIndex: index
            });
        });
        dpItems.push({
            key: type + ":empty",
            id: type + ":empty",
            available: slots,
            requirements:
                Array(adapter.requirementCaps.length).fill(0),
            objectives:
                Array(adapter.objectiveCaps.length).fill(0),
            structuralMask: 0,
            nonStackMask: 0,
            signature: [],
            sourceIndex: dpItems.length
        });
        sourceEntries.push(null);
        const input = {
            compilation,
            dpItems,
            sourceEntries,
            signature: QueryItemPresolver.stableSignature(
                dpItems.map(item => ({
                    id: item.id,
                    available: item.available,
                    requirements: item.requirements,
                    objectives: item.objectives,
                    structuralMask: item.structuralMask,
                    signature: item.signature,
                    sharedResourceKey: item.sharedResourceKey
                }))
            )
        };
        inputsByFamily.set(familyKey, input);
        return input;
    }

    setBoundedAggregateCache(cache, key, value, limit) {
        if (cache.has(key)) {
            cache.delete(key);
        }
        cache.set(key, value);
        while (cache.size > limit) {
            cache.delete(cache.keys().next().value);
        }
    }

    normalizeAggregatePrefix(prefix, adapter, choices) {
        const hasNegativeRequirement = adapter.requirementCaps.map(
            (cap, dimension) => choices.some(choice =>
                choice.requirements[dimension] < 0
            )
        );
        const hasNegativeObjective = adapter.objectiveCaps.map(
            (cap, dimension) => choices.some(choice =>
                choice.objectives[dimension] < 0
            )
        );
        return {
            requirements: adapter.requirementCaps.map((cap, dimension) => {
                const value = prefix.requirements[dimension] || 0;
                if (hasNegativeRequirement[dimension]) {
                    return value;
                }
                return Number.isFinite(cap)
                    ? Math.min(value, cap)
                    : 0;
            }),
            objectives: adapter.objectiveCaps.map((cap, dimension) => {
                if (hasNegativeObjective[dimension]) {
                    return 0;
                }
                const value = prefix.objectives[dimension] || 0;
                return Number.isFinite(cap)
                    ? Math.min(value, cap)
                    : 0;
            })
        };
    }

    getEmptyAggregateFamily(type, slots, adapter) {
        return {
            key: type + ":empty-family:" + slots,
            type,
            slots,
            packages: [{
                key: type + ":empty-package",
                id: type + ":empty-package",
                requirements: Array(adapter.requirementCaps.length).fill(0),
                objectives: Array(adapter.objectiveCaps.length).fill(0),
                structuralMask: 0,
                nonStackMask: 0,
                signature: [],
                items: Array(slots).fill(null)
            }]
        };
    }

    joinAggregateFamilies(families, adapter, prefix) {
        const joinPrefix = this.normalizeAggregatePrefix(
            prefix,
            adapter,
            families.reduce(
                (choices, family) =>
                    choices.concat(family.packages),
                []
            )
        );
        const cacheKey = [
            QueryItemPresolver.stableSignature(joinPrefix),
            families.map(family => family.key).join("||")
        ].join("||");
        if (this.aggregateJoinCache.has(cacheKey)) {
            this.aggregateDpCacheHits++;
            const cached = this.aggregateJoinCache.get(cacheKey);
            this.aggregateJoinCache.delete(cacheKey);
            this.aggregateJoinCache.set(cacheKey, cached);
            return cached;
        }
        const layers = families.map(family => ({
            key: family.type,
            choices: family.packages
        }));
        const result = MultiChoiceLabelJoiner.solve({
            layers,
            requirementCaps: adapter.requirementCaps,
            objectiveCaps: adapter.objectiveCaps,
            negativeRequirementMode: "uncapped",
            negativeObjectiveMode: "uncapped",
            initialRequirements: joinPrefix.requirements,
            initialObjectives: joinPrefix.objectives,
            width: this.aggregateJoinWidth || 512,
            widthExpansionFactor: 4
        });
        const completions = result.frontier.map(label => {
            const selected = {};
            label.decisions.forEach(decision => {
                selected[decision.layerKey] =
                    layers[decision.sourceLayerIndex]
                        .choices[decision.sourceChoiceIndex];
            });
            return {
                label,
                accessory: selected.accessory,
                materia: selected.materia,
                visionCard: selected.visionCard
            };
        }).filter(completion =>
            completion.accessory
            && completion.materia
            && completion.visionCard
        );
        const joined = {
            key: cacheKey,
            result,
            completions
        };
        this.aggregateDpRuns++;
        this.aggregateLabelsGenerated += completions.length;
        this.setBoundedAggregateCache(
            this.aggregateJoinCache,
            cacheKey,
            joined,
            this.aggregateJoinCacheLimit || 4
        );
        return joined;
    }

    rankAggregateCompletions(
        completions,
        adapter,
        limit,
        prefixBuild,
        fixedItems
    ) {
        if (completions.length <= limit) {
            return completions;
        }
        const allCandidateEspers = fixedItems && fixedItems[11]
            ? [fixedItems[11]]
            : this.useEspers && this.selectedEspers
                && this.selectedEspers.length
                ? this.selectedEspers
                : [null];
        const rankingEsperLimit = Math.max(
            1,
            this.aggregateRankingEsperLimit || 4
        );
        const candidateEspers = this.hasSpecificEsperStatBonus()
            ? allCandidateEspers
            : allCandidateEspers.slice(0, rankingEsperLimit);
        const scored = completions.map((completion, index) => {
            const equipment = prefixBuild.slice(0, 12);
            this.fillAggregateSlots(
                equipment,
                [4, 5],
                completion.accessory.items
            );
            this.fillAggregateSlots(
                equipment,
                [6, 7, 8, 9],
                completion.materia.items
            );
            equipment[10] =
                completion.visionCard.items[0] || null;
            let feasible = false;
            let requirementProgress = 0;
            let canonicalObjective = Number.NEGATIVE_INFINITY;
            for (let esperIndex = 0;
                esperIndex < candidateEspers.length;
                esperIndex++
            ) {
                equipment[11] = candidateEspers[esperIndex];
                const scoringBuild =
                    this.addUnitSkillsForPracticalScoring(equipment);
                let progress = 0;
                for (let requirementIndex = 0;
                    requirementIndex < this.feasibilityRequirements.length;
                    requirementIndex++
                ) {
                    const requirement =
                        this.feasibilityRequirements[requirementIndex];
                    const value = this.getPracticalRequirementValue(
                        scoringBuild,
                        requirement.name
                    );
                    if (requirement.minimum > 0) {
                        progress += Math.min(
                            1,
                            Math.max(0, value) / requirement.minimum
                        );
                    } else {
                        progress += value >= requirement.minimum ? 1 : 0;
                    }
                }
                progress /= Math.max(
                    1,
                    this.feasibilityRequirements.length
                );
                requirementProgress = Math.max(
                    requirementProgress,
                    progress
                );
                const actualValue = calculateBuildValueWithFormula(
                    scoringBuild,
                    this._unitBuild,
                    this.enemyStats,
                    this._unitBuild.formula,
                    this.goalVariation
                );
                if (actualValue !== -1
                        && actualValue
                        && Number.isFinite(
                            actualValue[this.goalVariation]
                        )) {
                    feasible = true;
                    canonicalObjective = Math.max(
                        canonicalObjective,
                        actualValue[this.goalVariation]
                    );
                    continue;
                }
                const objectiveValue = calculateBuildValueWithFormula(
                    scoringBuild,
                    this._unitBuild,
                    this.enemyStats,
                    this._unitBuild.formula,
                    this.goalVariation,
                    true,
                    true
                );
                if (objectiveValue !== -1
                        && objectiveValue
                        && Number.isFinite(
                            objectiveValue[this.goalVariation]
                        )) {
                    canonicalObjective = Math.max(
                        canonicalObjective,
                        objectiveValue[this.goalVariation]
                    );
                }
            }
            return {
                completion,
                index,
                feasible,
                requirementProgress,
                canonicalObjective,
                signature: String(
                    completion.label.structuralMask || 0
                )
            };
        });
        const compareCanonical = (left, right) => {
            if (left.feasible !== right.feasible) {
                return left.feasible ? -1 : 1;
            }
            if (left.requirementProgress !== right.requirementProgress) {
                return right.requirementProgress
                    - left.requirementProgress;
            }
            if (left.canonicalObjective !== right.canonicalObjective) {
                return right.canonicalObjective
                    - left.canonicalObjective;
            }
            return left.index - right.index;
        };
        scored.sort(compareCanonical);

        const selected = [];
        const selectedIndexes = new Set();
        const signatures = new Set();
        const addScored = value => {
            if (selected.length < limit
                    && !selectedIndexes.has(value.index)) {
                selected.push(value.completion);
                selectedIndexes.add(value.index);
            }
        };

        // The production evaluator supplies the primary ordering. Reserve a
        // small archive for every additive specialist and hard-requirement
        // direction so nonlinear interactions can still be discovered by the
        // final canonical build evaluation.
        const specialistDepth = 2;
        for (let objectiveIndex = 0;
            objectiveIndex < adapter.objectiveCaps.length;
            objectiveIndex++
        ) {
            scored.slice().sort((left, right) =>
                right.completion.label.objectives[objectiveIndex]
                    - left.completion.label.objectives[objectiveIndex]
                || compareCanonical(left, right)
            ).slice(0, specialistDepth).forEach(addScored);
        }
        for (let requirementIndex = 0;
            requirementIndex < adapter.requirementCaps.length;
            requirementIndex++
        ) {
            scored.slice().sort((left, right) =>
                right.completion.label.requirements[requirementIndex]
                    - left.completion.label.requirements[requirementIndex]
                || compareCanonical(left, right)
            ).slice(0, specialistDepth).forEach(addScored);
        }

        const diversityLimit = Math.floor(limit / 4);
        for (let index = 0;
            index < scored.length && selected.length < diversityLimit;
            index++) {
            if (!signatures.has(scored[index].signature)) {
                signatures.add(scored[index].signature);
                addScored(scored[index]);
            }
        }
        for (let index = 0;
            index < scored.length && selected.length < limit;
            index++) {
            addScored(scored[index]);
        }
        return selected;
    }

    fillAggregateSlots(build, slots, items) {
        for (let index = 0; index < slots.length; index++) {
            build[slots[index]] = items[index] || null;
        }
    }

    normalizeAggregateMask(mask) {
        if (typeof mask === "bigint") {
            return mask;
        }
        if (typeof mask === "string") {
            return BigInt(mask);
        }
        return BigInt(mask || 0);
    }
    
    getElementBasedSkills() {
        var elementBasedSkills = [];
        for (var skillIndex = this._unitBuild.unit.skills.length; skillIndex--;) {
            var skill = this._unitBuild.unit.skills[skillIndex];
            if (skill.equipedConditions) {
                for (var conditionIndex in skill.equipedConditions) {
                    if (elementList.includes(skill.equipedConditions[conditionIndex])) {
                        elementBasedSkills.push(skill);
                        break;
                    }
                }
            }
        }
        return elementBasedSkills;
    }
    
    getItemBasedSkills() {
        var itemBasedSkills = [];
        for (var skillIndex = this._unitBuild.unit.skills.length; skillIndex--;) {
            var skill = this._unitBuild.unit.skills[skillIndex];
            if (skill.equipedConditions) {
                for (var conditionIndex in skill.equipedConditions) {
                    if (!elementList.includes(skill.equipedConditions[conditionIndex]) && !typeList.includes(skill.equipedConditions[conditionIndex])) {
                        itemBasedSkills.push(skill);
                        break;
                    }
                }
            }
        }
        return itemBasedSkills;
    }
    
    areConditionOKBasedOnTypeCombination(item, typeCombination, level, exLevel) {
        if (level && item.levelCondition && item.levelCondition > level) {
            return false;
        }
        if (exLevel && item.exLevelCondition && item.exLevelCondition > exLevel) {
            return false;
        }
        if (item.equipedConditions) {
            for (var conditionIndex = item.equipedConditions.length; conditionIndex--;) {
                if (elementList.includes(item.equipedConditions[conditionIndex])) {
                    return false;
                } else {
                    if (!typeCombination.includes(item.equipedConditions[conditionIndex])) {
                        return false;
                    }
                }
            }
        }
        return true;
    }
      
    findBestBuildForCombination(index, build, typeCombination, dataWithConditionItems, fixedItems, elementBasedSkills, itemBasedSkills, alreadyTriedGroupIds = []) {
        if (this.searchMode === "warmStart") {
            if (this.warmStartNodesRemaining-- <= 0) {
                return;
            }
            this.warmStartVisitedCount++;
        } else {
            this.exactVisitedCount++;
        }
        let restorePool;
        let savedItemPools;
        if (index == 2) {
            savedItemPools = [];
            savedItemPools.push(dataWithConditionItems[typeCombination[2]]);
            savedItemPools.push(dataWithConditionItems[typeCombination[3]]);
            savedItemPools.push(dataWithConditionItems[typeCombination[4]]);
            savedItemPools.push(dataWithConditionItems[typeCombination[6]]);
            // weapon set, try elemental based skills
            for (var skillIndex = elementBasedSkills.length; skillIndex--;) {
                if (build.includes(elementBasedSkills[skillIndex])) {
                    if (!areConditionOK(elementBasedSkills[skillIndex], build)) {
                        build.splice(build.indexOf(elementBasedSkills[skillIndex]),1);
                    }
                } else {
                    if (areConditionOK(elementBasedSkills[skillIndex], build)) {
                        build.push(elementBasedSkills[skillIndex]);
                    }
                }
            }
            // Try to see if elemental items are activated
            let activatedItemsByType = {};
            let activatedItemIds = [];
            if (build[0] && build[0].element) {
                build[0].element.forEach(element => {
                   if (this.itemConditionalElements[element]) {
                       this.itemConditionalElements[element].forEach(entry => {
                           if (!activatedItemIds.includes(entry.item.id)) {
                               if (!activatedItemsByType[entry.item.type]) {
                                   activatedItemsByType[entry.item.type] = [];
                               }
                               activatedItemsByType[entry.item.type].push(entry);
                               activatedItemIds.push(entry.item.id);
                           }
                       })
                   }
                });
            }
            if (build[1] && build[1].element) {
                build[1].element.forEach(element => {
                    if (this.itemConditionalElements[element]) {
                        this.itemConditionalElements[element].forEach(entry => {
                            if (!activatedItemIds.includes(entry.item.id)) {
                                if (!activatedItemsByType[entry.item.type]) {
                                    activatedItemsByType[entry.item.type] = [];
                                }
                                activatedItemsByType[entry.item.type].push(entry);
                                activatedItemIds.push(entry.item.id);
                            }
                        })
                    }
                });
            }
            if (Object.keys(activatedItemsByType).length > 0) {
                Object.keys(activatedItemsByType).forEach(type => {
                    restorePool = true;
                    if (dataWithConditionItems[type]) {
                        dataWithConditionItems[type] = dataWithConditionItems[type].clone();
                        dataWithConditionItems[type].addItems(activatedItemsByType[type]);
                        dataWithConditionItems[type].prepare();
                    }
                });
            }
        }
        if (index >= 2 && this.shouldPruneByUpperBound(index, build, typeCombination, dataWithConditionItems, fixedItems, itemBasedSkills)) {
            this.upperBoundPrunedCount++;
            if (restorePool) {
                dataWithConditionItems[typeCombination[2]] = savedItemPools[0];
                dataWithConditionItems[typeCombination[3]] = savedItemPools[1];
                dataWithConditionItems[typeCombination[4]] = savedItemPools[2];
                dataWithConditionItems[typeCombination[6]] = savedItemPools[3];
            }
            return;
        }
        if (index == 0 || (index == 1 && typeCombination[0] !== typeCombination[1]) || index == 2 || index == 3 || index == 4 || index == 6) {
            alreadyTriedGroupIds = [];
        }

        if (index === 4
                && this.searchMode === "warmStart"
                && this.collectAggregatePrefixes
                && this.canUseAggregateCompletion(
                    typeCombination,
                    fixedItems
                )) {
            this.collectAggregatePrefix(
                build,
                typeCombination,
                dataWithConditionItems,
                fixedItems,
                elementBasedSkills,
                itemBasedSkills
            );
            return;
        }

        if (index === 4
                && this.searchMode === "warmStart"
                && this.useAggregateOptimizer
                && this.tryAggregateCompletion(
                    build,
                    typeCombination,
                    dataWithConditionItems,
                    fixedItems,
                    elementBasedSkills,
                    itemBasedSkills
                )) {
            return;
        }

        if (fixedItems[index]) {
            this.tryItem(index, build, typeCombination, dataWithConditionItems, fixedItems[index], fixedItems,elementBasedSkills, itemBasedSkills, alreadyTriedGroupIds);
        } else {
            if (typeCombination[index]) {
                let itemPool = dataWithConditionItems[typeCombination[index]];
                var foundAnItem = false;
                var candidateIndexes;
                if (this.searchMode === "warmStart") {
                    candidateIndexes = this.getWarmStartCandidateIndexes(
                        index,
                        build,
                        typeCombination,
                        dataWithConditionItems,
                        fixedItems,
                        itemBasedSkills,
                        alreadyTriedGroupIds
                    );
                } else {
                    candidateIndexes = [];
                    for (var candidateIndex = itemPool.keptItems.length; candidateIndex--;) {
                        candidateIndexes.push(candidateIndex);
                    }
                }
                for (var candidateOrder = 0; candidateOrder < candidateIndexes.length; candidateOrder++) {
                    var i = candidateIndexes[candidateOrder];
                    if (itemPool.keptItems[i].active && !alreadyTriedGroupIds.includes(itemPool.keptItems[i].id)) {
                        var item = itemPool.take(i);
                        this.tryItem(index, build, typeCombination, dataWithConditionItems, item, fixedItems, elementBasedSkills, itemBasedSkills, alreadyTriedGroupIds.slice());
                        itemPool.putBack(i);
                        foundAnItem = true;
                        alreadyTriedGroupIds.push(itemPool.keptItems[i].id);
                    }
                }
            
                if (!foundAnItem) {
                    this.tryItem(index, build, typeCombination, dataWithConditionItems, {"name":"Any " + typeCombination[index],"type":typeCombination[index], "placeHolder":true}, fixedItems, elementBasedSkills, itemBasedSkills, alreadyTriedGroupIds);
                }
                build[index] = null;
            } else {
                this.tryItem(index, build, typeCombination, dataWithConditionItems, null, fixedItems, elementBasedSkills, itemBasedSkills, alreadyTriedGroupIds);
            }
        }
        if (restorePool) {
            build[index] = null;
            dataWithConditionItems[typeCombination[2]] = savedItemPools[0];
            dataWithConditionItems[typeCombination[3]] = savedItemPools[1];
            dataWithConditionItems[typeCombination[4]] = savedItemPools[2];
            dataWithConditionItems[typeCombination[6]] = savedItemPools[3];
        }
    }

    getWarmStartCandidateIndexes(index, build, typeCombination, dataWithConditionItems, fixedItems, itemBasedSkills, alreadyTriedGroupIds) {
        const itemPool = dataWithConditionItems[typeCombination[index]];
        const candidates = [];
        const previousItem = build[index];
        for (let candidateIndex = itemPool.keptItems.length; candidateIndex--;) {
            const group = itemPool.keptItems[candidateIndex];
            if (!group.active || alreadyTriedGroupIds.includes(group.id)) {
                continue;
            }
            const equivalentIndex = Number.isInteger(group.currentEquivalent)
                ? group.currentEquivalent
                : 0;
            const equivalent = group.equivalents[equivalentIndex];
            if (!equivalent) {
                continue;
            }
            build[index] = equivalent.item;
            const actualCandidateBuild = this.addUnitSkillsForPracticalScoring(build);
            const upperBoundBuild = OptimizerUpperBound.createUpperBoundBuild(
                build,
                index + 1,
                typeCombination,
                dataWithConditionItems,
                fixedItems,
                itemBasedSkills,
                this.selectedEspers
            );
            const feasibilityValue = this.useFeasibilityUpperBounds
                ? calculateBuildValueWithFormula(
                    upperBoundBuild,
                    this._unitBuild,
                    this.enemyStats,
                    this._unitBuild.formula,
                    this.goalVariation
                )
                : null;
            const objectiveValue = calculateBuildValueWithFormula(
                upperBoundBuild,
                this._unitBuild,
                this.enemyStats,
                this._unitBuild.formula,
                this.goalVariation,
                true,
                true
            );
            const objective = objectiveValue !== -1
                && objectiveValue
                && Number.isFinite(objectiveValue[this.goalVariation])
                ? objectiveValue[this.goalVariation]
                : Number.NEGATIVE_INFINITY;
            const actualObjectiveValue = calculateBuildValueWithFormula(
                actualCandidateBuild,
                this._unitBuild,
                this.enemyStats,
                this._unitBuild.formula,
                this.goalVariation,
                true,
                true
            );
            const actualObjective = actualObjectiveValue !== -1
                    && actualObjectiveValue
                    && Number.isFinite(actualObjectiveValue[this.goalVariation])
                ? actualObjectiveValue[this.goalVariation]
                : Number.NEGATIVE_INFINITY;
            candidates.push({
                index: candidateIndex,
                feasible: feasibilityValue !== -1,
                progress: this.getWarmStartConstraintProgress(actualCandidateBuild),
                actualObjective,
                objective
            });
        }
        build[index] = previousItem;
        candidates.sort((left, right) => {
            if (left.feasible !== right.feasible) {
                return left.feasible ? -1 : 1;
            }
            if (left.progress !== right.progress) {
                return right.progress - left.progress;
            }
            if (left.actualObjective !== right.actualObjective) {
                return right.actualObjective - left.actualObjective;
            }
            return right.objective - left.objective;
        });
        return candidates
            .slice(0, this.warmStartCandidateLimit)
            .map(candidate => candidate.index);
    }

    getWarmStartConstraintProgress(build) {
        if (!this.feasibilityRequirements.length) {
            return 0;
        }
        let progress = 0;
        for (let requirementIndex = this.feasibilityRequirements.length; requirementIndex--;) {
            const requirement = this.feasibilityRequirements[requirementIndex];
            const value = requirement.name === "physicalKiller"
                    || requirement.name === "magicalKiller"
                ? calculateKillerValue(
                    build,
                    requirement.name === "physicalKiller" ? "physical" : "magical",
                    this.enemyStats.races || []
                )
                : calculateStatValue(
                    build,
                    requirement.name,
                    this._unitBuild
                ).total;
            if (requirement.minimum > 0) {
                progress += Math.min(1, Math.max(0, value) / requirement.minimum);
            } else if (value >= requirement.minimum) {
                progress++;
            }
        }
        return progress;
    }

    shouldPruneByUpperBound(index, build, typeCombination, dataWithConditionItems, fixedItems, itemBasedSkills) {
        if (!this.useUpperBounds) {
            return false;
        }
        const upperBoundBuild = OptimizerUpperBound.createUpperBoundBuild(
            build,
            index,
            typeCombination,
            dataWithConditionItems,
            fixedItems,
            itemBasedSkills,
            this.selectedEspers
        );
        const upperBoundValue = calculateBuildValueWithFormula(
            upperBoundBuild,
            this._unitBuild,
            this.enemyStats,
            this._unitBuild.formula,
            this.goalVariation
        );

        if (upperBoundValue === -1) {
            return this.useFeasibilityUpperBounds;
        }
        if (!this.useScoreUpperBounds
                || !Number.isFinite(upperBoundValue[this.goalVariation])) {
            return false;
        }

        let bestKnownValue = this._unitBuild.buildValue
            && this._unitBuild.buildValue[this.goalVariation];
        if (this.externalBestValue
                && Number.isFinite(this.externalBestValue[this.goalVariation])
                && (!Number.isFinite(bestKnownValue)
                    || this.externalBestValue[this.goalVariation] > bestKnownValue)) {
            bestKnownValue = this.externalBestValue[this.goalVariation];
        }
        if (!Number.isFinite(bestKnownValue) || bestKnownValue < 0) {
            return false;
        }

        let pruningThreshold = bestKnownValue;
        if (this.maxRelativeGap > 0 && this.maxRelativeGap < 1 && bestKnownValue > 0) {
            // If every discarded branch is below this threshold, the returned
            // build is guaranteed to be within maxRelativeGap of the optimum.
            pruningThreshold = bestKnownValue / (1 - this.maxRelativeGap);
        }
        return upperBoundValue[this.goalVariation] < pruningThreshold;
    }

    hasUnresolvedFixedItems() {
        for (let index = 0; index < 11; index++) {
            const fixedItem = this._unitBuild.fixedItems[index];
            if (fixedItem
                    && fixedItem.type !== "unavailable"
                    && (!this.allItemVersions[fixedItem.id]
                        || this.allItemVersions[fixedItem.id].length > 1
                        || (fixedItem.access || []).includes("Conditions not met"))) {
                return true;
            }
        }
        return false;
    }

    hasSpecificEsperStatBonus() {
        const skills = this._unitBuild
            && this._unitBuild.unit
            && this._unitBuild.unit.skills || [];
        return skills.some(skill => skill
            && skill.esperStatsBonus
            && Object.keys(skill.esperStatsBonus).some(esperId =>
                esperId !== "all"
            )
        );
    }

    tryItem(index, build, typeCombination, dataWithConditionItems, item, fixedItems, elementBasedSkills, itemBasedSkills, alreadyTriedGroupIds) {
        if (index == 0 && item && isTwoHanded(item) && typeCombination[1]) {
            return; // Two handed weapon only accepted on DH builds
        }
        if (index == 1 && !item && typeCombination[1]) {
            return; // don't accept null second hand in DW builds
        }
        build[index] = item;
        if (index == 10) {
            for (var fixedItemIndex = 0; fixedItemIndex < 11; fixedItemIndex++) {
                if (fixedItems[fixedItemIndex] && fixedItems[fixedItemIndex].type != "unavailable" && (!this.allItemVersions[fixedItems[fixedItemIndex].id] || this.allItemVersions[fixedItems[fixedItemIndex].id].length > 1 || fixedItems[fixedItemIndex].access.includes("Conditions not met"))) {
                    build[fixedItemIndex] = findBestItemVersion(build, fixedItems[fixedItemIndex], this.allItemVersions, this._unitBuild.unit);
                }
            }
            if (itemBasedSkills.length > 0) {
                // all set, try item based skills
                var equipedItemsIds = [];
                for (var i = 0; i < 9; i++) {
                    if (build[i] && !equipedItemsIds.includes(build[i].id)) {
                        equipedItemsIds.push(build[i].id);
                    }
                }
                for (var skillIndex = itemBasedSkills.length; skillIndex--;) {
                    if (build.includes(itemBasedSkills[skillIndex])) {
                        if (!areConditionOK(itemBasedSkills[skillIndex], build)) {
                            build.splice(build.indexOf(itemBasedSkills[skillIndex]),1);
                        }
                    } else if (areConditionOK(itemBasedSkills[skillIndex], build)){
                        build.push(itemBasedSkills[skillIndex]);
                    }
                }
            }
            if (fixedItems[11]) {
                this.tryEsper(build, fixedItems[11], fixedItems);
            } else {
                if (this.selectedEspers.length > 0) {
                    for (var esperIndex = 0, len = this.selectedEspers.length; esperIndex < len; esperIndex++) {
                        this.tryEsper(build, this.selectedEspers[esperIndex], fixedItems)  
                    }
                } else {
                    this.tryEsper(build, null, fixedItems);
                }
            }
        } else {
            this.findBestBuildForCombination(index + 1, build, typeCombination, dataWithConditionItems, fixedItems, elementBasedSkills, itemBasedSkills, alreadyTriedGroupIds);
        }
    }

    tryEsper(build, esper, fixedItems) {
        build[11] = esper;
        
        var value = calculateBuildValueWithFormula(build, this._unitBuild, this.enemyStats, this._unitBuild.formula, this.goalVariation);
        if (this.evaluatingAggregateCompletion
                && value !== -1
                && value
                && Number.isFinite(value[this.goalVariation])) {
            this.aggregateCompletionFoundFeasible = true;
        }
        if ((value != -1 && this._unitBuild.buildValue[this.goalVariation] == -1) || value[this.goalVariation] > this._unitBuild.buildValue[this.goalVariation]) {
            
            var slotsRemoved = this.tryLessSlots(build, value, this._unitBuild.fixedItems, fixedItems);
            
            this._unitBuild.build = build.slice();
            if (value.switchWeapons) {
                var tmp = this._unitBuild.build[0];
                this._unitBuild.build[0] = this._unitBuild.build[1];
                this._unitBuild.build[1] = tmp;       
            }
            this._unitBuild.buildValue = value;
            this._unitBuild.freeSlots = slotsRemoved;
            this.betterBuildFoundCallback(this._unitBuild.build, this._unitBuild.buildValue, slotsRemoved);
        } else if ((value != -1 && this._unitBuild.buildValue[this.goalVariation] == -1) || value[this.goalVariation] == this._unitBuild.buildValue[this.goalVariation]) {
            var slotsRemoved = this.tryLessSlots(build, value, this._unitBuild.fixedItems, fixedItems);
            
            if (slotsRemoved > this._unitBuild.freeSlots) {
                this._unitBuild.build = build.slice();
                if (value.switchWeapons) {
                    var tmp = this._unitBuild.build[0];
                    this._unitBuild.build[0] = this._unitBuild.build[1];
                    this._unitBuild.build[1] = tmp;       
                }
                this._unitBuild.buildValue = value;
                this.betterBuildFoundCallback(this._unitBuild.build, this._unitBuild.buildValue, slotsRemoved);
            } else {
                var hpOld = calculateStatValue(this._unitBuild.build, "hp", this._unitBuild);
                var hpNew = calculateStatValue(build, "hp", this._unitBuild);
                if (hpNew.total > hpOld.total) {
                    this._unitBuild.build = build.slice();
                    if (value.switchWeapons) {
                        var tmp = this._unitBuild.build[0];
                        this._unitBuild.build[0] = this._unitBuild.build[1];
                        this._unitBuild.build[1] = tmp;       
                    }
                    this._unitBuild.buildValue = value;
                    this.betterBuildFoundCallback(this._unitBuild.build, this._unitBuild.buildValue, slotsRemoved);
                }
            }
        }
        this.buildCounter++;
        if (this.searchMode === "warmStart") {
            this.warmStartBuildCounter++;
        } else {
            this.exactBuildCounter++;
        }
        if (this.buildCounter >= 5000) {
            this.buildCounterUpdateCallback(this.buildCounter);
            this.buildCounter = 0;
        }
    }
    
    tryLessSlots(build, value, alreadyfixedItems, forcedItems) {
        var slotToRemove = 9;
        var slotsRemoved = 0;
        slotToRemoveLoop: while(slotToRemove > 5) {
            if (!build[slotToRemove]) {
                slotToRemove--;
                slotsRemoved++;
                continue;
            }
            if (alreadyfixedItems[slotToRemove] || forcedItems[slotToRemove]) {
                slotToRemove--;
                continue;
            }
            if (this.desirableItemIds.includes(build[slotToRemove].id)) {
                slotToRemove--;
                continue slotToRemoveLoop;
            }
            var removedItem = build[slotToRemove];
            build[slotToRemove] = null;
            
            var testValue = calculateBuildValueWithFormula(build, this._unitBuild, this.enemyStats, this._unitBuild.formula, this.goalVariation);
            if (testValue[this.goalVariation] >= value[this.goalVariation]) {
                slotToRemove--;
                slotsRemoved++;
            } else {
                build[slotToRemove] = removedItem;
                slotToRemove = -1;
            }
        }
        return slotsRemoved;
    }
}

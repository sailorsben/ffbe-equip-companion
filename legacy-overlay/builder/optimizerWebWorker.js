importScripts('../constants.js');
importScripts('../formula.js');
importScripts('common.js');
importScripts('unitShift.js');
importScripts('unitBuild.js');
importScripts('treeComparator.js');
importScripts('esperTreeComparator.js');    
importScripts('itemPool.js');
importScripts('optimizerUpperBound.js');
importScripts('optimizer/queryItemPresolver.js');
importScripts('optimizer/cardinalityLabelDp.js');
importScripts('optimizer/multiChoiceLabelJoiner.js');
importScripts('optimizer/ffbeOptimizerItemAdapter.js');
importScripts('buildOptimizer.js');
importScripts('enemyStats.js');

var optimizer = null;
var number;
var server;

onmessage = function(event) {
    var messageData = JSON.parse(event.data);
    switch(messageData.type) {
        case "init":
            optimizer = new BuildOptimizer(messageData.allItemVersions, function(buildCounter) {
                postMessage(JSON.stringify({"type":"buildCounterUpdate","counter":buildCounter}))
            });
            number = messageData.number;
            break;
        case "setData":
            var unitBuild = new UnitBuild(messageData.unit, messageData.fixedItems, messageData.baseValues);
            server = messageData.server;
            unitBuild.level = messageData.level;
            unitBuild.setExAwakeningLevel(messageData.exAwakeningLevel);
            unitBuild.innateElements = messageData.innateElements;
            unitBuild.monsterAttackFormula = messageData.monsterAttackFormula;
            unitBuild.formula = messageData.formula;
            optimizer.unitBuild = unitBuild;
            optimizer.dataByType = messageData.dataByType;
            optimizer.dataWithCondition = messageData.dataWithCondition;
            optimizer.dualWieldSources = messageData.dualWieldSources;
            optimizer.enemyStats = messageData.enemyStats;
            optimizer.useEspers = messageData.useEspers;
            optimizer.espers = messageData.espers;
            optimizer.alreadyUsedEspers = messageData.alreadyUsedEspers;
            optimizer.goalVariation = messageData.goalVariation;
            optimizer.desirableElements = messageData.desirableElements;
            optimizer.forceDoublehand = messageData.forceDoubleHand;
            optimizer.maxRelativeGap = messageData.optimizerMaxRelativeGap || 0;
            optimizer.runExactSearch = messageData.runExactSearch !== false;
            optimizer.useAggregateOptimizer = messageData.useAggregateOptimizer === true;
            optimizer.warmStartNodeBudget = messageData.warmStartNodeBudget;
            optimizer.practicalTotalNodeBudget = messageData.practicalTotalNodeBudget;
            optimizer.practicalMinimumNodesPerCombination = messageData.practicalMinimumNodesPerCombination;
            optimizer.warmStartCandidateLimit = messageData.warmStartCandidateLimit;
            optimizer.enableNeighborhoodRefinement = messageData.enableNeighborhoodRefinement;
            optimizer.externalBestValue = null;
            break;
        case "optimize":
            optimizer.totalTypeCombinations = messageData.totalTypeCombinations;
            optimizer.optimizeFor(
                messageData.typeCombinations, 
                function(build, value, freeSlots) {
                    postMessage(JSON.stringify({"type":"betterBuildFound","build":build,"value":value, "freeSlots": freeSlots, "number":number}));
                }
            );
            postMessage(JSON.stringify({
                "type":"finished",
                "number":number,
                "upperBoundPrunedCount":optimizer.upperBoundPrunedCount,
                "warmStartVisitedCount":optimizer.warmStartVisitedCount,
                "exactVisitedCount":optimizer.exactVisitedCount,
                "warmStartBuildCounter":optimizer.warmStartBuildCounter,
                "exactBuildCounter":optimizer.exactBuildCounter,
                "warmStartBestValue":optimizer.warmStartBestValue,
                "refinedBestValue":optimizer.refinedBestValue,
                "exactSearchSkipped":optimizer.runExactSearch === false,
                "practicalItemsConsidered":optimizer.practicalItemsConsidered,
                "practicalItemsRetained":optimizer.practicalItemsRetained,
                "excludedImprovementCount":optimizer.excludedImprovementCount
                ,"aggregateDpRuns":optimizer.aggregateDpRuns
                ,"aggregateDpCacheHits":optimizer.aggregateDpCacheHits
                ,"aggregateLabelsGenerated":optimizer.aggregateLabelsGenerated
                ,"aggregateCompletionsEvaluated":optimizer.aggregateCompletionsEvaluated
                ,"aggregatePrefixesCollected":optimizer.aggregatePrefixesCollected
                ,"aggregatePrefixesSolved":optimizer.aggregatePrefixesSolved
                ,"aggregatePrefixesUpperBoundSkipped":optimizer.aggregatePrefixesUpperBoundSkipped
            }));
            break;
        case "setBestValue":
            if (!optimizer.externalBestValue
                    || optimizer.externalBestValue[optimizer.goalVariation] < messageData.value[optimizer.goalVariation]) {
                optimizer.externalBestValue = messageData.value;
            }
            break;
    }
}

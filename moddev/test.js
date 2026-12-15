/**
 * Behavioural tests for Grandpa's Greenhouse, run against the game's real
 * minigameGarden.js through dev/garden.js.
 *
 *   node test.js
 */
'use strict';

var boot = require('./garden.js').boot;

var passed = 0, failed = 0;

function ok(name, cond, detail) {
	if (cond) { passed++; console.log('  ok   ' + name); }
	else { failed++; console.log('  FAIL ' + name + (detail ? '   ' + detail : '')); }
}

function eq(name, got, want) {
	ok(name, got === want, 'got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want));
}

function near(name, got, want, tol) {
	ok(name, Math.abs(got - want) <= tol, 'got ' + got + ', wanted ' + want + ' +-' + tol);
}

function fresh(opts) {
	var sb = boot(opts || {seed: 1, level: 9});
	sb.mod = sb.loadMod();
	return sb;
}

// Enough to sow the queenbeet recipe, with queenbeet itself still missing -
// the assistant only works towards seeds you do not already have.
var QUEENBEET_PARENTS = ['bakerWheat', 'chocoroot', 'bakeberry'];

function allSeeds(sb) {
	var keys = [];
	for (var k in sb.M.plants) keys.push(k);
	return keys;
}

/* ------------------------------------------------------------------ *
 * 1. The recipe table is recovered from the game
 * ------------------------------------------------------------------ */
console.log('\nrecipes derived from M.getMuts');
(function () {
	var sb = fresh();
	sb.unlock(allSeeds(sb));
	sb.step();                                   // gives the mod a chance to probe
	var recipes = sb.mod.getRecipes();
	ok('table was built', !!recipes);

	var n = 0;
	for (var k in recipes) n++;
	ok('every seed has at least one route (' + n + ' of 34)', n >= 30, 'only ' + n);

	// Spot checks straight off the game's own source.
	function chanceOf(target, parents) {
		var list = recipes[target] || [];
		for (var i = 0; i < list.length; i++) {
			var p = list[i].parents, match = p.length === parents.length;
			for (var j = 0; match && j < parents.length; j++) {
				var found = false;
				for (var q = 0; q < p.length; q++) {
					if (p[q].key === parents[j][0] && p[q].n === parents[j][1]) found = true;
				}
				if (!found) match = false;
			}
			if (match) return list[i].chance;
		}
		return null;
	}

	near('thumbcorn from 2x bakerWheat is 5%', chanceOf('thumbcorn', [['bakerWheat', 2]]), 0.05, 1e-9);
	near('bakeberry from 2x bakerWheat is 0.1%', chanceOf('bakeberry', [['bakerWheat', 2]]), 0.001, 1e-9);
	near('cronerice from wheat + thumbcorn is 1%',
		chanceOf('cronerice', [['bakerWheat', 1], ['thumbcorn', 1]]), 0.01, 1e-9);
	near('queenbeet from chocoroot + bakeberry is 1%',
		chanceOf('queenbeet', [['chocoroot', 1], ['bakeberry', 1]]), 0.01, 1e-9);
	near('everdaisy needs 3x tidygrass + 3x elderwort at 0.2%',
		chanceOf('everdaisy', [['tidygrass', 3], ['elderwort', 3]]), 0.002, 1e-9);
	near('queenbeetLump needs 8x queenbeet at 0.1%',
		chanceOf('queenbeetLump', [['queenbeet', 8]]), 0.001, 1e-9);

	// The ceilings are what stop a layout from simply being "as many as fit".
	var clover = (recipes['clover'] || []).filter(function (r) {
		return r.parents.length === 2;
	})[0];
	ok('clover route was found', !!clover);

	var gc = recipes['goldenClover'] || [];
	var hasCeiling = false;
	for (var i = 0; i < gc.length; i++) {
		for (var key in gc[i].ceilings) hasCeiling = true;
	}
	ok('a ceiling was detected somewhere in the table',
		hasCeiling || JSON.stringify(recipes['meddleweed'] || '').indexOf('ceilings') >= 0);
})();

/* ------------------------------------------------------------------ *
 * 2. Breed mode: a layout that actually breeds the target
 * ------------------------------------------------------------------ */
console.log('\nbreed layouts');
(function () {
	var sb = fresh();
	sb.unlock(['bakerWheat', 'thumbcorn', 'cronerice', 'chocoroot', 'bakeberry']);
	sb.step();

	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	var plan = sb.mod.replan();

	ok('a plan was produced', !!plan && !!plan.grid);
	ok('the plan expects to breed something', plan.score > 0, 'score ' + (plan && plan.score));

	// Only the two parents may appear.
	var used = {};
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (plan.grid[y][x]) used[plan.grid[y][x]] = 1;
	var keys = Object.keys(used).sort();
	eq('only the recipe parents are planted', keys.join(','), 'bakeberry,chocoroot');

	// A layout with no empty tile can never mutate.
	var holes = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (sb.M.isTileUnlocked(x, y) && !plan.grid[y][x]) holes++;
	}
	ok('the layout leaves empty tiles to mutate into (' + holes + ')', holes > 0);

	// Nothing is planted outside the unlocked plot.
	var outside = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (!sb.M.isTileUnlocked(x, y) && plan.grid[y][x]) outside++;
	}
	eq('nothing is planted on a locked tile', outside, 0);

	// It should beat a naive checkerboard of the same two parents.
	var naive = [];
	for (var y = 0; y < 6; y++) { naive[y] = []; for (var x = 0; x < 6; x++) naive[y][x] = ''; }
	var alt = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (sb.M.isTileUnlocked(x, y) && (x + y) % 2 === 0) {
			naive[y][x] = (alt++ % 2) ? 'bakeberry' : 'chocoroot';
		}
	}
	// Score the naive grid on the same terms the mod uses - the expected rate
	// per step over a cycle, tile by tile - so the two layouts are comparable.
	function scoreGrid(grid, target) {
		var total = 0;
		for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
			if (!sb.M.isTileUnlocked(x, y) || grid[y][x]) continue;
			var neighs = {}, any = 0;
			for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
				if (!dx && !dy) continue;
				var nx = x + dx, ny = y + dy;
				if (nx < 0 || nx > 5 || ny < 0 || ny > 5 || !sb.M.isTileUnlocked(nx, ny)) continue;
				if (!grid[ny][nx]) continue;
				any++; neighs[grid[ny][nx]] = (neighs[grid[ny][nx]] || 0) + 1;
			}
			if (!any) continue;
			total += sb.mod.getLandChance(neighs, target);
		}
		return total;
	}
	var naiveScore = scoreGrid(naive, 'queenbeet');
	ok('the planner beats a plain checkerboard (' +
		plan.score.toFixed(3) + ' vs ' + naiveScore.toFixed(3) + ')',
		plan.score >= naiveScore * 0.95);
})();

/* ------------------------------------------------------------------ *
 * 2b. Recipes that need many of one parent at once
 * ------------------------------------------------------------------ */
console.log('\nhigh-count recipes');
(function () {
	// Juicy queenbeet wants eight mature queenbeets around one empty tile.
	// Until all eight are down the score is flat zero, so no single-tile change
	// looks like an improvement and hill climbing never leaves the empty plot.
	// It only works because the starting shapes include a solid block with
	// isolated holes.
	var sb = fresh({seed: 51, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(['queenbeet']);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeetLump');
	var plan = sb.mod.replan();

	ok('a plan exists for Juicy queenbeet', !!plan && !!plan.grid);
	ok('and it actually expects to breed one', plan.score > 0,
		'score ' + (plan && plan.score));

	// At least one empty tile must have all eight neighbours planted.
	var eights = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (!sb.M.isTileUnlocked(x, y) || plan.grid[y][x]) continue;
		var n = 0;
		for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
			if (!dx && !dy) continue;
			var nx = x + dx, ny = y + dy;
			if (nx < 0 || nx > 5 || ny < 0 || ny > 5) continue;
			if (plan.grid[ny][nx] === 'queenbeet') n++;
		}
		if (n >= 8) eights++;
	}
	ok('with at least one tile fully ringed by eight (' + eights + ')', eights > 0);
})();

(function () {
	// Shriekbulb off five elderwort wants a ring: a border and a core with a
	// moat between them, so moat tiles see plants from both sides. Hill
	// climbing does not find a ring unaided either.
	var sb = fresh({seed: 52, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(['elderwort']);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('shriekbulb');
	var plan = sb.mod.replan();
	ok('a plan exists for Shriekbulb', !!plan && !!plan.grid);
	ok('and it expects to breed one', plan.score > 0, 'score ' + (plan && plan.score));

	var fives = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (!sb.M.isTileUnlocked(x, y) || plan.grid[y][x]) continue;
		var n = 0;
		for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
			if (!dx && !dy) continue;
			var nx = x + dx, ny = y + dy;
			if (nx < 0 || nx > 5 || ny < 0 || ny > 5) continue;
			if (plan.grid[ny][nx] === 'elderwort') n++;
		}
		if (n >= 5) fives++;
	}
	ok('with tiles seeing five or more elderwort (' + fives + ')', fives > 0);
})();

/* ------------------------------------------------------------------ *
 * 3. Boost mode
 * ------------------------------------------------------------------ */
console.log('\nboost layouts');
(function () {
	var sb = fresh();
	sb.unlock(allSeeds(sb));
	sb.step();

	sb.mod.setMode('boost');
	sb.mod.setObjective('cps');
	var plan = sb.mod.replan();
	ok('a CpS layout was produced', !!plan && !!plan.grid);
	ok('it beats an empty plot', plan.pct > 0, 'pct ' + (plan && plan.pct));

	var filled = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (plan.grid[y][x]) filled++;
	ok('it fills most of the plot (' + filled + '/36)', filled >= 30);

	sb.mod.setObjective('buildings');
	var cheap = sb.mod.replan();
	ok('a cheaper-buildings layout was produced', !!cheap && !!cheap.grid);
	ok('cheaper buildings is reported as a saving', cheap.pct < 0, 'pct ' + (cheap && cheap.pct));
})();

/* ------------------------------------------------------------------ *
 * 4. The scratch plot must not disturb the real garden
 * ------------------------------------------------------------------ */
console.log('\nscratch plot is invisible');
(function () {
	var sb = fresh();
	sb.unlock(allSeeds(sb));
	sb.clear();
	sb.plant('bakerWheat', 2, 2, 40);
	sb.plant('thumbcorn', 3, 3, 12);
	var before = JSON.stringify(sb.M.plot);
	sb.M.computeBoostPlot(); sb.M.computeEffs();
	var effsBefore = JSON.stringify(sb.M.effs);

	sb.mod.setMode('boost');
	sb.mod.setObjective('click');
	sb.mod.replan();

	eq('the plot came back byte-identical', JSON.stringify(sb.M.plot), before);
	eq('the effect numbers came back byte-identical', JSON.stringify(sb.M.effs), effsBefore);
})();

/* ------------------------------------------------------------------ *
 * 5. Acting on a step
 * ------------------------------------------------------------------ */
console.log('\nstep behaviour');
(function () {
	var sb = fresh();
	sb.unlock(['bakerWheat']);
	sb.clear();

	// A mature plant of a species never banked must be harvested, because that
	// is the only thing that unlocks the seed.
	sb.plant('thumbcorn', 2, 2, 99);
	sb.mod.setMode('tend');
	var before = sb.unlockedCount();
	sb.mod.runStepNow();
	eq('a new species is harvested on sight', sb.M.plot[2][2][0], 0);
	eq('and the seed is banked', sb.unlockedCount(), before + 1);
})();

(function () {
	var sb = fresh();
	sb.unlock(allSeeds(sb));
	sb.clear();

	// Ripe meddleweed is worth uprooting; young meddleweed is worth leaving,
	// because the spore drop scales with age.
	sb.plant('meddleweed', 1, 1, 95);
	sb.plant('meddleweed', 4, 4, 20);
	sb.mod.setMode('tend');
	sb.mod.runStepNow();
	eq('ripe meddleweed is uprooted', sb.M.plot[1][1][0], 0);
	ok('young meddleweed is left to ripen', sb.M.plot[4][4][0] !== 0);
})();

(function () {
	var sb = fresh({seed: 3, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	var plan = sb.mod.replan();
	sb.mod.runStepNow();

	// A timed fast parent waits for its slow parent (see timed sowing), so
	// its tiles are not part of "in full" on the first step.
	var wrong = 0, planted = 0, wanted = 0, timing = plan.timing || {};
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (!sb.M.isTileUnlocked(x, y)) continue;
		var want = plan.grid[y][x];
		var got = sb.M.plot[y][x][0] ? sb.M.plantsById[sb.M.plot[y][x][0] - 1].key : '';
		if (want && timing[want] && !got) continue;
		if (want) wanted++;
		if (want && got === want) planted++;
		if (got && got !== want) wrong++;
	}
	eq('the layout was planted in full', planted, wanted);
	eq('nothing was planted the layout did not ask for', wrong, 0);
	ok('cookies were spent (' + Math.round(sb.Game.spentTotal) + ')', sb.Game.spentTotal > 0);
})();

(function () {
	var sb = fresh({seed: 4, level: 9, cookies: 0, cookiesPs: 1e9});
	sb.unlock(QUEENBEET_PARENTS);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.replan();
	sb.mod.runStepNow();
	var planted = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (sb.M.plot[y][x][0]) planted++;
	eq('with no cookies, nothing is planted', planted, 0);
	ok('and it says so', /cookies/.test(sb.mod.getStatus()), sb.mod.getStatus());
})();

(function () {
	var sb = fresh();
	sb.unlock(QUEENBEET_PARENTS.concat(['elderwort']));
	sb.clear();
	sb.plant('elderwort', 2, 2, 60);        // immortal
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.replan();
	sb.mod.runStepNow();
	ok('an immortal plant is never uprooted for a layout', sb.M.plot[2][2][0] !== 0);
})();

(function () {
	var sb = fresh();
	sb.unlock(allSeeds(sb));
	sb.clear();
	sb.mod.setMode('off');
	sb.plant('thumbcorn', 2, 2, 99);
	sb.plant('meddleweed', 3, 3, 99);
	var before = JSON.stringify(sb.M.plot);
	sb.mod.runStepNow();
	eq('Off touches nothing', JSON.stringify(sb.M.plot), before);
})();

/* ------------------------------------------------------------------ *
 * 5b. Regressions: the two bugs that made Breed worse than Tend
 * ------------------------------------------------------------------ */
console.log('\ntargeting regressions');
(function () {
	// A mutation of a species you have not banked must be allowed to ripen.
	// Harvesting it below maturity banks nothing, so clearing it "because the
	// layout did not ask for it" destroys the very thing the layout is for.
	var sb = fresh({seed: 11, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	var plan = sb.mod.replan();

	// Find a tile the layout wants planted, and drop a young queenbeet on it.
	var spot = null;
	for (var y = 0; y < 6 && !spot; y++) for (var x = 0; x < 6; x++) {
		if (sb.M.isTileUnlocked(x, y) && plan.grid[y][x]) { spot = [x, y]; break; }
	}
	sb.plant('queenbeet', spot[0], spot[1], 1);          // age 1: nowhere near mature
	sb.mod.runStepNow();
	var still = sb.M.plot[spot[1]][spot[0]];
	ok('an unbanked mutation is left to ripen, not cleared for the layout',
		still[0] === sb.M.plants['queenbeet'].id + 1,
		'tile now holds ' + JSON.stringify(still));

	// Once it is mature it must be taken, which is what banks the seed.
	sb.plant('queenbeet', spot[0], spot[1], 99);
	var before = sb.unlockedCount();
	sb.mod.runStepNow();
	eq('and harvested the moment it matures', sb.unlockedCount(), before + 1);
})();

(function () {
	// Everything reachable without fungus, banked. Shriekbulb is still offered
	// off 5x elderwort at 0.1%, so a "nursery only as a last resort" rule would
	// grind that forever instead of opening the fungus half of the tree.
	var sb = fresh({seed: 12, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(['bakerWheat', 'thumbcorn', 'cronerice', 'gildmillet', 'clover',
		'goldenClover', 'shimmerlily', 'elderwort', 'bakeberry']);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('');
	var plan = sb.mod.replan();

	ok('with only the fungus branch left, it switches to the nursery',
		!!plan && plan.nursery === true,
		'plan is ' + JSON.stringify(plan && (plan.label || plan.target)));

	// The nursery only works if the plot is actually bare: the game sprouts a
	// weed only in a tile with no neighbours at all. Uprooting is gated behind
	// a confirmation now, so answer it first.
	sb.plant('clover', 2, 2, 99);
	sb.plant('elderwort', 3, 3, 20);
	sb.mod.decide('clear');
	sb.mod.runStepNow();
	var occupied = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (sb.M.isTileUnlocked(x, y) && sb.M.plot[y][x][0]) {
			var p = sb.M.plantsById[sb.M.plot[y][x][0] - 1];
			if (!p.immortal) occupied++;
		}
	}
	eq('the nursery clears mortal plants out of the way', occupied, 0);
})();

/* ------------------------------------------------------------------ *
 * 5c. Nothing is uprooted without being asked
 * ------------------------------------------------------------------ */
console.log('\nclearance');

/** A plot of mature clover with a queenbeet layout that wants none of it. */
function inTheWay(opts) {
	var sb = fresh(opts || {seed: 31, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS.concat(['clover']));
	sb.clear();
	for (var i = 0; i < 4; i++) sb.plant('clover', 1 + i, 1, 60);   // mature, not expiring
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.replan();
	return sb;
}

function cloverLeft(sb) {
	var n = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (sb.M.plot[y][x][0] === sb.M.plants['clover'].id + 1) n++;
	}
	return n;
}

(function () {
	var sb = inTheWay();
	eq('it asks rather than assuming', sb.mod.getClearance(), 'ask');
	eq('and it knows exactly what it would take', sb.mod.getRemovals().length, 4);

	sb.mod.runStepNow();
	eq('a garden step uproots nothing while the question stands', cloverLeft(sb), 4);

	// The rest of the step still runs: free tiles get planted.
	var planted = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		var id = sb.M.plot[y][x][0];
		if (id && id !== sb.M.plants['clover'].id + 1) planted++;
	}
	ok('but the layout is still planted around them (' + planted + ')', planted > 0);
})();

(function () {
	var sb = inTheWay();
	sb.mod.decide('clear');
	sb.mod.runStepNow();
	eq('answering "clear" uproots them', cloverLeft(sb), 0);
})();

(function () {
	var sb = inTheWay();
	sb.mod.decide('keep');
	sb.mod.runStepNow();
	eq('answering "keep" leaves them alone', cloverLeft(sb), 4);
	sb.mod.runStepNow();
	eq('and keeps leaving them alone on later steps', cloverLeft(sb), 4);
})();

(function () {
	// An answer covers the layout it was given for, and nothing else.
	var sb = inTheWay();
	sb.mod.decide('keep');
	eq('the answer sticks for this layout', sb.mod.getClearance(), 'keep');
	sb.mod.setTarget('duketater');
	sb.mod.replan();
	eq('changing the target asks again', sb.mod.getClearance(), 'ask');
})();

(function () {
	// Turning the setting off restores the old straight-through behaviour.
	var sb = inTheWay();
	sb.mod.getSettings().askBeforeClearing = false;
	eq('with the setting off there is nothing to answer', sb.mod.getClearance(), 'clear');
	sb.mod.runStepNow();
	eq('and it clears straight away', cloverLeft(sb), 0);
})();

(function () {
	// A plant inside the expiry margin was going to die this cycle anyway, so
	// taking it is not a loss and is not worth a question. The margin is a step
	// of the plant's own growth: clover covers up to 2.5 age in one, so 98 is
	// inside it and 95 - two more steps of breeding - is not.
	var sb = fresh({seed: 32, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS.concat(['clover']));
	sb.clear();
	sb.plant('clover', 1, 1, 98);
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.replan();
	eq('an expiring plant is not part of the question', sb.mod.getRemovals().length, 0);
	sb.mod.runStepNow();
	eq('and it is harvested without asking', cloverLeft(sb), 0);
})();

(function () {
	// Immortals and unbanked mutations were never at risk and must not appear
	// in the question either.
	var sb = fresh({seed: 33, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS.concat(['elderwort']));
	sb.clear();
	sb.plant('elderwort', 1, 1, 60);        // immortal
	sb.plant('queenbeet', 4, 4, 2);         // not banked yet, still growing
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.replan();
	eq('neither is up for removal', sb.mod.getRemovals().length, 0);
})();

(function () {
	// With "Harvest mature plants" off nothing else takes an expiring plant the
	// layout does not want, so it must not be left out of the clearing too -
	// it would stand in the way until it rots.
	var sb = fresh({seed: 32, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS.concat(['clover']));
	sb.clear();
	sb.plant('clover', 1, 1, 98);
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.getSettings().harvestMature = false;
	sb.mod.getSettings().askBeforeClearing = false;
	sb.mod.replan();
	eq('with harvest-mature off an expiring plant is up for removal', sb.mod.getRemovals().length, 1);
	sb.mod.runStepNow();
	eq('and it is cleared', cloverLeft(sb), 0);
})();

/* ------------------------------------------------------------------ *
 * 5d. Clearing unwanted growth immediately
 *
 * A banked fungus that spreads into a mutation slot is only taken once it
 * matures - by which time it has seeded its neighbours. The setting takes
 * it as soon as it appears; locked species and the layout's own plants
 * are never part of that.
 * ------------------------------------------------------------------ */
console.log('\nclear unwanted growth immediately');

/** A planted queenbeet layout, Safety off, with a mildew sprout in a slot. */
function sproutInSlot(unlockMildew, now) {
	var sb = fresh({seed: 101, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS.concat(unlockMildew ? ['whiteMildew'] : []));
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.getSettings().askBeforeClearing = false;
	if (now !== undefined) sb.mod.getSettings().clearImmediately = now;
	sb.mod.replan();
	sb.mod.runStepNow();                                // plant the layout
	sb.step();                                          // the hook's first look only takes note
	var grid = sb.mod.getPlan().grid, slot = null;
	for (var y = 0; y < 6 && !slot; y++) for (var x = 0; x < 6 && !slot; x++) {
		if (sb.M.isTileUnlocked(x, y) && !grid[y][x]) slot = [x, y];
	}
	sb.M.plot[slot[1]][slot[0]] = [sb.M.plants.whiteMildew.id + 1, 0];
	sb.slot = slot;
	return sb;
}

function mildewInSlot(sb) {
	return sb.M.plot[sb.slot[1]][sb.slot[0]][0] === sb.M.plants.whiteMildew.id + 1;
}

function listed(sb, x, y) {
	return sb.mod.getRemovals().some(function (r) { return r.x === x && r.y === y; });
}

(function () {
	var sb = sproutInSlot(true);
	eq('the setting is off by default', sb.mod.getSettings().clearImmediately, false);
	ok('so a banked sprout is not up for removal', !listed(sb, sb.slot[0], sb.slot[1]));
	sb.step();
	ok('and it is left to grow', mildewInSlot(sb));
	var M = sb.M, mature = M.plants.whiteMildew.mature, held = 0, before = 0;
	for (var i = 0; i < 20 && mildewInSlot(sb); i++) {
		before = M.plot[sb.slot[1]][sb.slot[0]][1];
		sb.step();
		if (mildewInSlot(sb)) held++;
	}
	ok('it holds the slot for ' + (held + 1) + ' steps, until it matures',
		!mildewInSlot(sb) && held > 0 && before < mature, 'last age ' + before + ', mature ' + mature);
})();

(function () {
	var sb = sproutInSlot(true, true);
	ok('with the setting on a banked sprout in a slot is up for removal', listed(sb, sb.slot[0], sb.slot[1]));
	sb.step();
	ok('and it is gone after one step', !mildewInSlot(sb));
})();

(function () {
	// Safety still has the last word: with it on, the sprout is part of the
	// question and stays until the player answers.
	var sb = sproutInSlot(true, true);
	sb.mod.getSettings().askBeforeClearing = true;
	eq('with Safety on it is asked about', sb.mod.getClearance(), 'ask');
	sb.step();
	ok('and stays until answered', mildewInSlot(sb));
	sb.mod.decide('clear');
	sb.step();
	ok('and is cleared once answered', !mildewInSlot(sb));
})();

(function () {
	var sb = sproutInSlot(false, true);
	ok('a species not banked yet is never up for removal', !listed(sb, sb.slot[0], sb.slot[1]));
	sb.step();
	ok('and is left to ripen', mildewInSlot(sb));
})();

(function () {
	// The layout's own seedlings are exactly what it wants - never cleared.
	var sb = sproutInSlot(true, true);
	var grid = sb.mod.getPlan().grid, M = sb.M, wanted = 0, onPlan = 0, standing = 0;
	sb.step();
	var timing = sb.mod.getPlan().timing || {};
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (!grid[y][x]) continue;
		if (timing[grid[y][x]] && !M.plot[y][x][0]) continue;   // a timed parent still waiting
		wanted++;
		if (listed(sb, x, y)) onPlan++;
		var t = M.plot[y][x];
		if (t[0] && M.plantsById[t[0] - 1].key === grid[y][x]) standing++;
	}
	ok('the layout has tiles of its own (' + wanted + ')', wanted > 0);
	eq('none of them is up for removal', onPlan, 0);
	eq('and every one still holds its seedling', standing, wanted);
})();

(function () {
	// Immortals stay out of it, however young.
	var sb = fresh({seed: 33, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS.concat(['elderwort']));
	sb.clear();
	sb.plant('elderwort', 1, 1, 2);
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.getSettings().clearImmediately = true;
	sb.mod.replan();
	eq('an immortal sprout is not up for removal', sb.mod.getRemovals().length, 0);
})();

(function () {
	// The banner has to actually reach the panel.
	var sb = inTheWay({seed: 34, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.step();
	var text = sb.dom.get('ggClearText').textContent;
	ok('the panel asks in words', /stand in the way/.test(text) && /[Cc]lover/.test(text), text);
	var panel = sb.dom.findCreated('grandpasGreenhousePanel');
	ok('with both answers as buttons',
		panel.innerHTML.indexOf('data-act="clearYes"') >= 0 &&
		panel.innerHTML.indexOf('data-act="clearNo"') >= 0);
})();

/* ------------------------------------------------------------------ *
 * 6. It survives a long unattended run
 * ------------------------------------------------------------------ */
console.log('\nunattended run');
(function () {
	var sb = fresh({seed: 7, level: 9, cookies: 1e40, cookiesPs: 1});
	sb.unlock(['bakerWheat']);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('');                      // let it choose its own targets

	var err = null;
	try {
		for (var i = 0; i < 400; i++) sb.step();
	} catch (e) { err = e; }
	ok('400 steps without throwing', !err, err && err.stack);

	var found = sb.unlockedCount();
	ok('it banked seeds unattended (' + found + '/34 from 1)', found > 1);
	ok('status is not an error', sb.mod.getStatus().indexOf('error') < 0, sb.mod.getStatus());

	var stats = sb.mod.getStats();
	ok('it harvested (' + stats.harvested + ') and planted (' + stats.planted + ')',
		stats.harvested > 0 && stats.planted > 0);
})();

/* ------------------------------------------------------------------ *
 * 7. Small plots
 * ------------------------------------------------------------------ */
console.log('\nsmall plots');
[1, 3, 5].forEach(function (level) {
	var sb = fresh({seed: 2, level: level, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	var plan = sb.mod.replan();
	var tiles = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (sb.M.isTileUnlocked(x, y)) tiles++;
	ok('farm level ' + level + ' (' + tiles + ' tiles): a plan exists', !!plan && !!plan.grid);
	var outside = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (!sb.M.isTileUnlocked(x, y) && plan.grid[y][x]) outside++;
	}
	eq('farm level ' + level + ': stays inside the plot', outside, 0);
});

/* ------------------------------------------------------------------ *
 * 7b. The panel
 * ------------------------------------------------------------------ */
console.log('\nthe panel');
(function () {
	// Any error inside the panel disables it for the session and is only ever
	// reported to the console, so the console is the only place a broken UI
	// shows up in a headless run.
	var errors = [];
	var realError = console.error;
	console.error = function () { errors.push(Array.prototype.join.call(arguments, ' ')); };

	var sb, panel;
	try {
		sb = fresh({seed: 21, level: 9, cookies: 1e30, cookiesPs: 1});
		sb.unlock(QUEENBEET_PARENTS);
		sb.clear();
		sb.mod.setMode('breed');
		sb.mod.setTarget('queenbeet');
		sb.step();
		panel = sb.dom.findCreated('grandpasGreenhousePanel');
	} finally {
		console.error = realError;
	}

	ok('the panel is built', !!panel);
	eq('nothing was logged as an error', errors.join(' | '), '');

	var html = panel ? panel.innerHTML : '';
	['Off', 'Tend', 'Breed', 'Boost', 'Plant', 'Unlocks'].forEach(function (label) {
		ok('the ' + label + ' button is there', html.indexOf('>' + label + '</div>') >= 0);
	});
	ok('there is a Settings tab', html.indexOf('data-act="tab" data-tab="settings"') >= 0);
	ok('there is a seed picker grid', html.indexOf('id="ggSeedGrid"') >= 0);

	// Hover help on the controls whose consequences are not obvious. The
	// markup names the text (data-help = a HELP key, data-tip = literal text)
	// and the game's own tooltip shows it; no native title is left anywhere.
	ok('each mode button explains itself', (html.match(/data-act="mode"[^>]*data-tip="[^"]+"/g) || []).length === 6);
	ok('the progress readout has hover text', /id="ggProgress" data-help="progress"/.test(html));
	ok('there is no Re-plan button: a soil change re-plans by itself',
		html.indexOf('data-act="replan"') < 0 && html.indexOf('>Re-plan<') < 0 && !sb.mod.getHelp('replan'));
	ok('both answers to the clear question explain themselves',
		/data-act="clearYes" data-help="clearYes"/.test(html) && /data-act="clearNo" data-help="clearNo"/.test(html));
	ok('the layout preview explains the dashed squares',
		/data-help="layout"/.test(html) && /mutations can only land on an empty tile/.test(sb.mod.getHelp('layout')));
	ok('no native title attribute is left in the panel', !/ title="/.test(html));
	ok('the boost dropdown is still there', html.indexOf('id="ggChoice"') >= 0);
	ok('there is a layout grid', html.indexOf('id="ggGrid"') >= 0);

	// The assistant's view speaks the Layouts tab's language: one framed pane
	// with a small-caps heading, the choice and question on the left, the
	// preview, legend and status on the right. The Layouts tab keeps its split.
	var aView = html.slice(html.indexOf('id="ggTabAssistant"'), html.indexOf('id="ggTabLayouts"'));
	ok('the assistant view is a single pane, no split',
		/^id="ggTabAssistant"><div class="ggPane ggAsstPane">/.test(aView) &&
		aView.indexOf('ggSplit') < 0 && aView.split('class="ggPane').length - 1 === 1, aView.slice(0, 120));
	ok('it opens with one mode-named heading, filled by refresh',
		aView.indexOf('<div class="ggHead" id="ggAsstHead" data-help="plan"></div>') >= 0 &&
		aView.split('class="ggHead"').length - 1 === 1);
	ok('the Layouts tab keeps its two-pane split',
		html.indexOf('<div class="ggSplit"><div class="ggPane ggLibPane">') >= 0 &&
		html.indexOf('<div class="ggPane ggEdPane">') >= 0);
	var planHalf = aView.slice(0, aView.indexOf('ggPlotCol')), plotHalf = aView.slice(aView.indexOf('ggPlotCol'));
	ok('the question side sits beside the plot side in one grid-beside-column row',
		/<div class="ggRow ggBody"><div class="ggCol ggPlanCol">/.test(aView) && aView.indexOf('ggPlotCol') > 0);
	ok('the left side holds the choice, the picker, the recipe and the question',
		['ggChoiceRow', 'ggSeedGrid', 'ggRecipe', 'ggClearRow'].every(function (id) {
			return planHalf.indexOf('id="' + id + '"') >= 0;
		}));
	ok('the right side holds the preview, the legend and the status',
		['ggGrid', 'ggLegend', 'ggStatus'].every(function (id) {
			return plotHalf.indexOf('id="' + id + '"') >= 0;
		}));
	ok('there is no Reset layout button any more', html.indexOf('ggResetLayout') < 0 &&
		html.indexOf('data-act="resetLayout"') < 0);
	ok('the preview and legend share the editor\'s grid-beside-column row',
		/class="ggRow ggBody"><div data-help="layout"><div class="ggGrid" id="ggGrid">/.test(plotHalf) &&
		html.indexOf('<div class="ggRow ggBody"><div data-help="editor"><div class="ggGrid ggBig" id="ggEditGrid">') >= 0);
	ok('no bare separators or inline layout styles are left in the view',
		aView.indexOf('ggSep') < 0 && aView.indexOf('flex-direction') < 0 && aView.indexOf('min-width') < 0);
	ok('no Settings box or button is left above the views',
		html.indexOf('ggSettingsBox') < 0 && html.indexOf('ggSettingsBtn') < 0 && html.indexOf('data-act="settings"') < 0);
	ok('Settings is a view of its own, after Layouts, in one full-width pane',
		html.indexOf('<div id="ggTabSettings" style="display:none;"><div class="ggPane ggSetPane">' +
			'<div class="ggHead" data-help="settings">Settings</div><div class="ggSetGrid">') >= 0 &&
		html.indexOf('id="ggTabSettings"') > html.indexOf('id="ggTabLayouts"'));
	var sView = html.slice(html.indexOf('id="ggTabSettings"'));
	eq('its toggles are filed under five groups, in order',
		(sView.match(/<div class="ggSubHead">[^<]+<\/div>/g) || []).join('').replace(/<[^>]+>/g, '|'),
		'|Harvesting||Planting||Weeds||Safety||Soil|');

	// The seed picker draws the game's own seed packets, one tile per seed
	// still missing, plus the Auto tile that hands the choice back.
	var picker = sb.dom.get('ggSeedGrid').innerHTML;
	var missing = 0;
	for (var k in sb.M.plants) if (!sb.M.plants[k].unlocked) missing++;
	var tiles = picker.split('data-act="pick"').length - 1;
	eq('one tile per missing seed, plus Auto', tiles, missing + 1);
	ok('the Auto tile is there', picker.indexOf('data-seed="*"') >= 0);
	ok('tiles use the plant sprite sheet from the game',
		picker.indexOf('ggSeedIcon') >= 0 && picker.indexOf('background-position:0px -') >= 0);
	ok('exactly one tile is selected', picker.split('ggSel').length - 1 === 1,
		'found ' + (picker.split('ggSel').length - 1));
	ok('unreachable seeds are marked blocked', picker.indexOf('ggBlocked') >= 0);
	ok('each tile carries its recipe as a tooltip', /data-tip="[^"]*mature[^"]*"/.test(picker));
	ok('and none uses a native title', !/ title="/.test(picker));

	// The refresh writes into the panel's children, which the stub hands back
	// as inert elements - so their contents are readable.
	var grid = sb.dom.get('ggGrid').innerHTML;
	var cells = grid.split('ggCell').length - 1;
	eq('the grid draws all 36 tiles', cells, 36);
	ok('the layout preview marks tiles to leave empty', grid.indexOf('ggHole') >= 0);

	ok('progress is shown', /Seeds \d+\/34/.test(sb.dom.get('ggProgress').textContent),
		sb.dom.get('ggProgress').textContent);
	ok('the recipe is spelled out',
		/mature/.test(sb.dom.get('ggRecipe').textContent),
		sb.dom.get('ggRecipe').textContent);
	ok('the status line names the next step',
		/Next step in/.test(sb.dom.get('ggStatus').innerHTML),
		sb.dom.get('ggStatus').innerHTML);
})();

(function () {
	// Picking a seed in the grid changes the target; the Auto tile gives the
	// choice back to the assistant.
	var sb = fresh({seed: 23, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS);
	sb.step();

	sb.mod.setTarget('queenbeet');
	sb.mod.setMode('breed');
	sb.mod.replan();
	eq('an explicit pick is held', sb.mod.getSettings().target, 'queenbeet');
	eq('and the plan works on it', sb.mod.getPlan().target, 'queenbeet');

	sb.mod.setTarget('');
	var auto = sb.mod.replan();
	eq('Auto clears the explicit pick', sb.mod.getSettings().target, '');
	ok('and the assistant chooses for itself', !!auto && (!!auto.target || auto.nursery === true));
})();

(function () {
	// The settings only render on the Settings page, and they are the
	// controls most in need of a why: each is drawn as a slide switch over the
	// real checkbox and has its help written under it. No hover on the rows -
	// it would only repeat the text already on screen.
	var sb = fresh({seed: 41, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS);
	sb.step();
	var panelEl = sb.dom.findCreated('grandpasGreenhousePanel');
	var panel = panelEl.innerHTML;
	var HELP_OF = {bankNew: 'setBank', harvestMature: 'setMature', keepPlan: 'setPlan',
		clearImmediately: 'setClearNow', pullWeeds: 'setWeeds', askBeforeClearing: 'setAsk', autoSoil: 'setSoil'};
	ok('no setting row carries a hover', panel.indexOf('<div class="ggSetItem" data-help=') < 0);
	Object.keys(HELP_OF).forEach(function (k) {
		var re = new RegExp('<div class="ggSetItem"><div class="ggSet"><input[^>]*id="ggSet-' + k + '"');
		var hit = re.exec(panel) && [null, HELP_OF[k]];
		ok('the ' + k + ' setting is on the page', !!hit);
		ok('and is drawn as a slide switch over the real checkbox', panel.indexOf(
			'<input type="checkbox" class="ggSwIn" id="ggSet-' + k + '" data-key="' + k + '">' +
			'<label class="ggSwitch" for="ggSet-' + k + '"></label><label for="ggSet-' + k + '">') >= 0);
		var after = panel.slice(panel.indexOf('id="ggSet-' + k + '"'));
		var help = /<div class="ggSetHelp">([^<]*)<\/div>/.exec(after);
		ok('with its help text written under the label', !!hit && !!help &&
			help[1].replace(/&amp;/g, '&') === sb.mod.getHelp(hit[1]), help && help[1]);
	});
	// The switch is only a face: flipping the checkbox is still what changes
	// the setting, through the panel's one change handler.
	var box = {id: 'ggSet-pullWeeds', checked: false,
		getAttribute: function (a) { return a === 'data-key' ? 'pullWeeds' : null; }};
	(panelEl.listeners.change || []).forEach(function (f) { f({target: box}); });
	eq('flipping a switch changes its setting', sb.mod.getSettings().pullWeeds, false);
	sb.mod.setTab('settings');
	sb.mod.getSettings().pullWeeds = true;
	sb.step();
	eq('and the page puts the switch back in line with the setting', sb.dom.get('ggSet-pullWeeds').checked, true);
	ok('while naming the mode the toggles act on', /^Working in /.test(sb.dom.get('ggModeHint').textContent),
		sb.dom.get('ggModeHint').textContent);
	ok('the harvest-new setting says why it matters',
		/harvesting early banks nothing/.test(sb.mod.getHelp('setBank')) &&
		panel.indexOf('harvesting early banks nothing') >= 0);
})();

(function () {
	// Boost mode drives a different half of the panel.
	var errors = [];
	var realError = console.error;
	console.error = function () { errors.push(Array.prototype.join.call(arguments, ' ')); };
	var sb;
	try {
		sb = fresh({seed: 22, level: 9});
		sb.unlock(allSeeds(sb));
		sb.mod.setMode('boost');
		sb.mod.setObjective('golden');
		sb.step();
	} finally {
		console.error = realError;
	}
	eq('boost mode renders without error', errors.join(' | '), '');
	ok('the bonus is quoted as a percentage',
		/%/.test(sb.dom.get('ggChoiceInfo').textContent),
		sb.dom.get('ggChoiceInfo').textContent);
})();

(function () {
	// The modes without a choice fill the same two panes: the choice rows
	// fold away and Plan keeps the mode's own line, so the frame never
	// shows up empty.
	['off', 'tend'].forEach(function (mode) {
		var errors = [];
		var realError = console.error;
		console.error = function () { errors.push(Array.prototype.join.call(arguments, ' ')); };
		var sb;
		try {
			sb = fresh({seed: 24, level: 9, cookies: 1e30, cookiesPs: 1});
			sb.unlock(QUEENBEET_PARENTS);
			sb.mod.setMode(mode);
			sb.step();
		} finally {
			console.error = realError;
		}
		eq(mode + ' renders without error', errors.join(' | '), '');
		eq(mode + ' folds the choice row away', sb.dom.get('ggChoiceRow').style.display, 'none');
		eq(mode + ' folds the seed picker away', sb.dom.get('ggSeedRow').style.display, 'none');
		ok(mode + ' still says something in Plan', sb.dom.get('ggRecipe').textContent.length > 0);
		ok(mode + ' still draws the plot', sb.dom.get('ggGrid').innerHTML.split('ggCell').length - 1 === 36);
	});
})();

/* ------------------------------------------------------------------ *
 * 8. Save and load
 * ------------------------------------------------------------------ */
console.log('\npersistence');
(function () {
	var sb = fresh();
	sb.mod.setMode('boost');
	sb.mod.setObjective('golden');
	sb.mod.getSettings().pullWeeds = false;
	var str = sb.mod.save();
	ok('save produced a string', typeof str === 'string' && str.length > 0);

	var sb2 = fresh();
	sb2.mod.load(str);
	eq('mode survived', sb2.mod.getSettings().mode, 'boost');
	eq('objective survived', sb2.mod.getSettings().objective, 'golden');
	eq('a toggle survived', sb2.mod.getSettings().pullWeeds, false);

	var sb3 = fresh();
	var threw = false;
	try { sb3.mod.load('not json at all'); } catch (e) { threw = true; }
	ok('a corrupt save does not throw', !threw);
	eq('and the defaults are kept', sb3.mod.getSettings().mode, 'tend');
})();

(function () {
	// Saves from before "Clear unwanted growth immediately" do not carry it,
	// and must load with the old wait-for-maturity behaviour.
	var sb = fresh();
	sb.mod.load(JSON.stringify({v: 2, S: {mode: 'breed', askBeforeClearing: false}}));
	eq('an old save loads with clear-immediately off', sb.mod.getSettings().clearImmediately, false);
	eq('next to the settings it does carry', sb.mod.getSettings().askBeforeClearing, false);
	sb.mod.getSettings().clearImmediately = true;
	var sb2 = fresh();
	sb2.mod.load(sb.mod.save());
	eq('and once switched on, it survives a save', sb2.mod.getSettings().clearImmediately, true);
})();

/* ------------------------------------------------------------------ *
 * 8b. The breed preview is read-only
 *
 * Up to 1.3 a click on a preview tile cycled it through the recipe's
 * parents and empty, and the edit was saved. A breed layout is now changed
 * in one place only, the Layouts tab, so the preview takes no clicks, the
 * API that drove it is gone, and a save that still carries edits loads as
 * if it had none.
 * ------------------------------------------------------------------ */
console.log('\nread-only breed preview');

/** A queenbeet breed plan on a bare, fully unlocked plot. */
function editable(seed) {
	var sb = fresh({seed: seed, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.replan();
	return sb;
}

/** The first unlocked tile the assistant left empty. */
function firstHole(sb, plan) {
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (sb.M.isTileUnlocked(x, y) && !plan.grid[y][x]) return [x, y];
	}
	return null;
}

(function () {
	var sb = editable(61);
	sb.step();
	var grid = sb.dom.get('ggGrid').innerHTML;
	ok('the breed preview is drawn', grid.indexOf('ggCell') >= 0);
	ok('and none of its tiles take clicks',
		grid.indexOf('data-act=') < 0 && grid.indexOf('ggEdit') < 0, grid.slice(0, 200));
	ok('the status line compares nothing without a customized layout',
		!/vs the assistant/.test(sb.dom.get('ggStatus').innerHTML), sb.dom.get('ggStatus').innerHTML);
	ok('the tile-editing API is gone',
		['cycleTile', 'setTileEdit', 'getEdits', 'resetLayout'].every(function (k) {
			return typeof sb.mod[k] === 'undefined';
		}));
	var saved = JSON.parse(sb.mod.save());
	ok('a save no longer carries edits', saved.v === 2 && !('edits' in saved), JSON.stringify(Object.keys(saved)));
})();

(function () {
	// A 1.3 save with a stored edit on the very plan being bred still loads,
	// with the rest of its state, and the edit is not planted.
	var sb = editable(63);
	var plan = sb.mod.getPlan();
	var assistantGrid = JSON.stringify(plan.grid), assistantScore = plan.score;
	var hole = firstHole(sb, plan);
	ok('the layout has a hole an old edit could have filled', !!hole);
	var old = JSON.parse(sb.mod.save());
	old.edits = {};
	old.edits[plan.key] = {};
	old.edits[plan.key][hole[0] + ',' + hole[1]] = plan.recipe.parents[0].key;

	var sb2 = fresh({seed: 63, level: 9, cookies: 1e30, cookiesPs: 1});
	sb2.unlock(QUEENBEET_PARENTS);
	sb2.clear();
	var threw = false;
	try { sb2.mod.load(JSON.stringify(old)); } catch (e) { threw = true; }
	ok('a v2 save with edits loads without throwing', !threw);
	eq('and its settings come back', sb2.mod.getSettings().mode + '/' + sb2.mod.getSettings().target,
		'breed/queenbeet');
	var again = sb2.mod.replan();
	eq('the stored edit is not planted', JSON.stringify(again.grid), assistantGrid);
	near('and the score is the assistant\'s', again.score, assistantScore, 1e-12);
	ok('the next save drops the field', !('edits' in JSON.parse(sb2.mod.save())));

	var sb3 = fresh();
	threw = false;
	try { sb3.mod.load(JSON.stringify({v: 1, S: {}, edits: 'garbage'})); } catch (e) { threw = true; }
	ok('a malformed edits entry does not throw either', !threw);
})();

/* ------------------------------------------------------------------ *
 * 9. Maturity is time, not a snapshot
 *
 * A rule reads neighsM, which counts only neighbours that have reached
 * their own mature age. Species differ enormously in how much of a
 * replant cycle they spend there, so a layout scored as if everything
 * were grown at once prices a state the garden rarely occupies - and
 * prices it worst for exactly the pairings where the two parents grow
 * at different speeds.
 * ------------------------------------------------------------------ */
console.log('\nmaturity odds');
(function () {
	var sb = fresh();
	sb.unlock(allSeeds(sb));
	sb.step();
	var odds = function (k) { return sb.mod.getMatureOdds(k); };

	ok('odds are a probability', odds('bakerWheat') > 0 && odds('bakerWheat') <= 1,
		'got ' + odds('bakerWheat'));
	ok('a quick plant spends more of its life mature than a slow one',
		odds('bakerWheat') > odds('queenbeet') && odds('queenbeet') > odds('duketater'),
		'wheat ' + odds('bakerWheat') + ', queenbeet ' + odds('queenbeet') +
		', duketater ' + odds('duketater'));

	eq('an immortal is always in', odds('elderwort'), 1);

	// Duketater matures at 95 and the old rule took it at 88 - that is, on the
	// first step it could breed, if it ever got there at all. It has to keep a
	// window worth having.
	ok('even a late bloomer gets a window worth having (' + odds('duketater').toFixed(3) + ')',
		odds('duketater') > 0.03, 'got ' + odds('duketater'));
})();

console.log('\nexpected mutation rate over a cycle');
(function () {
	var sb = fresh();
	sb.unlock(allSeeds(sb));
	sb.step();

	// Elderwort is bred off one mature shimmerlily and one mature cronerice,
	// and nothing else is on offer in that neighbourhood - so the expected
	// rate is the snapshot rate times the odds of both windows overlapping.
	var counts = {shimmerlily: 1, cronerice: 1};
	var snap = sb.mod.getSnapshotChance(counts, 'elderwort');
	var real = sb.mod.getLandChance(counts, 'elderwort');
	var want = snap * sb.mod.getMatureOdds('shimmerlily') * sb.mod.getMatureOdds('cronerice');
	near('two mature parents are discounted by both windows', real, want, want * 1e-9);
	ok('which is far below the snapshot (' + (snap / real).toFixed(0) + 'x)', real < snap / 5,
		'snapshot ' + snap + ', expected ' + real);

	// Shriekbulb off three duketaters reads neighs, not neighsM: age is
	// irrelevant, so nothing about growth speed may discount it.
	var dt = {duketater: 3};
	near('a rule that ignores maturity is not discounted',
		sb.mod.getLandChance(dt, 'shriekbulb'),
		sb.mod.getSnapshotChance(dt, 'shriekbulb'), 1e-12);
})();

console.log('\nlayouts follow the bottleneck');
(function () {
	// Elderwort needs a mature shimmerlily and a mature cronerice side by
	// side. The two grow at wildly different speeds, so the tiles should not
	// be split evenly: the parent with the shorter window needs more copies
	// for the two to be mature at the same time.
	var sb = fresh({seed: 7, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(['bakerWheat', 'thumbcorn', 'cronerice', 'gildmillet', 'clover', 'shimmerlily']);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('elderwort');
	var plan = sb.mod.replan();

	var n = {shimmerlily: 0, cronerice: 0};
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (plan.grid[y][x] in n) n[plan.grid[y][x]]++;
	}
	ok('the layout uses both parents (' + n.shimmerlily + ' shimmerlily, ' +
		n.cronerice + ' cronerice)', n.shimmerlily > 0 && n.cronerice > 0);

	var scarce = sb.mod.getMatureOdds('shimmerlily') < sb.mod.getMatureOdds('cronerice')
		? 'shimmerlily' : 'cronerice';
	var other = scarce === 'shimmerlily' ? 'cronerice' : 'shimmerlily';
	ok('and gives more tiles to ' + scarce + ', whose window is shorter',
		n[scarce] >= n[other], n.shimmerlily + ' vs ' + n.cronerice);
})();

console.log('\nexpiry leaves room to breed');
(function () {
	var sb = fresh({seed: 5, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(allSeeds(sb));
	sb.clear();
	sb.mod.setMode('tend');

	// Elderwort matures at 90 and creeps along at 0.3-0.8 age a step: taken at
	// 91 it never breeds once. Baker's wheat covers 7-9 age a step, so at 92
	// it is genuinely one step from withering and has bred for ages.
	sb.plant('elderwort', 2, 2, 91);
	sb.plant('bakerWheat', 4, 4, 92);
	sb.mod.runStepNow();
	ok('a late bloomer is left to breed', sb.M.plot[2][2][0] !== 0);
	eq('a quick plant is still taken before it withers', sb.M.plot[4][4][0], 0);
})();


/* ------------------------------------------------------------------ *
 * 10. The harness itself
 *
 * Every number the README quotes comes out of this sandbox, so the sandbox
 * has to answer the same way twice. It runs thousands of garden steps as fast
 * as the CPU allows, which is nothing like the minutes between steps in a
 * real game - so anything the mod reads off the wall clock has to be driven
 * by the harness, not by how long a plan happened to take to compute.
 * ------------------------------------------------------------------ */
console.log('\nthe harness repeats itself');
(function () {
	function runOnce() {
		var sb = boot({seed: 12, level: 9, cookies: 1e40, cookiesPs: 1});
		var mod = sb.loadMod();
		sb.clear();
		for (var k in sb.M.plants) sb.M.plants[k].unlocked = 0;
		sb.M.plants['bakerWheat'].unlocked = 1;
		sb.M.getUnlockedN();
		mod.setMode('breed');
		mod.setTarget('');
		for (var i = 0; i < 300; i++) sb.step();
		return sb.unlockedCount() + ' ' + JSON.stringify(sb.M.plot);
	}
	var a = runOnce(), b = runOnce();
	eq('the same seed grows the same garden twice', a === b, true);
	ok('and it is not simply doing nothing (' + a.split(' ')[0] + ' seeds)',
		parseInt(a, 10) > 1, a.split(' ')[0]);
})();

/* ------------------------------------------------------------------ *
 * Immortals can wall off the nursery. Meddleweed only sprouts in a tile
 * with no neighbours at all, immortals are never uprooted, so elderwort on
 * a checkerboard makes a weed impossible - the assistant must say it is
 * stuck rather than run a nursery that waits forever.
 * ------------------------------------------------------------------ */
console.log('\nnursery blocked by immortals');
(function () {
	var sb = fresh();
	// elderwort + shriekbulb in hand: nothing sowable leads anywhere new
	// (everdaisy also needs tidygrass), so the nursery is the only way out.
	sb.clear();
	for (var k in sb.M.plants) sb.M.plants[k].unlocked = 0;
	sb.unlock(['elderwort', 'shriekbulb']);
	sb.mod.setMode('breed');
	sb.mod.setTarget('');

	// Empty plot first: the nursery is possible and must still be chosen.
	var plan = sb.mod.replan();
	ok('empty plot: nursery plan', !!plan && !!plan.nursery, JSON.stringify(plan && plan.label));

	// Checkerboard of immortal elderwort: every tile has one on it or next
	// to it, so no tile can ever be neighbour-free.
	for (var y = 0; y < 6; y++) {
		for (var x = 0; x < 6; x++) {
			if ((x + y) % 2 === 0) sb.plant('elderwort', x, y);
		}
	}
	plan = sb.mod.replan();
	ok('blocked plot: no nursery plan', !!plan && !plan.nursery, JSON.stringify(plan));
	ok('blocked plot: plan says stuck', !!plan && !!plan.stuck, JSON.stringify(plan));
	ok('blocked plot: status names the deadlock',
		sb.mod.getStatus().indexOf('stuck') === 0, sb.mod.getStatus());

	// One corner freed by hand is enough to make the nursery a plan again.
	sb.M.plot[0][0] = [0, 0];
	sb.M.plot[0][1] = [0, 0];
	sb.M.plot[1][0] = [0, 0];
	sb.M.plot[1][1] = [0, 0];
	sb.M.plot[0][2] = [0, 0];
	sb.M.plot[2][0] = [0, 0];
	sb.M.plot[2][2] = [0, 0];
	sb.M.plot[2][1] = [0, 0];
	sb.M.plot[1][2] = [0, 0];
	plan = sb.mod.replan();
	ok('freed corner: nursery again', !!plan && !!plan.nursery, JSON.stringify(plan));
})();

/* ------------------------------------------------------------------ *
 * A walled-off nursery must not be masked by a dead-end seed. When immortals
 * block every tile the whole weed/fungus branch is reachable only through a
 * nursery that can never run - but if one lone seed is still sowable and leads
 * nowhere new (a juicy queenbeet off eight queenbeet, unblocking nothing), the
 * assistant used to breed it forever and quietly strand a dozen fungus seeds
 * behind the dead weed. It must say stuck instead, as it does when nothing at
 * all is sowable, so the player knows to free a corner.
 * ------------------------------------------------------------------ */
console.log('\nnursery walled off, only a dead-end seed left');
(function () {
	// Only the nursery-gated fungus branch and the juicy queenbeet are missing.
	// Every parent of the queenbeet recipe is in hand, so that seed stays
	// sowable; everything in the fungus branch needs meddleweed, which only the
	// nursery can raise.
	var FUNGUS = ['meddleweed', 'brownMold', 'crumbspore', 'whiteMildew', 'doughshroom',
		'glovemorel', 'cheapcap', 'foolBolete', 'wrinklegill', 'greenRot', 'ichorpuff'];
	var sb = fresh();
	sb.clear();
	for (var k in sb.M.plants) sb.M.plants[k].unlocked = 1;
	FUNGUS.concat(['queenbeetLump']).forEach(function (key) { sb.M.plants[key].unlocked = 0; });
	sb.M.getUnlockedN();
	sb.mod.setMode('breed');
	sb.mod.setTarget('');                        // Auto

	// The juicy queenbeet is the one seed still sowable - and it leads nowhere.
	ok('a dead-end seed is all that is sowable',
		!!sb.mod.getRecipe('queenbeetLump') && !sb.mod.getRecipe('brownMold'),
		JSON.stringify({lump: !!sb.mod.getRecipe('queenbeetLump'), mold: !!sb.mod.getRecipe('brownMold')}));

	// Empty plot: the nursery is possible, so it must be chosen over the dead end.
	var plan = sb.mod.replan();
	ok('empty plot: nursery over the dead-end seed', !!plan && !!plan.nursery, JSON.stringify(plan && plan.label));

	// Four immortal elderwort, one per quadrant, put an immortal on or beside
	// every tile - no meddleweed can ever sprout.
	[[1, 1], [4, 1], [1, 4], [4, 4]].forEach(function (c) { sb.plant('elderwort', c[0], c[1]); });
	plan = sb.mod.replan();
	ok('walled off: not breeding the dead-end seed', !(plan && plan.target === 'queenbeetLump'),
		JSON.stringify(plan && (plan.label || plan)));
	ok('walled off: plan says stuck', !!plan && !!plan.stuck, JSON.stringify(plan));
	ok('walled off: status names the deadlock',
		sb.mod.getStatus().indexOf('stuck') === 0, sb.mod.getStatus());

	// Stepping past it changes nothing - no fungus seed is ever banked, and the
	// assistant does not quietly grind the queenbeet it cannot finish.
	var bankedFungus = function () {
		var n = 0; FUNGUS.forEach(function (key) { if (sb.M.plants[key].unlocked) n++; }); return n;
	};
	for (var s = 0; s < 40; s++) sb.step();
	ok('walled off: still stuck after stepping', !!sb.mod.getPlan() && !!sb.mod.getPlan().stuck,
		JSON.stringify(sb.mod.getPlan()));
	eq('walled off: no fungus seed smuggled out', bankedFungus(), 0);

	// Uprooting one elderwort by hand restores a weedable corner, so the
	// nursery is a plan again rather than a dead end - the stuck verdict is not
	// sticky. (0,0) now has no immortal on it or beside it.
	sb.M.plot[1][1] = [0, 0];
	plan = sb.mod.replan();
	ok('freed corner: nursery again, not stuck', !!plan && !!plan.nursery && !plan.stuck,
		JSON.stringify(plan && plan.label));
})();

/* ------------------------------------------------------------------ *
 * setHTML must not trust el.innerHTML as its change detector: a real
 * browser re-serializes what it parsed, so the readback never matches and
 * the grid rebuilds thirty times a second. The cache keys on what the mod
 * last wrote - an unchanged string writes nothing, even when the DOM
 * reports something else.
 * ------------------------------------------------------------------ */
console.log('\nsetHTML writes only on change');
(function () {
	// Every seed banked and the plot empty: the plan is null and the grid's
	// markup is a constant, so any rewrite between steps is the cache failing.
	var sb = fresh();
	sb.clear();
	sb.unlock(allSeeds(sb));
	sb.mod.setMode('breed');
	sb.step();
	sb.step();

	var grid = sb.dom.get('ggGrid');
	ok('the layout grid was drawn', grid.innerHTML.length > 0, 'empty innerHTML');

	// Simulate the browser re-serializing: the DOM now reports different
	// markup for the same content. A readback-based compare would rewrite;
	// the cache must not.
	grid.innerHTML = 'RESERIALIZED-BY-BROWSER';
	sb.step();
	eq('an unchanged panel does not rewrite the grid', grid.innerHTML, 'RESERIALIZED-BY-BROWSER');

	// A real change must still land: relocking a seed brings a breed plan
	// with a real layout back.
	sb.M.plants['queenbeet'].unlocked = 0;
	sb.M.getUnlockedN();
	sb.mod.replan();
	sb.step();
	ok('a plan change rewrites the grid', grid.innerHTML !== 'RESERIALIZED-BY-BROWSER',
		grid.innerHTML.slice(0, 40));
})();

/* ------------------------------------------------------------------ *
 * 11. Layout library
 *
 * Layouts drawn by hand in the second tab and kept by name in the save.
 * A drawing with no recipe is a sketch: nothing plants it (Custom mode is
 * gone - to plant by hand, pick Off). A layout made for a recipe reaches the
 * plot through Use for breeding, tested in section 12.
 * ------------------------------------------------------------------ */
console.log('\nlayout library');

/** A bare, fully unlocked plot with plenty of cookies. */
function library(seed, unlocked) {
	var sb = fresh({seed: seed, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.clear();
	if (unlocked) sb.unlock(unlocked);
	return sb;
}

function layoutNamed(sb, name) {
	var all = sb.mod.getLayouts();
	for (var i = 0; i < all.length; i++) if (all[i].name === name) return all[i];
	return null;
}

function plotKey(sb, x, y) {
	var id = sb.M.plot[y][x][0];
	return id ? sb.M.plantsById[id - 1].key : '';
}

(function () {
	// Create, rename, duplicate, delete.
	var sb = library(81);
	eq('a fresh game has no layouts', sb.mod.getLayouts().length, 0);

	eq('New creates a layout under the name given', sb.mod.createLayout('Wheat ring'), 'Wheat ring');
	var made = layoutNamed(sb, 'Wheat ring');
	ok('with a blank 6x6 grid', !!made && made.grid.length === 6 &&
		made.grid.every(function (r) { return r.length === 6 && r.every(function (c) { return c === ''; }); }));
	eq('a colliding name gets a numeric suffix', sb.mod.createLayout('Wheat ring'), 'Wheat ring 2');
	var dflt = sb.mod.createLayout('');
	ok('an empty name falls back to a default (' + dflt + ')', typeof dflt === 'string' && dflt.length > 0);
	eq('three layouts now', sb.mod.getLayouts().length, 3);

	eq('Rename renames', sb.mod.renameLayout('Wheat ring', 'Clover field'), 'Clover field');
	ok('and the old name is gone', !layoutNamed(sb, 'Wheat ring') && !!layoutNamed(sb, 'Clover field'));
	eq('renaming onto a taken name is suffixed', sb.mod.renameLayout('Wheat ring 2', 'Clover field'),
		'Clover field 2');
	eq('renaming a layout that does not exist does nothing', sb.mod.renameLayout('nope', 'x'), null);

	sb.mod.selectLayout('Clover field');
	ok('painting a tile writes through at once', sb.mod.paintTile(2, 3, 'clover'));
	eq('the stored grid holds it', layoutNamed(sb, 'Clover field').grid[3][2], 'clover');

	var copy = sb.mod.duplicateLayout('Clover field');
	eq('Duplicate names the copy with a suffix', copy, 'Clover field 3');
	eq('the copy has the same grid', JSON.stringify(layoutNamed(sb, copy).grid),
		JSON.stringify(layoutNamed(sb, 'Clover field').grid));
	sb.mod.selectLayout(copy);
	sb.mod.paintTile(2, 3, '');
	eq('and painting the copy leaves the original alone', layoutNamed(sb, 'Clover field').grid[3][2], 'clover');

	ok('Delete removes a layout', sb.mod.deleteLayout('Clover field 2'));
	ok('and it is gone', !layoutNamed(sb, 'Clover field 2'));
	ok('deleting a layout that does not exist is refused', !sb.mod.deleteLayout('Clover field 2'));
	eq('three layouts left', sb.mod.getLayouts().length, 3);
})();

(function () {
	// Painting: the brush, the eraser, and what the editor refuses.
	var sb = library(82, ['bakerWheat']);
	sb.mod.createLayout('Paint');
	sb.mod.setBrush('bakerWheat');
	sb.mod.paintTile(0, 0);
	eq('a click paints with the selected brush', layoutNamed(sb, 'Paint').grid[0][0], 'bakerWheat');
	sb.mod.setBrush('');
	sb.mod.paintTile(0, 0);
	eq('the empty brush erases', layoutNamed(sb, 'Paint').grid[0][0], '');
	ok('a species not yet unlocked can still be drawn', sb.mod.paintTile(1, 1, 'shimmerlily'));
	ok('a key the game does not know is refused', !sb.mod.paintTile(1, 2, 'notAPlant'));
	ok('a seed that cannot be planted is refused', !sb.mod.paintTile(1, 2, 'queenbeetLump'));
	eq('and neither was stored', layoutNamed(sb, 'Paint').grid[2][1], '');

	var small = fresh({seed: 83, level: 1, cookies: 1e30, cookiesPs: 1});
	small.mod.createLayout('Small');
	var locked = null;
	for (var y = 0; y < 6 && !locked; y++) for (var x = 0; x < 6; x++) {
		if (!small.M.isTileUnlocked(x, y)) { locked = [x, y]; break; }
	}
	ok('a small plot has locked tiles', !!locked);
	ok('a locked plot tile cannot be painted', !small.mod.paintTile(locked[0], locked[1], 'bakerWheat'));
})();

(function () {
	// Save and load keep the library exactly, and old saves still load.
	var sb = library(84, ['bakerWheat', 'clover']);
	sb.mod.createLayout('One');
	sb.mod.paintTile(0, 0, 'bakerWheat');
	sb.mod.paintTile(5, 5, 'clover');
	sb.mod.createLayout('Two');
	sb.mod.paintTile(3, 2, 'shimmerlily');
	var before = JSON.stringify(sb.mod.getLayouts());
	var str = sb.mod.save();

	var sb2 = library(85);
	sb2.mod.load(str);
	eq('layouts survive a save and reload byte for byte', JSON.stringify(sb2.mod.getLayouts()), before);

	var sb3 = library(86);
	sb3.mod.load(JSON.stringify({v: 1, S: {mode: 'boost'}}));
	eq('a save from before layouts loads with none', sb3.mod.getLayouts().length, 0);
	eq('and its settings still load', sb3.mod.getSettings().mode, 'boost');

	var sb4 = library(87);
	var threw = false;
	try {
		sb4.mod.load(JSON.stringify({v: 1, S: {layouts: 'garbage'}}));
		sb4.mod.load(JSON.stringify({v: 1, S: {layouts: [
			{name: 'Good', grid: JSON.parse(JSON.stringify(sb.mod.getLayouts()[0].grid))},
			{name: 'Short', grid: [['']]},
			{name: 42, grid: []},
			null
		]}}));
	} catch (e) { threw = true; }
	ok('a malformed layouts entry does not throw', !threw);
	eq('and only the well-formed layout is kept', sb4.mod.getLayouts().map(function (l) { return l.name; }).join(','),
		'Good');
})();

(function () {
	// Which tab is open survives a reload, and the Layouts tab draws its editor.
	var sb = library(88, ['bakerWheat']);
	eq('the panel opens on the assistant', sb.mod.getSettings().tab, 'assistant');
	sb.mod.setTab('layouts');
	sb.mod.setTab('bogus');
	eq('an unknown tab is ignored', sb.mod.getSettings().tab, 'layouts');
	var sb2 = library(89);
	sb2.mod.load(sb.mod.save());
	eq('the open tab survives a save and reload', sb2.mod.getSettings().tab, 'layouts');
	sb2.mod.setTab('settings');
	eq('Settings is a tab like Layouts', sb2.mod.getSettings().tab, 'settings');
	var sb2b = library(89);
	sb2b.mod.load(sb2.mod.save());
	eq('and it survives a save and reload too', sb2b.mod.getSettings().tab, 'settings');

	var errors = [];
	var realError = console.error;
	console.error = function () { errors.push(Array.prototype.join.call(arguments, ' ')); };
	try {
		sb.mod.createLayout('Shown');
		sb.mod.paintTile(0, 0, 'bakerWheat');
		sb.mod.paintTile(1, 0, 'shimmerlily');
		sb.step();
	} finally {
		console.error = realError;
	}
	eq('the Layouts tab renders without error', errors.join(' | '), '');
	var panel = sb.dom.findCreated('grandpasGreenhousePanel').innerHTML;
	// One tab bar: the six modes, Unlocks last and closing the mode strip, then
	// Layouts and Settings set apart; no Assistant or Custom tab.
	ok('the title row carries the mode tabs, then Layouts and Settings, in one bar',
		/class="ggTabs">(<div class="ggBtn ggTab" data-act="mode"[^>]*>[^<]+<\/div>){5}<div class="ggBtn ggTab ggTabEnd" data-act="mode" data-mode="unlocks"[^>]*>Unlocks<\/div><div class="ggBtn ggTab ggTabApart" data-act="tab" data-tab="layouts"[^>]*>Layouts<\/div><div class="ggBtn ggTab" data-act="tab" data-tab="settings"[^>]*>Settings<\/div><\/div>/.test(panel));
	ok('there is no Custom tab any more', panel.indexOf('ggMode-custom') < 0 && panel.indexOf('>Custom<') < 0 &&
		panel.indexOf('data-act="useLayout"') < 0);
	ok('and no Re-plan button in the title row', panel.indexOf('data-act="replan"') < 0);
	ok('and no separate Assistant tab', panel.indexOf('>Assistant</div>') < 0 && panel.indexOf('ggTab-assistant') < 0);
	ok('the Layouts tab is lit while it is open', /ggOn/.test(sb.dom.get('ggTab-layouts').className));
	var cur = sb.dom.get('ggMode-' + sb.mod.getSettings().mode).className;
	ok('and the current mode keeps only its pip', /ggCur/.test(cur) && !/ggOn/.test(cur), cur);
	eq('the layouts tab is shown', sb.dom.get('ggTabLayouts').style.display, '');
	eq('and the assistant tab hidden', sb.dom.get('ggTabAssistant').style.display, 'none');

	var grid = sb.dom.get('ggEditGrid').innerHTML;
	eq('the editor draws all 36 tiles', grid.split('ggCell').length - 1, 36);
	var open = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (sb.M.isTileUnlocked(x, y)) open++;
	eq('every unlocked tile takes a click', (grid.match(/data-act="paint"/g) || []).length, open);

	var palette = sb.dom.get('ggPalette').innerHTML;
	var plantable = 0;
	for (var k in sb.M.plants) if (sb.M.plants[k].plantable) plantable++;
	eq('the palette offers every plantable species plus the eraser',
		(palette.match(/data-act="brush"/g) || []).length, plantable + 1);
	ok('species not yet unlocked are marked', /not unlocked yet/.test(palette));
	ok('the library lists the layout', sb.dom.get('ggLibrary').innerHTML.indexOf('Shown') >= 0);

	sb.mod.setTab('assistant');
	sb.step();
	eq('switching back shows the assistant', sb.dom.get('ggTabAssistant').style.display, '');
	eq('and hides the layouts', sb.dom.get('ggTabLayouts').style.display, 'none');
})();

(function () {
	// The one tab bar, driven through the panel's own click and hover
	// handlers: a mode tab opens the assistant and sets the mode, Layouts
	// only switches the view, and hover text goes to the game's tooltip.
	var sb = library(94, ['bakerWheat']);
	sb.step();
	var panel = sb.dom.findCreated('grandpasGreenhousePanel');
	function fire(type, attrs) {
		var el = {
			isConnected: true,
			getAttribute: function (k) { return attrs.hasOwnProperty(k) ? attrs[k] : null; },
			contains: function () { return false; }
		};
		var ev = {target: {closest: function () { return el; }}, relatedTarget: null};
		(panel.listeners[type] || []).forEach(function (f) { f(ev); });
		return el;
	}

	sb.mod.setMode('tend');
	sb.mod.setTab('layouts');
	fire('click', {'data-act': 'mode', 'data-mode': 'breed'});
	eq('a mode tab opens the assistant', sb.mod.getSettings().tab, 'assistant');
	eq('and sets its mode', sb.mod.getSettings().mode, 'breed');
	ok('its tab is the lit one', /ggOn/.test(sb.dom.get('ggMode-breed').className));
	ok('and Layouts is not', !/ggOn/.test(sb.dom.get('ggTab-layouts').className));

	fire('click', {'data-act': 'tab', 'data-tab': 'layouts'});
	eq('Layouts switches the view', sb.mod.getSettings().tab, 'layouts');
	eq('and leaves the mode alone', sb.mod.getSettings().mode, 'breed');

	fire('click', {'data-act': 'tab', 'data-tab': 'settings'});
	eq('Settings switches the view', sb.mod.getSettings().tab, 'settings');
	eq('and leaves the mode alone too', sb.mod.getSettings().mode, 'breed');
	ok('its tab is the lit one', /ggOn/.test(sb.dom.get('ggTab-settings').className));
	var pip = sb.dom.get('ggMode-breed').className;
	ok('while the mode keeps only its pip', /ggCur/.test(pip) && !/ggOn/.test(pip), pip);
	eq('the settings page is shown', sb.dom.get('ggTabSettings').style.display, '');
	ok('and both other views hidden', sb.dom.get('ggTabAssistant').style.display === 'none' &&
		sb.dom.get('ggTabLayouts').style.display === 'none');

	// The harness has no Game.tooltip, which must simply mean no tooltip.
	var threw = null;
	try { fire('mouseover', {'data-help': 'progress'}); fire('mouseout', {}); } catch (e) { threw = e; }
	ok('hovering without the game\'s tooltip is harmless', !threw, threw && threw.message);

	var tt = {on: 0, shouldHide: 1, dynamic: 0, from: null, text: null, origin: '',
		draw: function (from, text, origin) {
			this.from = from; this.text = text; this.origin = origin; this.on = 1; this.shouldHide = 0;
		}};
	sb.Game.tooltip = tt;
	var hovered = fire('mouseover', {'data-help': 'progress'});
	eq('hovering draws the game\'s tooltip for the element', tt.from, hovered);
	eq('placed the way the garden places its own', tt.origin, 'this');
	eq('as a dynamic tooltip', tt.dynamic, 1);
	var shown = typeof tt.text === 'function' ? unescape(tt.text()) : '';
	ok('showing the HELP text', shown.indexOf(sb.mod.getHelp('progress')) >= 0, shown);
	fire('mouseout', {});
	eq('leaving it hides the tooltip', tt.shouldHide, 1);

	fire('mouseover', {'data-tip': '12.5% from A & B'});
	shown = unescape(tt.text());
	ok('literal hover text survives the game\'s unescape', shown.indexOf('12.5% from A &amp; B') >= 0, shown);
	sb.Game.tooltip = undefined;
})();

(function () {
	// Export and import as JSON text.
	var sb = library(90, ['bakerWheat']);
	sb.mod.createLayout('Wheat');
	sb.mod.paintTile(0, 0, 'bakerWheat');
	sb.mod.paintTile(2, 2, 'bakerWheat');
	var text = sb.mod.exportLayouts();
	var parsed = null;
	try { parsed = JSON.parse(text); } catch (e) { /* checked below */ }
	ok('export is a JSON array', Array.isArray(parsed));
	eq('of every layout', JSON.stringify(parsed), JSON.stringify(sb.mod.getLayouts()));

	var sb2 = library(91);
	var res = sb2.mod.importLayouts(text);
	ok('a valid export imports', res && res.ok, JSON.stringify(res));
	eq('and reproduces the layouts', JSON.stringify(sb2.mod.getLayouts()), JSON.stringify(sb.mod.getLayouts()));

	res = sb2.mod.importLayouts(text);
	ok('importing it again still works', res && res.ok, JSON.stringify(res));
	eq('with the colliding name suffixed', sb2.mod.getLayouts()[1].name, 'Wheat 2');

	var single = JSON.stringify({name: 'Solo', grid: sb.mod.getLayouts()[0].grid});
	res = sb2.mod.importLayouts(single);
	ok('a single layout object imports too', res && res.ok && !!layoutNamed(sb2, 'Solo'), JSON.stringify(res));

	var count = sb2.mod.getLayouts().length;
	var good = sb.mod.getLayouts()[0].grid;
	function rejects(what, input) {
		var r = sb2.mod.importLayouts(input);
		ok(what + ' is rejected', r && r.ok === false && typeof r.msg === 'string' && r.msg.length > 0,
			JSON.stringify(r));
	}
	rejects('malformed JSON', '{not json');
	rejects('a bare number', '42');
	rejects('null', 'null');
	rejects('a grid with five rows', JSON.stringify({name: 'x', grid: good.slice(0, 5)}));
	var wide = JSON.parse(JSON.stringify(good)); wide[0].push('');
	rejects('a row of seven', JSON.stringify({name: 'x', grid: wide}));
	var num = JSON.parse(JSON.stringify(good)); num[1][1] = 3;
	rejects('a tile that is not a string', JSON.stringify({name: 'x', grid: num}));
	var unknown = JSON.parse(JSON.stringify(good)); unknown[4][4] = 'notAPlant';
	rejects('an unknown species', JSON.stringify({name: 'x', grid: unknown}));
	var msg = sb2.mod.importLayouts(JSON.stringify({name: 'x', grid: unknown})).msg;
	ok('and the message names it', /notAPlant/.test(msg), msg);
	rejects('an array with one bad layout among good ones',
		JSON.stringify([{name: 'Fine', grid: good}, {name: 'Bad', grid: unknown}]));
	eq('and nothing from a rejected import was applied', sb2.mod.getLayouts().length, count);
	ok('not even the good half', !layoutNamed(sb2, 'Fine'));
})();

(function () {
	// A drawing with no recipe is kept, not planted: there is no mode that
	// plants it, and the library offers nothing that would.
	var sb = library(92, ['bakerWheat', 'clover']);
	sb.mod.createLayout('Stripes');
	for (var x = 0; x < 6; x++) {
		sb.mod.paintTile(x, 0, 'bakerWheat');
		sb.mod.paintTile(x, 2, 'clover');
	}
	eq('there is no API to activate a layout', typeof sb.mod.activateLayout, 'undefined');
	sb.mod.setMode('off');
	sb.mod.runStepNow();
	var planted = 0;
	for (var y = 0; y < 6; y++) for (var x2 = 0; x2 < 6; x2++) if (plotKey(sb, x2, y)) planted++;
	eq('in Off the drawing is not planted', planted, 0);
	sb.mod.setTab('layouts');
	sb.mod.selectLayout('Stripes');
	sb.step();
	var acts = sb.dom.get('ggLibActions').innerHTML;
	ok('the library offers no Activate for it', acts.indexOf('data-act="activate"') < 0 && acts.indexOf('Activate') < 0, acts);
	ok('nor Use for breeding, as it has no recipe', acts.indexOf('data-act="useBreed"') < 0, acts);
	ok('but still Rename, Duplicate and Delete',
		['libRename', 'libDup', 'libDelete'].every(function (a) { return acts.indexOf('data-act="' + a + '"') >= 0; }), acts);
	ok('and no row is tagged as planted', sb.dom.get('ggLibrary').innerHTML.indexOf('ggTag') < 0);
})();

(function () {
	// A save from up to 1.3 in Custom mode loads as Off, and its active-layout
	// name is dropped.
	var sb = library(96, ['bakerWheat']);
	var threw = false;
	try {
		sb.mod.load(JSON.stringify({v: 2, S: {mode: 'custom', layout: 'Gone', tab: 'layouts', layouts: [
			{name: 'Gone', grid: [['bakerWheat', '', '', '', '', ''], ['', '', '', '', '', ''], ['', '', '', '', '', ''],
				['', '', '', '', '', ''], ['', '', '', '', '', ''], ['', '', '', '', '', '']]}]}}));
		sb.mod.replan();
		sb.step();
		sb.step();
	} catch (e) { threw = true; }
	ok('a save in Custom mode does not throw', !threw);
	eq('and loads as Off', sb.mod.getSettings().mode, 'off');
	eq('with no plan', sb.mod.getPlan(), null);
	eq('and nothing planted from its layout', plotKey(sb, 0, 0), '');
	ok('the layout itself is kept as a drawing', !!layoutNamed(sb, 'Gone'));
	eq('the rest of the save still loads', sb.mod.getSettings().tab, 'layouts');
	ok('the active-layout name is neither kept nor saved again',
		!('layout' in sb.mod.getSettings()) && !('layout' in JSON.parse(sb.mod.save()).S));
	var sb2 = library(97);
	sb2.mod.load(JSON.stringify({v: 2, S: {mode: 'nonsense'}}));
	eq('any other unknown mode loads as Off too', sb2.mod.getSettings().mode, 'off');
})();

/* ------------------------------------------------------------------ *
 * 12. Breed layouts customized per recipe
 *
 * A player who does not like the layout the assistant computes for a recipe
 * copies it into the library once, reshapes it there, and from then on the
 * assistant plants that drawing whenever it breeds with that same recipe on
 * that same plot. The link is the plan key; when the key moves on, the
 * computed layout comes back and the drawing stays in the library.
 * ------------------------------------------------------------------ */
console.log('\nper-recipe breed layouts');

/** A layout's grid with one tile changed, so an override is visibly not the computed one. */
function flipOneTile(sb, grid, recipe) {
	var g = JSON.parse(JSON.stringify(grid));
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (sb.M.isTileUnlocked(x, y) && !g[y][x]) { g[y][x] = recipe.parents[0].key; return {grid: g, x: x, y: y}; }
	}
	return null;
}

(function () {
	// Customize copies the computed grid into a linked layout.
	var sb = editable(101);
	var plan = sb.mod.getPlan();
	var computed = JSON.stringify(plan.grid), computedScore = plan.score, key = plan.key;
	var name = sb.mod.customizeCurrentPlan();
	eq('Customize names the copy after the target', name, 'Breeding Queenbeet');
	var lay = layoutNamed(sb, name);
	ok('and adds it to the library', !!lay);
	eq('with the plan key as its recipe', lay && lay.recipe, key);
	eq('holding the computed grid', lay && JSON.stringify(lay.grid), computed);
	var now = sb.mod.getPlan();
	eq('the breed plan is now overridden by it', now.override, name);
	eq('with the same grid as before', JSON.stringify(now.grid), computed);
	near('and so the same score', now.score, computedScore, 1e-12);
	eq('still in Breed', sb.mod.getSettings().mode, 'breed');
	sb.mod.setTab('layouts');
	sb.step();
	ok('and opens it in the editor', sb.dom.get('ggEditTitle').textContent.indexOf(name) >= 0,
		sb.dom.get('ggEditTitle').textContent);

	// Nothing to customize outside a real recipe plan.
	var sb3 = library(103);
	sb3.mod.setMode('tend');
	sb3.mod.replan();
	eq('Customize refuses when there is no breed plan', sb3.mod.customizeCurrentPlan(), null);
	eq('and adds nothing', sb3.mod.getLayouts().length, 0);
})();

(function () {
	// The override replaces the grid and is rescored; painting it is live.
	var sb = editable(104);
	var plan = sb.mod.getPlan();
	var computedScore = plan.score, computed = JSON.stringify(plan.grid);
	var name = sb.mod.customizeCurrentPlan();
	var f = flipOneTile(sb, plan.grid, plan.recipe);
	sb.mod.selectLayout(name);
	ok('painting the linked layout is accepted', sb.mod.paintTile(f.x, f.y, f.grid[f.y][f.x]));
	var live = sb.mod.getPlan();
	eq('and reaches the live breed plan at once', live.grid[f.y][f.x], f.grid[f.y][f.x]);
	ok('which is rescored (' + live.score + ' vs ' + computedScore + ')', live.score !== computedScore);

	var rebuilt = sb.mod.replan();
	eq('a rebuilt plan uses the layout\'s grid', JSON.stringify(rebuilt.grid), JSON.stringify(f.grid));
	near('keeps the computed score as origScore', rebuilt.origScore, computedScore, 1e-12);
	eq('and the computed grid as origGrid', JSON.stringify(rebuilt.origGrid), computed);
	near('and scores the override the same way the click did', rebuilt.score, live.score, 1e-12);
	eq('the override is named on the plan', rebuilt.override, name);

	// The panel says so.
	sb.step();
	ok('the status line compares the override with the assistant',
		/vs the assistant/.test(sb.dom.get('ggStatus').innerHTML), sb.dom.get('ggStatus').innerHTML);
	ok('the recipe line names the layout in use', sb.dom.get('ggRecipe').textContent.indexOf(name) >= 0,
		sb.dom.get('ggRecipe').textContent);
	ok('the assistant preview takes no clicks while overridden either',
		sb.dom.get('ggGrid').innerHTML.indexOf('data-act=') < 0);

	sb.mod.setTab('layouts');
	sb.step();
	var libHtml = sb.dom.get('ggLibrary').innerHTML;
	ok('the library badges the linked layout with the target', libHtml.indexOf('Queenbeet') >= 0, libHtml);
	// Per-layout actions live in one row for the selected layout, not in the list.
	var actHtml = sb.dom.get('ggLibActions').innerHTML;
	ok('and offers Stop using', actHtml.indexOf('data-act="stopUse"') >= 0, actHtml);
	ok('rather than Use for breeding', actHtml.indexOf('data-act="useBreed"') < 0, actHtml);
	ok('the Layouts tab shows the assistant\'s layout', sb.dom.get('ggCustRow').style.display !== 'none');
	ok('and draws its preview', sb.dom.get('ggCustGrid').innerHTML.indexOf('ggCell') >= 0);

	// A plant the game would not sow is blanked rather than planted.
	var sb2 = editable(105);
	var n2 = sb2.mod.customizeCurrentPlan();
	layoutNamed(sb2, n2).grid[0][0] = 'queenbeetLump';
	eq('an unsowable key in the layout is left empty', sb2.mod.replan().grid[0][0], '');
})();

(function () {
	// Stop using and delete both hand the layout back to the assistant.
	var sb = editable(107);
	var plan = sb.mod.getPlan();
	var computed = JSON.stringify(plan.grid), computedScore = plan.score;
	var name = sb.mod.customizeCurrentPlan();
	var f = flipOneTile(sb, plan.grid, plan.recipe);
	sb.mod.selectLayout(name);
	sb.mod.paintTile(f.x, f.y, f.grid[f.y][f.x]);
	ok('the override is in force', sb.mod.getPlan().override === name);

	var recipeKey = layoutNamed(sb, name).recipe;
	ok('Stop using succeeds', sb.mod.stopUsing(name));
	ok('the layout is no longer in use', !layoutNamed(sb, name).use);
	eq('but keeps its recipe, so the badge stays', layoutNamed(sb, name).recipe, recipeKey);
	ok('and stays in the library', !!layoutNamed(sb, name));
	var back = sb.mod.getPlan();
	ok('the plan is no longer overridden', !back.override);
	eq('the computed grid is back', JSON.stringify(back.grid), computed);
	near('with its score', back.score, computedScore, 1e-12);
	ok('stopping a layout not in use is refused', !sb.mod.stopUsing(name));
	ok('Use for breeding puts it back', sb.mod.useForBreeding(name) && sb.mod.getPlan().override === name);
	sb.mod.createLayout('Plain');
	ok('a layout with no recipe cannot be used for breeding', !sb.mod.useForBreeding('Plain'));
	ok('and gets no flag', !layoutNamed(sb, 'Plain').use);

	var sb2 = editable(108);
	var p2 = sb2.mod.getPlan();
	var computed2 = JSON.stringify(p2.grid);
	var n2 = sb2.mod.customizeCurrentPlan();
	var f2 = flipOneTile(sb2, p2.grid, p2.recipe);
	sb2.mod.selectLayout(n2);
	sb2.mod.paintTile(f2.x, f2.y, f2.grid[f2.y][f2.x]);
	ok('Delete removes the linked layout', sb2.mod.deleteLayout(n2));
	var back2 = sb2.mod.getPlan();
	ok('and the plan is no longer overridden', !!back2 && !back2.override);
	eq('the computed grid is back', JSON.stringify(back2.grid), computed2);
	eq('and Breed carries on', sb2.mod.getSettings().mode, 'breed');
})();

(function () {
	// A recipe key that does not match the plan - another seed, or the same
	// seed on a plot that has grown since - is not applied.
	var sb = editable(109);
	var plan = sb.mod.getPlan();
	var computed = JSON.stringify(plan.grid);
	var parts = plan.key.split(':');
	parts[parts.length - 1] = String(parseInt(parts[parts.length - 1], 10) - 1);
	var grown = parts.join(':');
	var f = flipOneTile(sb, plan.grid, plan.recipe);
	var res = sb.mod.importLayouts(JSON.stringify([
		{name: 'Smaller plot', grid: f.grid, recipe: grown, use: true},
		{name: 'Other seed', grid: f.grid, recipe: 'breed:shriekbulb:duketater:3:36', use: true}
	]));
	ok('linked layouts import', res.ok, JSON.stringify(res));
	var after = sb.mod.replan();
	ok('a non-matching recipe does not override', !after.override);
	eq('and the computed grid stands', JSON.stringify(after.grid), computed);
	eq('neither layout is pruned', sb.mod.getLayouts().length, 2);

	// The badge falls back to the raw key when the target is not a plant.
	sb.mod.importLayouts(JSON.stringify({name: 'Odd', grid: f.grid, recipe: 'breed:notAPlant:x:1'}));
	sb.mod.setTab('layouts');
	sb.step();
	ok('an unresolvable target shows the raw key',
		sb.dom.get('ggLibrary').innerHTML.indexOf('breed:notAPlant:x:1') >= 0);
	ok('a resolvable one shows the seed name', sb.dom.get('ggLibrary').innerHTML.indexOf('Shriekbulb') >= 0);
})();

(function () {
	// The recipe link survives save/load and export/import; linking is unique.
	var sb = editable(110);
	var key = sb.mod.getPlan().key;
	var name = sb.mod.customizeCurrentPlan();
	sb.mod.createLayout('Free');
	var before = JSON.stringify(sb.mod.getLayouts());
	var str = sb.mod.save();

	var sb2 = library(111, QUEENBEET_PARENTS);
	sb2.mod.load(str);
	eq('the recipe survives a save and reload', JSON.stringify(sb2.mod.getLayouts()), before);
	eq('and a free layout still has none', layoutNamed(sb2, 'Free').recipe, undefined);
	var o = sb2.mod.replan();
	eq('and overrides the reloaded breed plan', o && o.override, name);

	var sb3 = library(112);
	sb3.mod.load(JSON.stringify({v: 1, S: {layouts: [
		{name: 'Bad link', grid: layoutNamed(sb, name).grid, recipe: 42}
	]}}));
	eq('a save with a non-text recipe keeps the layout', sb3.mod.getLayouts().length, 1);
	eq('but drops the link', sb3.mod.getLayouts()[0].recipe, undefined);

	// A save from before the flag: in 1.5 a recipe was always in use, so the
	// player's customized layout must still be planted after the update.
	var sb5 = library(114, QUEENBEET_PARENTS);
	sb5.mod.load(JSON.stringify({v: 1, S: {mode: 'breed', target: 'queenbeet', layouts: [
		{name: 'Old custom', grid: layoutNamed(sb, name).grid, recipe: key}
	]}}));
	eq('a 1.5 save with a recipe loads it in use', layoutNamed(sb5, 'Old custom').use, true);
	var o5 = sb5.mod.replan();
	eq('and it still overrides the breed plan', o5 && o5.override, 'Old custom');
	var sb6 = library(115);
	sb6.mod.load(JSON.stringify({v: 2, S: {layouts: [
		{name: 'Kept', grid: layoutNamed(sb, name).grid, recipe: key},
		{name: 'Junk flag', grid: layoutNamed(sb, name).grid, recipe: key, use: 'yes'}
	]}}));
	ok('a current save without the flag loads it off', !layoutNamed(sb6, 'Kept').use);
	ok('and a flag that is not a boolean is dropped', !layoutNamed(sb6, 'Junk flag').use);
	eq('without losing the layout', sb6.mod.getLayouts().length, 2);

	var text = sb.mod.exportLayouts();
	ok('export carries the recipe', JSON.parse(text)[0].recipe === key);
	eq('and the in-use flag', JSON.parse(text)[0].use, true);
	ok('a layout not in use exports without one', !('use' in JSON.parse(text)[1]));
	var sb4 = library(113, QUEENBEET_PARENTS);
	var res = sb4.mod.importLayouts(text);
	ok('and import accepts it', res.ok, JSON.stringify(res));
	eq('round trip is exact', JSON.stringify(sb4.mod.getLayouts()), before);

	var grid = layoutNamed(sb, name).grid;
	var bad = sb4.mod.importLayouts(JSON.stringify({name: 'x', grid: grid, recipe: 7}));
	ok('a non-text recipe is rejected on import', bad.ok === false, JSON.stringify(bad));
	ok('with a message that says so', /recipe/.test(bad.msg), bad.msg);
	var n4 = sb4.mod.getLayouts().length;
	var badUse = sb4.mod.importLayouts(JSON.stringify({name: 'x', grid: grid, recipe: key, use: 'yes'}));
	ok('a non-boolean in-use flag is rejected on import', badUse.ok === false, JSON.stringify(badUse));
	ok('with a message that says so', /use/.test(badUse.msg), badUse.msg);
	eq('and nothing was added', sb4.mod.getLayouts().length, n4);

	// Duplicating a layout in use keeps what it was made for, not the use.
	var dup = sb.mod.duplicateLayout(name);
	eq('a duplicate keeps the recipe', layoutNamed(sb, dup).recipe, key);
	ok('but is not in use', !layoutNamed(sb, dup).use);
	eq('the original stays in use', layoutNamed(sb, name).use, true);

	// Using a recipe's layout takes the use away from whoever held it before.
	var second = sb.mod.customizeCurrentPlan();
	ok('a second Customize makes a new layout', second !== name, second);
	eq('which is in use', layoutNamed(sb, second).use, true);
	ok('and the first is not', !layoutNamed(sb, name).use);
	eq('though it keeps its recipe', layoutNamed(sb, name).recipe, key);
	eq('the plan follows the new holder', sb.mod.getPlan().override, second);

	sb.mod.importLayouts(JSON.stringify({name: 'Imported quiet', grid: grid, recipe: key}));
	ok('an import with a recipe but no flag does not take over', !layoutNamed(sb, 'Imported quiet').use);
	eq('the plan keeps its holder', sb.mod.getPlan().override, second);
	sb.mod.importLayouts(JSON.stringify({name: 'Imported link', grid: grid, recipe: key, use: true}));
	eq('an import in use takes the recipe', layoutNamed(sb, 'Imported link').use, true);
	ok('from the previous holder', !layoutNamed(sb, second).use);
	eq('and the plan follows it', sb.mod.getPlan().override, 'Imported link');
	var holders = sb.mod.getLayouts().filter(function (l) { return l.recipe === key && l.use; }).length;
	eq('exactly one layout is in use for the recipe', holders, 1);
})();

/* ------------------------------------------------------------------ *
 * 13. Breeding layouts loaded by seed
 *
 * loadBreedLayout opens a seed's breeding layout as a stored layout - the
 * one already in the library, or the assistant's own layout for it, computed
 * on the spot and saved. It is what turns a library default into a layout of
 * the player's own (section 14). Loading is only for looking and reshaping:
 * the assistant keeps planting its own layout until Use for breeding.
 * ------------------------------------------------------------------ */
console.log('\nbreeding layouts loaded by seed');

function filledTiles(grid) {
	var n = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (grid[y][x]) n++;
	return n;
}

(function () {
	// Loading computes the assistant's layout, saves it, and opens it.
	var sb = library(131, QUEENBEET_PARENTS);
	var name = sb.mod.loadBreedLayout('queenbeet');
	eq('loading names the layout after the seed', name, 'Breeding Queenbeet');
	var lay = layoutNamed(sb, name);
	ok('and adds it to the library', !!lay);
	ok('with a computed grid (' + (lay ? filledTiles(lay.grid) : 0) + ' tiles)', !!lay && filledTiles(lay.grid) > 0);
	ok('made for the queenbeet recipe', !!lay && /^breed:queenbeet:/.test(lay.recipe), lay && lay.recipe);
	ok('but not in use', !!lay && !lay.use);
	sb.mod.setTab('layouts');
	sb.step();
	ok('it opens in the editor', sb.dom.get('ggEditTitle').textContent.indexOf(name) >= 0,
		sb.dom.get('ggEditTitle').textContent);

	var count = sb.mod.getLayouts().length;
	sb.mod.createLayout('Elsewhere');
	eq('loading it again reuses the layout', sb.mod.loadBreedLayout('queenbeet'), name);
	eq('without a duplicate', sb.mod.getLayouts().length, count + 1);
	sb.step();
	ok('and opens it again', sb.dom.get('ggEditTitle').textContent.indexOf(name) >= 0);

	// The key is the one the assistant builds when it breeds the seed itself,
	// and the grid is the one its own climb finds.
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	var plan = sb.mod.replan();
	eq('the recipe key equals the assistant\'s plan key', lay.recipe, plan.key);
	eq('the grid equals the assistant\'s own', JSON.stringify(lay.grid), JSON.stringify(plan.origGrid || plan.grid));

	eq('an unknown seed loads nothing', sb.mod.loadBreedLayout('notAPlant'), null);
	eq('and adds nothing', sb.mod.getLayouts().length, count + 1);
})();

(function () {
	// Loading never touches the live plan; Use for breeding does.
	var sb = editable(132);
	var plan = sb.mod.getPlan();
	var computed = JSON.stringify(plan.grid), computedScore = plan.score;
	var name = sb.mod.loadBreedLayout('queenbeet');
	var lay = layoutNamed(sb, name);
	eq('the loaded layout has the live plan\'s key', lay.recipe, plan.key);
	ok('the plan is not overridden by loading', !sb.mod.getPlan().override);
	var f = flipOneTile(sb, lay.grid, plan.recipe);
	sb.mod.selectLayout(name);
	sb.mod.paintTile(f.x, f.y, f.grid[f.y][f.x]);
	eq('painting it leaves the live plan alone', JSON.stringify(sb.mod.getPlan().grid), computed);
	eq('even after a re-plan', JSON.stringify(sb.mod.replan().grid), computed);

	ok('Use for breeding succeeds', sb.mod.useForBreeding(name));
	var now = sb.mod.getPlan();
	eq('and the plan is overridden by it', now.override, name);
	eq('with the drawn grid', JSON.stringify(now.grid), JSON.stringify(f.grid));
	ok('rescored (' + now.score + ' vs ' + computedScore + ')', now.score !== computedScore);
	sb.mod.setTab('layouts');
	sb.step();
	ok('the library offers Stop using for it', sb.dom.get('ggLibActions').innerHTML.indexOf('data-act="stopUse"') >= 0);

	ok('Stop using succeeds', sb.mod.stopUsing(name));
	var back = sb.mod.getPlan();
	ok('the plan is the assistant\'s again', !back.override);
	eq('with the computed grid', JSON.stringify(back.grid), computed);
	eq('and the layout keeps its recipe', layoutNamed(sb, name).recipe, plan.key);
	sb.step();
	ok('the library offers Use for breeding again', sb.dom.get('ggLibActions').innerHTML.indexOf('data-act="useBreed"') >= 0);

	// One layout in use per recipe.
	var copy = sb.mod.duplicateLayout(name);
	sb.mod.useForBreeding(name);
	sb.mod.useForBreeding(copy);
	ok('using the copy stops the original', !layoutNamed(sb, name).use);
	eq('the copy is in use', layoutNamed(sb, copy).use, true);
	eq('and the plan follows it', sb.mod.getPlan().override, copy);
	eq('loading the seed opens the layout in use', sb.mod.loadBreedLayout('queenbeet'), copy);

	// The flag survives a save and reload.
	var sb2 = library(133, QUEENBEET_PARENTS);
	sb2.mod.load(sb.mod.save());
	eq('the in-use flag survives a reload', layoutNamed(sb2, copy).use, true);
	ok('and the other layout stays off', !layoutNamed(sb2, name).use);
})();

(function () {
	// A seed already banked still loads, so it can be bred again.
	var sb = library(134, ['bakerWheat', 'thumbcorn']);
	var name = sb.mod.loadBreedLayout('thumbcorn');
	eq('a banked seed loads a layout', name, 'Breeding Thumbcorn');
	var lay = layoutNamed(sb, name);
	ok('with a computed grid', !!lay && filledTiles(lay.grid) > 0);
	ok('bred from its parents, not from itself', !!lay && JSON.stringify(lay.grid).indexOf('thumbcorn') < 0,
		lay && JSON.stringify(lay.grid));
	ok('keyed to thumbcorn', !!lay && /^breed:thumbcorn:/.test(lay.recipe));

	var lump = sb.mod.loadBreedLayout('queenbeetLump');
	ok('a seed whose parents are not unlocked still loads (' + lump + ')', lump === 'Breeding Juicy queenbeet',
		String(lump));
})();

/* ------------------------------------------------------------------ *
 * 14. Every breeding layout in the library by default
 *
 * The library lists, after the player's own layouts, one "Breeding <Seed>"
 * entry per seed with a recipe. Those are not stored: their grid is the
 * assistant's layout for the current plot, worked out only when one is
 * opened, and kept out of the save and the export. The first change to one -
 * a paint stroke, Rename, Duplicate, Use for breeding - turns it
 * into a stored layout, which then stands in its place. Deleting that brings
 * the default back.
 * ------------------------------------------------------------------ */
console.log('\nbreeding layouts in the library by default');

function virtuals(sb) {
	return sb.mod.getLibrary().filter(function (e) { return e.virtual; });
}

function virtualFor(sb, seed) {
	var v = virtuals(sb);
	for (var i = 0; i < v.length; i++) if (v[i].seed === seed) return v[i];
	return null;
}

/** Fires one of the panel's own handlers with a hand-made element, as a click would. */
function firePanel(sb, type, attrs) {
	var panel = sb.dom.findCreated('grandpasGreenhousePanel');
	var el = {
		isConnected: true,
		getAttribute: function (k) { return attrs.hasOwnProperty(k) ? attrs[k] : null; },
		contains: function () { return false; }
	};
	var ev = {target: {closest: function () { return el; }}, relatedTarget: null};
	(panel.listeners[type] || []).forEach(function (f) { f(ev); });
}

(function () {
	// Listed for every breedable seed, in game order, without computing any.
	var sb = library(140, QUEENBEET_PARENTS);
	sb.mod.setTab('layouts');
	sb.step();
	var recipes = sb.mod.getRecipes(), order = [], without = [];
	for (var i = 0; i < sb.M.plantsById.length; i++) {
		var p = sb.M.plantsById[i];
		((recipes[p.key] || []).length ? order : without).push(p);
	}
	var v = virtuals(sb);
	eq('one default per seed with a recipe', v.length, order.length);
	eq('named Breeding <Seed>, in the game\'s order', v.map(function (e) { return e.name; }).join('|'),
		order.map(function (p) { return 'Breeding ' + p.name; }).join('|'));
	ok('each knows its seed', v.every(function (e, j) { return e.seed === order[j].key; }));
	ok('and its plan key', v.every(function (e) { return /^breed:/.test(e.recipe); }));
	eq('none of them is stored', sb.mod.getLayouts().length, 0);
	eq('opening the tab computes no grid', sb.mod.cachedDefaults(), 0);

	var html = sb.dom.get('ggLibrary').innerHTML;
	eq('the list draws a row per default', (html.match(/data-act="libSel" data-seed="/g) || []).length, order.length);
	ok('a basic cross is listed (thumbcorn)', html.indexOf('data-seed="thumbcorn"') >= 0);
	ok('a late-game seed is listed (everdaisy)', html.indexOf('data-seed="everdaisy"') >= 0);
	ok('a banked seed is listed (bakerWheat)', html.indexOf('data-seed="bakerWheat"') >= 0);
	for (var w = 0; w < without.length; w++) {
		ok(without[w].key + ' has no recipe and no default', html.indexOf('data-seed="' + without[w].key + '"') < 0);
	}
	ok('with the seed as its badge', html.indexOf('>[Everdaisy]</span>') >= 0);
	ok('the empty-library hint is gone', html.indexOf('none yet') < 0);

	// The seed row the defaults replace is gone, markup and help both.
	var panel = sb.dom.findCreated('grandpasGreenhousePanel').innerHTML;
	ok('there is no Breeding layout row any more', panel.indexOf('Breeding layout:') < 0 &&
		panel.indexOf('ggBreedPicker') < 0);
	eq('nor its help text', sb.mod.getHelp('breedPicker'), '');
	ok('the palette is still labelled Brush', panel.indexOf('>Brush:</span>') >= 0);
	ok('and still there', (sb.dom.get('ggPalette').innerHTML.match(/data-act="brush"/g) || []).length > 1);

	// The player's own come first; nothing virtual reaches the save or export.
	sb.mod.createLayout('Mine');
	var lib = sb.mod.getLibrary();
	eq('a stored layout is listed first', lib[0].name, 'Mine');
	ok('as a stored one', !lib[0].virtual);
	ok('then the defaults', lib.slice(1).every(function (e) { return e.virtual; }) && lib.length === order.length + 1);
	sb.step();
	ok('in the drawn list too', sb.dom.get('ggLibrary').innerHTML.indexOf('>Mine</span>') <
		sb.dom.get('ggLibrary').innerHTML.indexOf('data-seed="'));
	eq('export holds only the stored layout', JSON.parse(sb.mod.exportLayouts()).length, 1);
	ok('and the save names no default', sb.mod.save().indexOf('Breeding ') < 0);
	var sb2 = library(141, QUEENBEET_PARENTS);
	sb2.mod.load(sb.mod.save());
	eq('after a reload only the stored layout is stored', sb2.mod.getLayouts().length, 1);
	eq('and the defaults are listed again', virtuals(sb2).length, order.length);
})();

(function () {
	// Selecting a default computes its grid once; painting it makes it stored.
	var sb = library(142, QUEENBEET_PARENTS);
	ok('a default can be selected by its name', sb.mod.selectLayout('Breeding Queenbeet'));
	var ed = sb.mod.getEditorLayout();
	ok('the editor holds the default', !!ed && ed.virtual === true && ed.name === 'Breeding Queenbeet');
	eq('computing its grid, and only its', sb.mod.cachedDefaults(), 1);
	sb.mod.getEditorLayout();
	eq('which is not computed again', sb.mod.cachedDefaults(), 1);
	eq('nothing was stored', sb.mod.getLayouts().length, 0);
	sb.mod.setTab('layouts');
	sb.step();
	ok('the editor names it', sb.dom.get('ggEditTitle').textContent.indexOf('Breeding Queenbeet') >= 0,
		sb.dom.get('ggEditTitle').textContent);
	ok('the list marks it selected', /ggSel[^>]*data-seed="queenbeet"/.test(sb.dom.get('ggLibrary').innerHTML));
	ok('its tiles take a click', sb.dom.get('ggEditGrid').innerHTML.indexOf('data-act="paint"') >= 0);
	var acts = sb.dom.get('ggLibActions').innerHTML;
	ok('it offers Use for breeding, Rename and Duplicate, and no Activate',
		['useBreed', 'libRename', 'libDup'].every(function (a) { return acts.indexOf('data-act="' + a + '"') >= 0; }) &&
			acts.indexOf('data-act="activate"') < 0,
		acts);
	ok('but nothing to delete', acts.indexOf('data-act="libDelete"') < 0);

	// The grid is the one the assistant breeds with itself.
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	var plan = sb.mod.replan();
	eq('its key is the assistant\'s plan key', virtualFor(sb, 'queenbeet').recipe, plan.key);
	eq('its grid is the assistant\'s own', JSON.stringify(ed.grid), JSON.stringify(plan.grid));

	// The first paint stroke keeps it.
	var f = flipOneTile(sb, ed.grid, plan.recipe);
	ok('painting it is accepted', sb.mod.paintTile(f.x, f.y, f.grid[f.y][f.x]));
	var lay = layoutNamed(sb, 'Breeding Queenbeet');
	ok('and stores it under the same name', !!lay && sb.mod.getLayouts().length === 1);
	eq('made for the plan key', lay && lay.recipe, plan.key);
	ok('but not in use', !!lay && !lay.use);
	eq('holding the computed grid plus the stroke', lay && JSON.stringify(lay.grid), JSON.stringify(f.grid));
	ok('the default gives way to it', !virtualFor(sb, 'queenbeet'));
	ok('and the editor now holds the stored one', sb.mod.getEditorLayout().virtual === false);
	ok('the live plan is not taken over', !sb.mod.getPlan().override);

	// Renamed, it still stands in for the default: the recipe says so.
	sb.mod.renameLayout('Breeding Queenbeet', 'My beets');
	ok('a renamed ex-default still hides the default', !virtualFor(sb, 'queenbeet'));

	// Deleting it loses nothing: the default is recomputed.
	ok('deleting the stored one works', sb.mod.deleteLayout('My beets'));
	ok('and the default is back', !!virtualFor(sb, 'queenbeet'));
	eq('with nothing stored', sb.mod.getLayouts().length, 0);

	// A stored layout of the same name hides the default as well.
	sb.mod.createLayout('Breeding Thumbcorn');
	ok('a stored namesake hides the default', !virtualFor(sb, 'thumbcorn'));
	// A layout for the same seed on a different plot size does not.
	var parts = plan.key.split(':');
	parts[parts.length - 1] = String(parseInt(parts[parts.length - 1], 10) - 1);
	sb.mod.importLayouts(JSON.stringify({name: 'Old plot', grid: f.grid, recipe: parts.join(':')}));
	ok('a layout made for a smaller plot does not', !!virtualFor(sb, 'queenbeet'));
})();

(function () {
	// A plot that grows moves the key, and the default follows it.
	var sb = library(143, QUEENBEET_PARENTS);
	sb.mod.selectLayout('Breeding Queenbeet');
	var before = sb.mod.getEditorLayout(), key = virtualFor(sb, 'queenbeet').recipe;
	var real = sb.M.isTileUnlocked;
	sb.M.isTileUnlocked = function (x, y) { return y < 5 && real.call(sb.M, x, y); };
	var after = sb.mod.getEditorLayout();
	ok('the key changes with the plot (' + virtualFor(sb, 'queenbeet').recipe + ')',
		virtualFor(sb, 'queenbeet').recipe !== key);
	ok('and the grid is worked out again for it', after.grid[5].every(function (c) { return c === ''; }) &&
		JSON.stringify(after.grid) !== JSON.stringify(before.grid));
	sb.M.isTileUnlocked = real;
})();

(function () {
	// The library's buttons on a default: each one makes it stored first.
	var sb = library(144, QUEENBEET_PARENTS);
	sb.mod.setTab('layouts');
	sb.step();

	firePanel(sb, 'click', {'data-act': 'libSel', 'data-seed': 'thumbcorn'});
	eq('clicking a default row opens it', sb.mod.getEditorLayout().name, 'Breeding Thumbcorn');
	ok('without storing it', sb.mod.getLayouts().length === 0);
	var modeBefore = sb.mod.getSettings().mode;
	firePanel(sb, 'click', {'data-act': 'activate', 'data-seed': 'thumbcorn'});
	ok('a stray Activate click stores nothing', !layoutNamed(sb, 'Breeding Thumbcorn'));
	eq('and changes no mode', sb.mod.getSettings().mode, modeBefore);

	firePanel(sb, 'click', {'data-act': 'libSel', 'data-seed': 'cronerice'});
	firePanel(sb, 'click', {'data-act': 'libRename'});
	firePanel(sb, 'click', {'data-act': 'dlgCancel'});
	ok('a cancelled Rename stores nothing', !layoutNamed(sb, 'Breeding Cronerice') && !!virtualFor(sb, 'cronerice'));
	firePanel(sb, 'click', {'data-act': 'libRename'});
	sb.dom.get('ggDlgInput').value = 'Rice field';
	firePanel(sb, 'click', {'data-act': 'dlgOk'});
	var r = layoutNamed(sb, 'Rice field');
	ok('Rename stores it under the new name', !!r && /^breed:cronerice:/.test(r.recipe));
	ok('and the default gives way', !virtualFor(sb, 'cronerice') && !layoutNamed(sb, 'Breeding Cronerice'));

	firePanel(sb, 'click', {'data-act': 'libSel', 'data-seed': 'gildmillet'});
	firePanel(sb, 'click', {'data-act': 'libDup'});
	ok('Duplicate stores it and a copy',
		!!layoutNamed(sb, 'Breeding Gildmillet') && !!layoutNamed(sb, 'Breeding Gildmillet 2'));
	eq('the copy keeps the recipe', layoutNamed(sb, 'Breeding Gildmillet 2').recipe,
		layoutNamed(sb, 'Breeding Gildmillet').recipe);

	var sb2 = editable(145);
	var plan = sb2.mod.getPlan();
	sb2.mod.setTab('layouts');
	sb2.step();
	firePanel(sb2, 'click', {'data-act': 'libSel', 'data-seed': 'queenbeet'});
	firePanel(sb2, 'click', {'data-act': 'useBreed', 'data-seed': 'queenbeet'});
	var q = layoutNamed(sb2, 'Breeding Queenbeet');
	ok('Use for breeding stores it in use', !!q && q.use === true && q.recipe === plan.key);
	eq('and the plan is planted from it', sb2.mod.getPlan().override, 'Breeding Queenbeet');
	eq('with the computed grid', JSON.stringify(sb2.mod.getPlan().grid), JSON.stringify(plan.grid));
})();

(function () {
	// A stored layout is the player's: nothing automatic ever redraws it.
	var sb = editable(147);
	var plan = sb.mod.getPlan();
	sb.mod.selectLayout('Breeding Queenbeet');
	var f = flipOneTile(sb, sb.mod.getEditorLayout().grid, plan.recipe);
	sb.mod.paintTile(f.x, f.y, f.grid[f.y][f.x]);
	sb.mod.useForBreeding('Breeding Queenbeet');
	var before = JSON.stringify(sb.mod.getLayouts());
	sb.mod.setTab('layouts');
	for (var i = 0; i < 3; i++) sb.step();
	sb.mod.replan();
	sb.mod.selectLayout('Breeding Thumbcorn');
	sb.mod.getEditorLayout();
	sb.mod.loadBreedLayout('queenbeet');
	eq('rebuilds, refreshes and computing defaults leave it byte for byte', JSON.stringify(sb.mod.getLayouts()), before);
	var real = sb.M.isTileUnlocked;
	sb.M.isTileUnlocked = function (x, y) { return y < 5 && real.call(sb.M, x, y); };
	sb.mod.replan();
	sb.step();
	sb.M.isTileUnlocked = real;
	eq('and so does the plot changing size', JSON.stringify(sb.mod.getLayouts()), before);
	var sb2 = library(148, QUEENBEET_PARENTS);
	sb2.mod.load(sb.mod.save());
	sb2.mod.setTab('layouts');
	sb2.step();
	eq('and a reload', JSON.stringify(sb2.mod.getLayouts()), before);
	ok('where it still stands in for the default', !virtualFor(sb2, 'queenbeet'));
})();

(function () {
	// Set to default: the one explicit way back to the assistant's drawing.
	var sb = editable(149);
	var plan = sb.mod.getPlan();
	var computed = JSON.stringify(plan.grid);
	sb.mod.selectLayout('Breeding Queenbeet');
	var f = flipOneTile(sb, sb.mod.getEditorLayout().grid, plan.recipe);
	sb.mod.paintTile(f.x, f.y, f.grid[f.y][f.x]);
	sb.mod.useForBreeding('Breeding Queenbeet');
	sb.mod.renameLayout('Breeding Queenbeet', 'Tuned');
	eq('the plan plants the hand-drawn layout', JSON.stringify(sb.mod.getPlan().grid), JSON.stringify(f.grid));
	sb.mod.setTab('layouts');
	sb.step();
	var acts = sb.dom.get('ggLibActions').innerHTML;
	ok('a layout with a recipe offers Set to default', acts.indexOf('data-act="libReset"') >= 0, acts);

	firePanel(sb, 'click', {'data-act': 'libReset'});
	ok('which asks first', /Set to default/.test(sb.dom.get('ggDialog').innerHTML), sb.dom.get('ggDialog').innerHTML);
	eq('and changes nothing before the answer', JSON.stringify(layoutNamed(sb, 'Tuned').grid), JSON.stringify(f.grid));
	firePanel(sb, 'click', {'data-act': 'dlgCancel'});
	eq('Cancel keeps the drawing', JSON.stringify(layoutNamed(sb, 'Tuned').grid), JSON.stringify(f.grid));

	firePanel(sb, 'click', {'data-act': 'libReset'});
	firePanel(sb, 'click', {'data-act': 'dlgOk'});
	var lay = layoutNamed(sb, 'Tuned');
	eq('confirmed, the grid is the assistant\'s again', JSON.stringify(lay.grid), computed);
	eq('the name stays', !!lay, true);
	eq('the recipe stays', lay.recipe, plan.key);
	eq('the in-use flag stays', lay.use, true);
	eq('and the live plan follows it', JSON.stringify(sb.mod.getPlan().grid), computed);
	eq('still planted from the layout', sb.mod.getPlan().override, 'Tuned');

	sb.mod.createLayout('Free');
	sb.step();
	ok('a layout without a recipe offers no Set to default',
		sb.dom.get('ggLibActions').innerHTML.indexOf('data-act="libReset"') < 0);
	eq('and refuses it through the API', sb.mod.resetToDefault('Free'), false);
	firePanel(sb, 'click', {'data-act': 'libReset'});
	ok('nor opens the question', sb.dom.get('ggDialog').innerHTML.indexOf('Set to default') < 0);
	sb.mod.importLayouts(JSON.stringify({name: 'Odd', grid: lay.grid, recipe: 'breed:notAPlant:x:1'}));
	eq('nor on a recipe the mod cannot work out', sb.mod.resetToDefault('Odd'), false);
})();

(function () {
	// About 35 rows stay cheap: a refresh builds the list without climbing.
	var sb = library(146);
	sb.unlock(allSeeds(sb));
	sb.mod.setTab('layouts');
	var t0 = Date.now();
	for (var i = 0; i < 20; i++) sb.step();
	var ms = Date.now() - t0;
	eq('twenty refreshes of the tab compute no default', sb.mod.cachedDefaults(), 0);
	ok('and take little time (' + ms + ' ms)', ms < 5000);
})();

/* ------------------------------------------------------------------ *
 * 15. A soil change re-plans by itself
 *
 * Soil changes how fast plants grow, so a layout scored on one soil is
 * stale on another. There is no Re-plan button any more: the mod watches
 * M.soil and works the plan out again on the next logic tick. Soil stays
 * out of the plan key, so a layout linked to a recipe survives the swap.
 * ------------------------------------------------------------------ */
console.log('\nsoil change re-plans');

(function () {
	var sb = editable(150);
	sb.step();
	var before = sb.mod.getPlan();
	sb.step();
	ok('without a soil change a step keeps the same plan', sb.mod.getPlan() === before);

	var other = sb.M.soil === 1 ? 0 : 1;
	sb.M.soil = other;
	// One logic tick with no garden step: only the soil watch can act here.
	(sb.Game.hooks.logic || []).forEach(function (f) { f(); });
	var after = sb.mod.getPlan();
	ok('a soil change rebuilds the plan on the next tick, between steps', !!after && after !== before);
	eq('under the same key, so links to it survive', after && after.key, before.key);
	(sb.Game.hooks.logic || []).forEach(function (f) { f(); });
	ok('and only once for one change', sb.mod.getPlan() === after);

	// A layout in use for the recipe is still planted after the swap.
	var name = sb.mod.customizeCurrentPlan();
	sb.M.soil = other === 1 ? 0 : 1;
	(sb.Game.hooks.logic || []).forEach(function (f) { f(); });
	eq('a linked layout still stands in for the rebuilt plan', sb.mod.getPlan().override, name);
})();

/* ------------------------------------------------------------------ *
 * 16. Reset mod data
 *
 * The Settings page carries a last-resort button: wipe every setting,
 * drawing and counter back to first-run, for the player whose saved mod
 * data got into a bad state. The garden itself is never touched.
 * ------------------------------------------------------------------ */
console.log('\nreset mod data');

(function () {
	var sb = editable(160);
	sb.step();
	var mod = sb.mod;

	mod.setTab('settings');
	sb.step();   // a garden step always refreshes; a bare tick may be throttled
	ok('the Settings page offers Reset mod data', !!sb.dom.get('ggWipeBtn'));
	eq('with its confirmation hidden until asked', sb.dom.get('ggWipeRow').style.display, 'none');

	// Give the wipe something to forget.
	mod.setMode('boost');
	mod.createLayout('Scratch');
	ok('precondition: a drawing and a non-default mode exist',
		mod.getLayouts().length > 0 && mod.getSettings().mode === 'boost');

	mod.wipeData();
	eq('the mode is back to its default', mod.getSettings().mode, 'tend');
	eq('the drawings are gone', mod.getLayouts().length, 0);
	eq('the counters are back to zero', mod.getStats().planted, 0);
	eq('the player stays on the Settings page', mod.getSettings().tab, 'settings');
	eq('and the status says what happened', mod.getStatus(), 'mod data reset');

	// The mod keeps working: two ticks and a step run without an error and
	// the panel is still there.
	(sb.Game.hooks.logic || []).forEach(function (f) { f(); });
	sb.step();
	ok('the panel survives the wipe', !!sb.dom.get('ggWipeBtn'));

	// A wiped save round-trips: what saves now is the first-run state.
	var sb2 = editable(161);
	sb2.step();
	sb2.mod.load(mod.save());
	eq('a save taken after the wipe loads as defaults', sb2.mod.getSettings().mode, 'tend');
	eq('with no drawings', sb2.mod.getLayouts().length, 0);
})();

/* ------------------------------------------------------------------ *
 * 17. Plant mode
 *
 * Any layout in the library can be grown as drawn: Plant this marks it in
 * the Layouts tab, and the Plant mode tab sows it, replants what expires
 * and clears what is in the way through the same flow as Breed and Boost.
 * An immortal golden clover field - everdaisies keeping the weeds off,
 * golden clover in between - is the case that asked for it.
 * ------------------------------------------------------------------ */
console.log('\nplant mode');

// Golden clover around an everdaisy, wheat and thumbcorn on the top row.
var FIELD = [['everdaisy', 2, 2], ['goldenClover', 1, 2], ['goldenClover', 3, 2], ['goldenClover', 2, 1],
	['goldenClover', 2, 3], ['bakerWheat', 1, 0], ['bakerWheat', 2, 0], ['thumbcorn', 3, 0]];

/** A bare plot and a stored layout "Field" of `cells`, marked for Plant mode, mode set to Plant. */
function plantField(seed, unlocked, cells) {
	var sb = library(seed, unlocked);
	sb.mod.createLayout('Field');
	(cells || FIELD).forEach(function (c) { sb.mod.paintTile(c[1], c[2], c[0]); });
	sb.mod.plantLayout('Field');
	sb.mod.setMode('plant');
	return sb;
}

/** How many of `cells` hold their own species on the plot. */
function standingOf(sb, cells) {
	return (cells || FIELD).filter(function (c) { return plotKey(sb, c[1], c[2]) === c[0]; }).length;
}

(function () {
	// (1) An empty plot is sown with the layout, through the game's own hook.
	var all = ['everdaisy', 'goldenClover', 'bakerWheat', 'thumbcorn'];
	var sb = plantField(170, all);
	eq('Plant this marks the layout', sb.mod.getSettings().plantLayout, 'Field');
	sb.step();                                         // the hook's first look only takes note
	sb.step();
	eq('Plant mode sows every tile of the layout', standingOf(sb), FIELD.length);
	var plan = sb.mod.getPlan();
	ok('the plan is the layout verbatim', !!plan && JSON.stringify(plan.grid) ===
		JSON.stringify(layoutNamed(sb, 'Field').grid));
	eq('named after it', plan && plan.layout, 'Field');
	ok('and keyed as a plant plan', !!plan && /^plant:/.test(plan.key), plan && plan.key);

	// Tiles the layout leaves empty are not sown.
	var sb2 = plantField(171, all);
	sb2.mod.runStepNow();
	var stray = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (!layoutNamed(sb2, 'Field').grid[y][x] && sb2.M.plot[y][x][0]) stray++;
	}
	eq('and nothing else', stray, 0);
	eq('the status says what was planted', /^planted 8/.test(sb2.mod.getStatus()), true);
})();

(function () {
	// (2) A seed not banked yet is skipped, and the status says so.
	var sb = plantField(172, ['everdaisy', 'bakerWheat', 'thumbcorn']);
	sb.mod.runStepNow();
	var clover = FIELD.filter(function (c) { return c[0] === 'goldenClover'; });
	eq('locked golden clover is not sown', clover.filter(function (c) { return plotKey(sb, c[1], c[2]); }).length, 0);
	eq('the rest of the layout is', standingOf(sb), FIELD.length - clover.length);
	ok('and the status names the wait', /4 tiles wait for seeds you have not unlocked/.test(sb.mod.getStatus()),
		sb.mod.getStatus());
	sb.unlock(['goldenClover']);
	sb.mod.runStepNow();
	eq('once banked, the waiting tiles are sown', standingOf(sb), FIELD.length);
	ok('and the wait is gone from the status', !/not unlocked/.test(sb.mod.getStatus()), sb.mod.getStatus());
})();

(function () {
	// (3) What expires is replanted.
	var all = ['everdaisy', 'goldenClover', 'bakerWheat', 'thumbcorn'];
	var sb = plantField(173, all);
	sb.mod.runStepNow();
	sb.plant('bakerWheat', 1, 0, 99);                  // about to wither
	var harvested = sb.mod.getStats().harvested;
	sb.mod.runStepNow();
	eq('an expiring plant is harvested', sb.mod.getStats().harvested, harvested + 1);
	ok('and its tile replanted in the same step', plotKey(sb, 1, 0) === 'bakerWheat' && sb.M.plot[0][1][1] === 0,
		JSON.stringify(sb.M.plot[0][1]));

	// With the harvest setting off the game kills it; the tile is sown again.
	sb.mod.getSettings().harvestMature = false;
	sb.M.plot[0][2] = [0, 0];                          // died of old age
	sb.mod.runStepNow();
	eq('a tile left empty by a dead plant is sown again', plotKey(sb, 2, 0), 'bakerWheat');
})();

(function () {
	// (4) Immortals are left alone - on the layout and off it.
	var sb = plantField(174, ['everdaisy', 'goldenClover', 'bakerWheat', 'thumbcorn', 'elderwort']);
	sb.mod.getSettings().askBeforeClearing = false;
	sb.mod.getSettings().clearImmediately = true;
	sb.plant('everdaisy', 2, 2);                       // its own tile, mature
	sb.plant('elderwort', 5, 5);                       // a tile the layout leaves empty
	sb.plant('everdaisy', 1, 0, 3);                    // a young one on the wheat tile
	eq('no immortal is up for removal', sb.mod.getRemovals().length, 0);
	var aged = sb.M.plot[2][2][1];
	sb.step();
	for (var i = 0; i < 6; i++) sb.step();
	eq('the everdaisy on its tile is untouched', plotKey(sb, 2, 2), 'everdaisy');
	ok('and was never replanted', sb.M.plot[2][2][1] >= aged, 'age ' + sb.M.plot[2][2][1]);
	eq('the elderwort off the layout stays', plotKey(sb, 5, 5), 'elderwort');
	eq('the everdaisy on a wheat tile stays', plotKey(sb, 1, 0), 'everdaisy');
})();

(function () {
	// (5) Growth the layout does not want goes through the clearing flow.
	var all = ['everdaisy', 'goldenClover', 'bakerWheat', 'thumbcorn', 'clover'];
	var sb = plantField(175, all);
	sb.plant('clover', 5, 5, 60);                      // off the layout, mature
	sb.plant('clover', 1, 0, 60);                      // on a wheat tile, mature
	sb.mod.replan();
	eq('Plant mode asks first', sb.mod.getClearance(), 'ask');
	eq('about both clovers', sb.mod.getRemovals().length, 2);
	sb.mod.runStepNow();
	ok('nothing is uprooted while the question stands',
		plotKey(sb, 5, 5) === 'clover' && plotKey(sb, 1, 0) === 'clover');
	eq('but the free tiles are sown', standingOf(sb), FIELD.length - 1);
	sb.mod.decide('clear');
	sb.mod.runStepNow();
	eq('answered, the clover off the layout is gone', plotKey(sb, 5, 5), '');
	eq('and the wheat tile holds wheat', plotKey(sb, 1, 0), 'bakerWheat');

	// A sprout waits for maturity unless Clear unwanted growth immediately is on.
	var sb2 = plantField(176, all);
	sb2.mod.getSettings().askBeforeClearing = false;
	sb2.mod.runStepNow();
	sb2.plant('clover', 5, 5, 1);
	eq('a young clover is left to grow', sb2.mod.getRemovals().length, 0);
	sb2.mod.runStepNow();
	eq('and stays', plotKey(sb2, 5, 5), 'clover');
	sb2.mod.getSettings().clearImmediately = true;
	eq('with the setting on it is up for removal', sb2.mod.getRemovals().length, 1);
	sb2.mod.runStepNow();
	eq('and cleared straight away with Safety off', plotKey(sb2, 5, 5), '');
})();

(function () {
	// (6) Nothing marked: nothing to plant, and the panel says where to look.
	var sb = library(177, ['bakerWheat', 'clover']);
	sb.mod.createLayout('Unmarked');
	sb.mod.paintTile(1, 1, 'bakerWheat');
	sb.plant('clover', 4, 4, 60);
	sb.mod.setMode('plant');
	eq('no layout marked for Plant mode', sb.mod.getSettings().plantLayout, '');
	eq('the plan is empty', sb.mod.replan(), null);
	sb.mod.runStepNow();
	eq('the status points to Layouts', sb.mod.getStatus(), 'no layout active - pick one in Layouts');
	eq('nothing is sown', plotKey(sb, 1, 1), '');
	eq('nothing is cleared', plotKey(sb, 4, 4), 'clover');
	sb.step();
	sb.step();
	eq('the panel head says Planting', sb.dom.get('ggAsstHead').textContent, 'Planting');
	ok('and the plan pane says how to pick one', /Plant this/.test(sb.dom.get('ggRecipe').textContent),
		sb.dom.get('ggRecipe').textContent);

	// Deleting the marked layout unmarks it.
	var sb2 = plantField(178, ['bakerWheat']);
	sb2.mod.runStepNow();
	ok('a marked layout plans', !!sb2.mod.getPlan());
	sb2.mod.deleteLayout('Field');
	eq('deleting it clears the mark', sb2.mod.getSettings().plantLayout, '');
	eq('and the plan', sb2.mod.getPlan(), null);
	sb2.mod.runStepNow();
	eq('with the same status', sb2.mod.getStatus(), 'no layout active - pick one in Layouts');
})();

(function () {
	// (7) The mode and the mark survive a save; older saves still load.
	var sb = plantField(179, ['bakerWheat']);
	var str = sb.mod.save();
	var sb2 = library(180, ['bakerWheat']);
	sb2.mod.load(str);
	eq('Plant mode survives a save', sb2.mod.getSettings().mode, 'plant');
	eq('and so does the marked layout', sb2.mod.getSettings().plantLayout, 'Field');
	sb2.mod.runStepNow();
	eq('which is planted after the reload', plotKey(sb2, 1, 0), 'bakerWheat');

	var sb3 = library(181);
	sb3.mod.load(JSON.stringify({v: 2, S: {mode: 'boost', layouts: []}}));
	eq('a save from before Plant mode loads with nothing marked', sb3.mod.getSettings().plantLayout, '');
	eq('and keeps its mode', sb3.mod.getSettings().mode, 'boost');
	var sb4 = library(182);
	sb4.mod.load(JSON.stringify({v: 2, S: {mode: 'custom'}}));
	eq('the old Custom mode still loads as Off', sb4.mod.getSettings().mode, 'off');
	var sb5 = library(183);
	sb5.mod.load(JSON.stringify({v: 2, S: {mode: 'plant', plantLayout: 7}}));
	eq('a mark that is not text is ignored', sb5.mod.getSettings().plantLayout, '');
})();

(function () {
	// (8) The tab bar, the panel and the Layouts tab in Plant mode.
	var errors = [];
	var realError = console.error;
	console.error = function () { errors.push(Array.prototype.join.call(arguments, ' ')); };
	var sb;
	try {
		sb = plantField(184, ['everdaisy', 'goldenClover', 'bakerWheat', 'thumbcorn']);
		sb.step();
		sb.step();
	} finally {
		console.error = realError;
	}
	eq('Plant mode renders without error', errors.join(' | '), '');
	var panel = sb.dom.findCreated('grandpasGreenhousePanel').innerHTML;
	ok('Plant is a mode tab, after Boost', panel.indexOf('id="ggMode-boost"') < panel.indexOf('id="ggMode-plant"') &&
		panel.indexOf('id="ggMode-plant"') < panel.indexOf('id="ggTab-layouts"'));
	// Plant closed the strip until Unlocks joined after it.
	ok('followed by Unlocks, which closes the mode strip', /ggTabEnd/.test(sb.dom.get('ggMode-unlocks').className) &&
		!/ggTabEnd/.test(sb.dom.get('ggMode-plant').className) && !/ggTabEnd/.test(sb.dom.get('ggMode-boost').className));
	ok('lit while it is the mode', /ggOn/.test(sb.dom.get('ggMode-plant').className));
	ok('with its hint as hover text', /data-mode="plant" data-tip="[^"]+"/.test(panel));
	eq('the head names the layout', sb.dom.get('ggAsstHead').textContent, 'Planting "Field"');
	eq('the choice row folds away', sb.dom.get('ggChoiceRow').style.display, 'none');
	ok('the preview draws the layout', (sb.dom.get('ggGrid').innerHTML.match(/background:#/g) || []).length === 8);

	sb.mod.setTab('settings');
	sb.step();
	ok('the Settings page names Plant mode', /^Working in Plant: /.test(sb.dom.get('ggModeHint').textContent),
		sb.dom.get('ggModeHint').textContent);

	sb.mod.setTab('layouts');
	sb.mod.selectLayout('Field');
	sb.step();
	ok('the library tags the marked layout', /Field<\/span><span class="ggTag"[^>]*>plant<\/span>/.test(
		sb.dom.get('ggLibrary').innerHTML), sb.dom.get('ggLibrary').innerHTML);
	ok('and offers Stop planting on it', sb.dom.get('ggLibActions').innerHTML.indexOf('data-act="stopPlant"') >= 0);

	// The buttons, through the panel's own click handler.
	sb.mod.createLayout('Other');
	sb.step();
	ok('another layout offers Plant this', sb.dom.get('ggLibActions').innerHTML.indexOf('data-act="plantThis"') >= 0);
	firePanel(sb, 'click', {'data-act': 'plantThis', 'data-i': '1'});
	eq('which moves the mark', sb.mod.getSettings().plantLayout, 'Other');
	eq('and leaves the mode alone', sb.mod.getSettings().mode, 'plant');
	firePanel(sb, 'click', {'data-act': 'stopPlant', 'data-i': '1'});
	eq('Stop planting clears it', sb.mod.getSettings().plantLayout, '');

	// A default is stored first, like every other change to one.
	firePanel(sb, 'click', {'data-act': 'libSel', 'data-seed': 'thumbcorn'});
	ok('a default offers Plant this', sb.dom.get('ggLibActions').innerHTML.indexOf('data-act="plantThis"') >= 0 ||
		(sb.step(), sb.dom.get('ggLibActions').innerHTML.indexOf('data-act="plantThis"') >= 0));
	firePanel(sb, 'click', {'data-act': 'plantThis', 'data-seed': 'thumbcorn'});
	ok('which stores it', !!layoutNamed(sb, 'Breeding Thumbcorn'));
	eq('and marks it', sb.mod.getSettings().plantLayout, 'Breeding Thumbcorn');
	sb.mod.renameLayout('Breeding Thumbcorn', 'Corn');
	eq('the mark follows a rename', sb.mod.getSettings().plantLayout, 'Corn');

	// The recipe link is Breed's business: Plant grows the drawing as it is.
	sb.mod.useForBreeding('Corn');
	var lay = layoutNamed(sb, 'Corn'), plan = sb.mod.replan();
	ok('a layout in use for breeding is planted verbatim', !!plan && !plan.override &&
		JSON.stringify(plan.grid) === JSON.stringify(lay.grid));
})();

(function () {
	// (9) Editing the marked layout re-plans; editing another does not.
	var sb = plantField(185, ['everdaisy', 'goldenClover', 'bakerWheat', 'thumbcorn']);
	sb.mod.runStepNow();
	var key = sb.mod.getPlan().key;
	sb.mod.createLayout('Elsewhere');
	sb.mod.paintTile(4, 4, 'bakerWheat');
	sb.mod.runStepNow();
	eq('painting another layout keeps the plan key', sb.mod.getPlan().key, key);
	sb.mod.selectLayout('Field');
	sb.mod.paintTile(4, 4, 'thumbcorn');
	var after = sb.mod.getPlan();
	ok('painting the marked one changes it at once', !!after && after.key !== key, after && after.key);
	eq('with the new tile in the plan', after && after.grid[4][4], 'thumbcorn');
	sb.mod.runStepNow();
	eq('which the next step sows', plotKey(sb, 4, 4), 'thumbcorn');

	// The plot growing moves the key too.
	var before = sb.mod.getPlan().key;
	var real = sb.M.isTileUnlocked;
	sb.M.isTileUnlocked = function (x, y) { return y < 5 && real.call(sb.M, x, y); };
	sb.mod.runStepNow();
	ok('a plot of another size re-plans', sb.mod.getPlan().key !== before);
	sb.M.isTileUnlocked = real;
})();

(function () {
	// (10) A plant standing on a tile drawn with a seed not banked yet stays:
	// the tile could not be sown, so clearing it would only leave it bare.
	var sb = plantField(186, ['everdaisy', 'bakerWheat', 'thumbcorn', 'clover']);
	sb.mod.getSettings().askBeforeClearing = false;
	sb.plant('clover', 1, 2);                          // mature, on a golden clover tile
	sb.mod.runStepNow();
	ok('banked clover on a locked golden clover tile is not up for removal',
		!sb.mod.getRemovals().some(function (r) { return r.x === 1 && r.y === 2; }), JSON.stringify(sb.mod.getRemovals()));
	eq('and stays', plotKey(sb, 1, 2), 'clover');
	sb.unlock(['goldenClover']);
	ok('once golden clover is banked it is', sb.mod.getRemovals().some(function (r) { return r.x === 1 && r.y === 2; }),
		JSON.stringify(sb.mod.getRemovals()));
	sb.mod.runStepNow();
	eq('and the tile is cleared and sown as drawn', plotKey(sb, 1, 2), 'goldenClover');
})();

(function () {
	// (11) A Plant mark naming no layout is cleared on load, so it cannot
	// latch onto the next layout created under that name.
	var grid = [];
	for (var y = 0; y < 6; y++) grid.push(['', '', '', '', '', '']);
	grid[0][0] = 'bakerWheat';

	// Renamed on load: cleanName folds the doubled space.
	var sb = library(187, ['bakerWheat']);
	sb.mod.load(JSON.stringify({v: 2, S: {mode: 'plant', plantLayout: 'Field  Two',
		layouts: [{name: 'Field  Two', grid: grid}]}}));
	ok('the layout loads under its cleaned name', !!layoutNamed(sb, 'Field Two'));
	eq('a mark on a renamed layout is cleared', sb.mod.getSettings().plantLayout, '');

	// A save with no layouts key at all.
	var sb2 = library(188, ['bakerWheat']);
	sb2.mod.load(JSON.stringify({v: 2, S: {mode: 'plant', plantLayout: 'Ghost'}}));
	eq('a mark with no layouts in the save is cleared', sb2.mod.getSettings().plantLayout, '');
	sb2.mod.createLayout('Ghost');
	eq('and a new layout of that name is not marked by it', sb2.mod.getSettings().plantLayout, '');

	// A save without a mark, loaded over a session that had one.
	var sb3 = plantField(189, ['bakerWheat']);
	sb3.mod.load(JSON.stringify({v: 2, S: {mode: 'plant', layouts: [{name: 'Other', grid: grid}]}}));
	eq('a session mark the loaded layouts lack is cleared', sb3.mod.getSettings().plantLayout, '');

	// A valid mark survives.
	var sb4 = library(190, ['bakerWheat']);
	sb4.mod.load(JSON.stringify({v: 2, S: {mode: 'plant', plantLayout: 'Field',
		layouts: [{name: 'Field', grid: grid}]}}));
	eq('a mark on a loaded layout survives', sb4.mod.getSettings().plantLayout, 'Field');
})();

/* ------------------------------------------------------------------ *
 * 12. Unlocks mode
 *
 * Some plants drop a garden upgrade when harvested mature. Which ones, and
 * at what chance, is read out of the plants' own onHarvest functions at
 * startup - the mod carries no table of its own. The names below are the
 * test's truth, copied from minigameGarden.js.
 * ------------------------------------------------------------------ */
console.log('\nunlocks mode');

var DROPS = {bakerWheat: ['Wheat slims', 0.001], elderwort: ['Elderwort biscuits', 0.01],
	bakeberry: ['Bakeberry cookies', 0.015], drowsyfern: ['Fern tea', 0.01],
	duketater: ['Duketater cookies', 0.005], greenRot: ['Green yeast digestives', 0.005],
	ichorpuff: ['Ichor syrup', 0.005]};

function allDropNames() {
	var out = [];
	for (var k in DROPS) out.push(DROPS[k][0]);
	return out;
}

/** A bare plot in Unlocks mode, `unlocked` banked, the upgrades in `owned` already bought. */
function hunter(seed, unlocked, owned) {
	var sb = library(seed, unlocked);
	var have = {};
	(owned || []).forEach(function (n) { have[n] = true; });
	sb.owned = have;
	sb.Game.Has = function (n) { return !!have[n]; };
	sb.mod.setMode('unlocks');
	return sb;
}

/** The species on every unlocked tile of a grid, as a sorted, de-duplicated list. */
function speciesIn(sb, grid) {
	var seen = {};
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (sb.M.isTileUnlocked(x, y)) seen[grid[y][x] || '(empty)'] = 1;
	}
	return Object.keys(seen).sort().join(',');
}

/** The plot as a grid of species keys. */
function plotGrid(sb) {
	return sb.M.plot.map(function (row, y) { return row.map(function (t, x) { return plotKey(sb, x, y); }); });
}

function sownCount(sb) {
	var any = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (sb.M.plot[y][x][0]) any++;
	return any;
}

var MAIN_SRC = require('fs').readFileSync(require('path').join(__dirname, '..', 'mod', 'main.js'), 'utf8');

(function () {
	// (1) The prober finds every drop in the game source, and leaves no trace.
	var sb = library(300);
	var unlocks = 0, earns = 0, lumps = 0, popups = 0;
	sb.Game.Unlock = function () { unlocks++; };
	sb.Game.gainLumps = function () { lumps++; };
	sb.Game.Popup = function () { popups++; };
	var realEarn = sb.Game.Earn;
	sb.Game.Earn = function (n) { earns++; realEarn(n); };
	var earnFn = sb.Game.Earn, dropFn = sb.M.dropUpgrade, unlockFn = sb.Game.Unlock;
	var plotBefore = JSON.stringify(sb.M.plot), cookiesBefore = sb.Game.cookies;
	var drops = sb.mod.getDrops();
	ok('the drop table was built', !!drops);
	drops = drops || {};
	for (var k in DROPS) {
		var list = drops[k] || [];
		var hit = list.filter(function (d) { return d.upgrade === DROPS[k][0]; })[0];
		ok(sb.M.plants[k].name + ' drops ' + DROPS[k][0], !!hit, JSON.stringify(list));
		near('at ' + DROPS[k][1] * 100 + '% a mature harvest', hit ? hit.chance : -1, DROPS[k][1], 1e-12);
	}
	eq('and nothing else drops an upgrade', Object.keys(drops).sort().join(','), Object.keys(DROPS).sort().join(','));
	eq('probing unlocked nothing', unlocks, 0);
	eq('earned nothing', earns, 0);
	eq('found no sugar lump', lumps, 0);
	eq('showed no popup', popups, 0);
	eq('left the cookies alone', sb.Game.cookies, cookiesBefore);
	eq('and the plot', JSON.stringify(sb.M.plot), plotBefore);
	ok('every function it borrowed is back', sb.M.dropUpgrade === dropFn && sb.Game.Earn === earnFn &&
		sb.Game.Unlock === unlockFn);

	var named = allDropNames().filter(function (n) { return MAIN_SRC.indexOf(n) >= 0; });
	eq('main.js names no upgrade - the table is read, not typed', named.join(', '), '');
})();

(function () {
	// (2) Only banked species with an upgrade still missing are planted, most drops per step first.
	var sb = hunter(301, ['bakerWheat', 'bakeberry', 'chocoroot']);
	sb.step();                                         // the hook's first look only takes note
	sb.step();
	var plan = sb.mod.getPlan();
	ok('a plan is made', !!plan && !!plan.grid);
	eq('it fills the plot with bakeberry, the most drops per step', plan && plan.grid && speciesIn(sb, plan.grid), 'bakeberry');
	ok('keyed as an unlocks plan', !!plan && /^unlocks:/.test(plan.key), plan && plan.key);
	eq('and the plot is sown with it', speciesIn(sb, plotGrid(sb)), 'bakeberry');

	// Locked species are not planted, however good their chance.
	var sb2 = hunter(302, ['bakerWheat', 'chocoroot'], ['Wheat slims']);
	sb2.mod.runStepNow();
	ok('no drop left among banked seeds: nothing is planned', !sb2.mod.getPlan() || !sb2.mod.getPlan().grid);
	eq('and nothing is sown', sownCount(sb2), 0);

	// Ranked by drops per step, not raw chance: green rot (0.5%, matures in a
	// few steps) outranks elderwort (1%, some 160 steps) - the test computes
	// both rates from the plants themselves.
	var sb3 = hunter(303, ['elderwort', 'greenRot', 'drowsyfern']);
	function rate(k) {
		var p = sb3.M.plants[k];
		return DROPS[k][1] / Math.max(1, Math.max(1, Math.min(99, Math.ceil(p.mature))) / (p.ageTick + p.ageTickR / 2));
	}
	ok('green rot does drop more per step than elderwort (' + rate('greenRot').toExponential(2) + ' vs ' +
		rate('elderwort').toExponential(2) + ')', rate('greenRot') > rate('elderwort') && DROPS.greenRot[1] < DROPS.elderwort[1]);
	sb3.mod.runStepNow();
	eq('so green rot is planted, despite its lower chance', speciesIn(sb3, sb3.mod.getPlan().grid), 'greenRot');

	// Equal chances: the rate falls to the quicker grower - elderwort over drowsyfern.
	// Baker's wheat is banked from the start and out-rolls both, so its slims are owned.
	var sb4 = hunter(314, ['elderwort', 'drowsyfern'], ['Wheat slims']);
	sb4.mod.runStepNow();
	eq('at equal odds the faster grower is planted', speciesIn(sb4, sb4.mod.getPlan().grid), 'elderwort');
})();

(function () {
	// (3) Mature hunters are harvested even with harvestMature off.
	var sb = hunter(304, ['bakeberry']);
	sb.mod.getSettings().harvestMature = false;
	var tiles = [];
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (sb.M.isTileUnlocked(x, y)) tiles.push([x, y]);
	tiles.forEach(function (t) { sb.plant('bakeberry', t[0], t[1]); });   // all mature
	sb.plant('bakeberry', tiles[0][0], tiles[0][1], 1);                   // ...but one
	var rolled = 0, realDrop = sb.M.dropUpgrade;
	sb.M.dropUpgrade = function (name, rate) { if (name === 'Bakeberry cookies') rolled++; return realDrop(name, rate); };
	var before = sb.mod.getStats().harvested;
	sb.mod.runStepNow();
	eq('every mature bakeberry is harvested', sb.mod.getStats().harvested - before, tiles.length - 1);
	eq('each harvest rolls the drop through the game', rolled, tiles.length - 1);
	eq('the young one is left to ripen', sb.M.plot[tiles[0][1]][tiles[0][0]][1], 1);
	eq('and the freed tiles are replanted at once', sb.M.plot[tiles[1][1]][tiles[1][0]][1], 0);
	eq('with a fresh bakeberry', plotKey(sb, tiles[1][0], tiles[1][1]), 'bakeberry');

	// Tend, with the same setting, leaves mature plants alone - this is the mode's doing.
	var sb2 = hunter(305, ['bakeberry']);
	sb2.mod.getSettings().harvestMature = false;
	sb2.mod.setMode('tend');
	sb2.plant('bakeberry', 0, 0);
	sb2.mod.runStepNow();
	eq('Tend leaves a mature bakeberry with harvestMature off', plotKey(sb2, 0, 0), 'bakeberry');
})();

(function () {
	// (4) Buying the upgrade re-plans, and its species leaves the plan.
	var sb = hunter(306, ['bakerWheat', 'bakeberry']);
	sb.mod.runStepNow();
	var key = sb.mod.getPlan().key;
	eq('bakeberry is hunted first', speciesIn(sb, sb.mod.getPlan().grid), 'bakeberry');
	sb.owned['Bakeberry cookies'] = true;
	sb.mod.runStepNow();
	ok('owning its upgrade changes the plan key', sb.mod.getPlan().key !== key, sb.mod.getPlan().key);
	eq('and wheat takes its place', speciesIn(sb, sb.mod.getPlan().grid), 'bakerWheat');

	// An upgrade the drop put in the store, not yet bought, counts as found too.
	var sb2 = hunter(307, ['bakerWheat', 'bakeberry']);
	sb2.Game.HasUnlocked = function (n) { return n === 'Bakeberry cookies'; };
	sb2.mod.runStepNow();
	eq('an unlocked-but-unbought upgrade is not hunted again', speciesIn(sb2, sb2.mod.getPlan().grid), 'bakerWheat');
})();

(function () {
	// (5) Everything owned: no plan, an honest status, and nothing sown.
	var sb = hunter(308, Object.keys(DROPS), allDropNames());
	sb.mod.runStepNow();
	var plan = sb.mod.getPlan();
	ok('the plan is empty', !plan || !plan.grid);
	eq('the status says so', sb.mod.getStatus(), 'all garden upgrades unlocked');
	eq('and the plot stays bare', sownCount(sb), 0);
	sb.mod.runStepNow();
	eq('it stays idle on later steps', sb.mod.getStatus(), 'all garden upgrades unlocked');
})();

(function () {
	// (6) Only locked species left: the status points to breeding.
	var sb = hunter(309, ['bakerWheat', 'chocoroot'], ['Wheat slims']);
	sb.mod.runStepNow();
	// Green rot leads the locked list too: the most drops per step.
	ok('the status names the seed to breed first', /^breed Green rot first to hunt its upgrade/.test(sb.mod.getStatus()),
		sb.mod.getStatus());
	ok('and how many more wait on locked seeds', /5 more/.test(sb.mod.getStatus()), sb.mod.getStatus());
})();

(function () {
	// (7) The mode survives a save; old saves are untouched.
	var sb = hunter(310, ['bakeberry']);
	var sb2 = library(311);
	sb2.mod.load(sb.mod.save());
	eq('Unlocks mode survives a save', sb2.mod.getSettings().mode, 'unlocks');
	var sb3 = library(312);
	sb3.mod.load(JSON.stringify({v: 2, S: {mode: 'plant'}}));
	eq('an older save keeps its own mode', sb3.mod.getSettings().mode, 'plant');
})();

(function () {
	// (8) The tab bar, the pane and the Settings page.
	var errors = [];
	var realError = console.error;
	console.error = function () { errors.push(Array.prototype.join.call(arguments, ' ')); };
	var sb;
	try {
		sb = hunter(313, ['bakerWheat', 'bakeberry']);
		sb.step();
		sb.step();
	} finally {
		console.error = realError;
	}
	eq('Unlocks mode renders without error', errors.join(' | '), '');
	var panel = sb.dom.findCreated('grandpasGreenhousePanel').innerHTML;
	eq('the bar carries six mode tabs', (panel.match(/data-act="mode"/g) || []).length, 6);
	ok('Unlocks comes after Plant', panel.indexOf('id="ggMode-plant"') < panel.indexOf('id="ggMode-unlocks"') &&
		panel.indexOf('id="ggMode-unlocks"') < panel.indexOf('id="ggTab-layouts"'));
	ok('and closes the mode strip', /ggTabEnd/.test(sb.dom.get('ggMode-unlocks').className));
	ok('lit while it is the mode', /ggOn/.test(sb.dom.get('ggMode-unlocks').className));
	ok('with its hint as hover text', /data-mode="unlocks" data-tip="[^"]+"/.test(panel));
	eq('the head names the upgrade hunted', sb.dom.get('ggAsstHead').textContent, 'Hunting Bakeberry cookies');
	eq('the choice row folds away', sb.dom.get('ggChoiceRow').style.display, 'none');
	ok('the pane line gives species and chance', /Bakeberry/.test(sb.dom.get('ggRecipe').textContent) &&
		/1\.5%/.test(sb.dom.get('ggRecipe').textContent), sb.dom.get('ggRecipe').textContent);

	sb.mod.setTab('settings');
	sb.step();
	var hint = sb.dom.get('ggModeHint').textContent;
	ok('the Settings page names Unlocks mode', /^Working in Unlocks: /.test(hint), hint);
	ok('and says mature plants are harvested whatever the toggle', /harvest/i.test(hint) && /regardless/.test(hint), hint);
	ok('the CSS is sized for eight planks', /Sized for eight in a row/.test(MAIN_SRC));
})();

(function () {
	// (9) Only the hunted species is harvested on sight. An immortal of
	// another open species - a player's elderwort field - is left standing.
	var sb = hunter(315, ['elderwort', 'greenRot']);
	sb.plant('elderwort', 0, 0);                       // mature, its drop still missing
	sb.mod.runStepNow();
	eq('green rot is the hunt', sb.mod.getPlan() && sb.mod.getPlan().hunt && sb.mod.getPlan().hunt.key, 'greenRot');
	sb.mod.runStepNow();
	sb.mod.runStepNow();
	eq('a mature elderwort off the hunt stays', plotKey(sb, 0, 0), 'elderwort');

	// An immortal that is the hunt, on a tile the plan sows it on, is still taken.
	var sb2 = hunter(316, ['elderwort'], ['Wheat slims']);
	sb2.mod.runStepNow();
	eq('elderwort alone is the hunt', sb2.mod.getPlan() && sb2.mod.getPlan().hunt && sb2.mod.getPlan().hunt.key, 'elderwort');
	sb2.plant('elderwort', 0, 0);
	var before2 = sb2.mod.getStats().harvested;
	sb2.mod.runStepNow();
	eq('a hunted immortal on its own tile is harvested', sb2.mod.getStats().harvested - before2, 1);
})();

(function () {
	// (10) A mature plant of an open species that is not the hunt goes through
	// the clearing flow, not a silent harvest.
	var sb = hunter(317, ['bakerWheat', 'bakeberry']);
	sb.mod.runStepNow();
	eq('bakeberry is the hunt', sb.mod.getPlan().hunt.key, 'bakeberry');
	sb.plant('bakerWheat', 0, 0);                      // mature, Wheat slims still missing
	var before = sb.mod.getStats().harvested;
	eq('Unlocks asks first', sb.mod.getClearance(), 'ask');
	ok('about the mature wheat', sb.mod.getRemovals().some(function (r) { return r.x === 0 && r.y === 0 && r.key === 'bakerWheat'; }),
		JSON.stringify(sb.mod.getRemovals()));
	sb.mod.runStepNow();
	eq('the wheat is not harvested while the question stands', plotKey(sb, 0, 0), 'bakerWheat');
	eq('nothing was harvested', sb.mod.getStats().harvested, before);
	sb.mod.decide('clear');
	sb.mod.runStepNow();
	eq('answered, the tile goes to the hunt', plotKey(sb, 0, 0), 'bakeberry');

	// The hunted species is still taken the step it matures, harvestMature off.
	var sb2 = hunter(318, ['bakerWheat', 'bakeberry']);
	sb2.mod.getSettings().harvestMature = false;
	sb2.mod.runStepNow();
	sb2.plant('bakeberry', 0, 0);
	var before2 = sb2.mod.getStats().harvested;
	sb2.mod.runStepNow();
	eq('the hunted species is harvested the step it matures', sb2.mod.getStats().harvested - before2, 1);
	eq('and sown again at once', sb2.M.plot[0][0][1], 0);
})();

(function () {
	// (11) The probe only calls hooks that drop something: another mod's
	// wrapper around a harvest hook is never run for real.
	var sb = library(319);
	var calls = 0, lump = sb.M.plants.queenbeetLump, real = lump.onHarvest;
	lump.onHarvest = function () { calls++; if (real) return real.apply(this, arguments); };
	var drops = sb.mod.getDrops() || {};
	eq('a foreign wrapper is not called by the probe', calls, 0);
	eq('every drop is still found', Object.keys(drops).sort().join(','), Object.keys(DROPS).sort().join(','));
})();

(function () {
	// (12) A probed hook that throws on the stubs is reported, and the rest of the table stands.
	var sb = library(320);
	sb.M.plants.clover.onHarvest = function () {
		if (!this) M.dropUpgrade('never', 1);
		throw new Error('stub trouble');
	};
	var warns = [], realWarn = console.warn;
	console.warn = function () { warns.push(Array.prototype.join.call(arguments, ' ')); };
	var drops;
	try { drops = sb.mod.getDrops() || {}; } finally { console.warn = realWarn; }
	ok('the throw is warned about, naming the plant', warns.some(function (w) {
		return /Grandpa's Greenhouse/.test(w) && /clover/.test(w);
	}), warns.join(' | '));
	eq('and the rest of the table is whole', Object.keys(drops).sort().join(','), Object.keys(DROPS).sort().join(','));
})();

/* ------------------------------------------------------------------ *
 * 13. Switching target once the target seedling sprouts (GG-2)
 *
 * A seedling of the target on the plot is that seed secured: the plot moves
 * on to the next target around it, keeps contagious plants off its edges, and
 * goes back to the species if the seedling is lost before it is banked.
 * ------------------------------------------------------------------ */
console.log('\nearly target switch');

/** Queenbeet layout planted, then a queenbeet seedling sprouts at (2,2). */
function sprouted(opts) {
	var sb = fresh({seed: 401, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.getSettings().askBeforeClearing = false;
	sb.mod.replan();
	sb.before = sb.mod.getPlan();
	sb.plant('queenbeet', 2, 2, 1);
	sb.mod.runStepNow();
	return sb;
}

function protectedAt(plan, key, x, y) {
	return !!(plan && plan.protect && plan.protect.some(function (p) { return p.key === key && p.x === x && p.y === y; }));
}

(function () {
	var sb = sprouted();
	eq('before the seedling the target is queenbeet', sb.before.target, 'queenbeet');
	var plan = sb.mod.getPlan();
	ok('with a queenbeet seedling on the plot the target moves on (' + plan.target + ')',
		plan.target && plan.target !== 'queenbeet');
	ok('the seedling is protected', protectedAt(plan, 'queenbeet', 2, 2));
	eq('its tile is fixed in the new layout', plan.grid[2][2], 'queenbeet');
	ok('the new layout is a real breed plan with a score', plan.score > 0, 'score ' + plan.score);
	ok('the plan key changed, so the switch re-plans', plan.key !== sb.before.key);
	eq('the seedling is still standing after the step', sb.M.plot[2][2][0], sb.M.plants.queenbeet.id + 1);
	ok('and it is never up for removal', !listed(sb, 2, 2));
	var st = sb.mod.getStatus();
	ok('the status names the seedling', /protecting the Queenbeet seedling/.test(st), st);
	ok('and the new target', st.indexOf('now breeding ' + sb.M.plants[plan.target].name) >= 0, st);
})();

(function () {
	// The seedling counts as a neighbour: the planner scores the layout with
	// the seedling in it, so the score is the one of the grid as shown.
	var sb = sprouted();
	var plan = sb.mod.getPlan(), score = plan.score;
	near('the score is the one of the grid with the seedling in it',
		sb.mod.scoreBreedGrid(plan.grid, plan.target), score, 1e-12);
	var without = JSON.parse(JSON.stringify(plan.grid));
	without[2][2] = '';
	ok('and differs from the grid without it', Math.abs(sb.mod.scoreBreedGrid(without, plan.target) - score) > 1e-12);
	sb.mod.replan();
	near('re-planning the same plot gives the same score', sb.mod.getPlan().score, score, 1e-12);
})();

(function () {
	// Fallback: the seedling is gone before it is banked.
	var sb = sprouted();
	sb.M.plot[2][2] = [0, 0];
	sb.mod.runStepNow();
	var plan = sb.mod.getPlan();
	eq('losing the seedling falls back to queenbeet', plan.target, 'queenbeet');
	ok('with nothing protected any more', !(plan.protect && plan.protect.length));
	ok('and the plain status again', !/protecting/.test(sb.mod.getStatus()), sb.mod.getStatus());
})();

(function () {
	// Banked at maturity: harvested, unlocked, and the next target stays.
	var sb = sprouted();
	var next = sb.mod.getPlan().target;
	sb.M.plot[2][2][1] = Math.ceil(sb.M.plants.queenbeet.mature);
	sb.mod.runStepNow();
	ok('the matured seedling is banked', !!sb.M.plants.queenbeet.unlocked);
	ok('the status of that step no longer names it', !/protecting/.test(sb.mod.getStatus()), sb.mod.getStatus());
	sb.mod.runStepNow();
	var plan = sb.mod.getPlan();
	ok('queenbeet is no longer a target (' + plan.target + ')', plan.target !== 'queenbeet');
	ok('and nothing is protected', !(plan.protect && plan.protect.length));
	eq('the next target carries on', plan.target, next);
})();

(function () {
	// The switch asks about clearing like any other layout change.
	var sb = inTheWay();
	sb.mod.decide('keep');
	eq('the answer holds for the queenbeet layout', sb.mod.getClearance(), 'keep');
	sb.plant('queenbeet', 0, 0, 1);
	sb.mod.runStepNow();
	ok('the target moved on', sb.mod.getPlan().target !== 'queenbeet');
	if (sb.mod.getRemovals().length) eq('the new layout asks again', sb.mod.getClearance(), 'ask');
	else eq('the new layout has its own answer slot', sb.mod.getClearance(), 'ask');
	eq('and nothing was uprooted before the answer', cloverLeft(sb), 4);
})();

(function () {
	// Auto mode: the assistant's own pick is secured the same way.
	var sb = fresh({seed: 402, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.replan();
	var first = sb.mod.getPlan().target;
	ok('auto picks a target (' + first + ')', !!first);
	sb.plant(first, 3, 3, 1);
	sb.mod.runStepNow();
	var plan = sb.mod.getPlan();
	ok('auto moves on once its pick sprouts (' + plan.target + ')', plan.target && plan.target !== first);
	ok('and protects it', protectedAt(plan, first, 3, 3));
})();

/**
 * Cheapcap (crumbspore + shimmerlily) secured by a seedling, glovemorel
 * (crumbspore + thumbcorn) next. Both can be contaminated, and the next
 * layout wants crumbspore - the one contagious parent.
 */
function guarded() {
	var sb = fresh({seed: 403, level: 9, cookies: 1e30, cookiesPs: 1});
	var keep = {cheapcap: 1, glovemorel: 1};
	sb.unlock(allSeeds(sb).filter(function (k) { return !keep[k]; }));
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('cheapcap');
	sb.mod.getSettings().askBeforeClearing = false;
	sb.plant('cheapcap', 2, 2, 1);
	sb.mod.replan();
	return sb;
}

var CARDINAL = [[2, 1], [2, 3], [1, 2], [3, 2]];

(function () {
	var sb = guarded();
	var plan = sb.mod.getPlan();
	eq('cheapcap secured, glovemorel is next', plan.target, 'glovemorel');
	ok('cheapcap is protected', protectedAt(plan, 'cheapcap', 2, 2));
	var crumbs = 0, edge = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (plan.grid[y][x] === 'crumbspore') crumbs++;
	CARDINAL.forEach(function (c) { if (plan.grid[c[1]][c[0]] === 'crumbspore') edge++; });
	ok('the layout uses crumbspore (' + crumbs + ' tiles)', crumbs > 0);
	eq('but never on an edge of the seedling', edge, 0);
})();

(function () {
	// A crumbspore that shows up on an edge is cleared whatever its age.
	var sb = guarded();
	sb.plant('crumbspore', 2, 1, 0);
	sb.mod.runStepNow();
	ok('a crumbspore sprout on the edge is cleared', sb.M.plot[1][2][0] !== sb.M.plants.crumbspore.id + 1);
	// ...through the clearing question, like any removal.
	var sb2 = guarded();
	sb2.mod.getSettings().askBeforeClearing = true;
	sb2.plant('crumbspore', 2, 1, 0);
	sb2.mod.replan();
	ok('with the question on it is listed for removal', listed(sb2, 2, 1));
	sb2.mod.runStepNow();
	eq('and waits for the answer', sb2.M.plot[1][2][0], sb2.M.plants.crumbspore.id + 1);
})();

(function () {
	// Meddleweed on an edge is pulled at once, not left to ripen.
	var sb = guarded();
	sb.plant('meddleweed', 3, 2, 1);
	sb.plant('meddleweed', 3, 3, 1);           // diagonal: no contamination from there
	sb.mod.runStepNow();
	ok('a young weed on an edge is pulled', sb.M.plot[2][3][0] !== sb.M.plants.meddleweed.id + 1);
	eq('one on a diagonal is left to ripen', sb.M.plot[3][3][0], sb.M.plants.meddleweed.id + 1);
})();

(function () {
	// A noContam seedling (queenbeet) needs no guard: its edges stay plannable.
	var sb = sprouted();
	var guard = sb.mod.getPlan().guard || {};
	eq('an immune seedling has no guarded tiles', Object.keys(guard).length, 0);
})();

(function () {
	// Protection over many real garden steps: the seedling either survives to
	// be banked or is the target again - it is never cleared by the mod.
	var sb = guarded();
	var id = sb.M.plants.cheapcap.id + 1, gone = false;
	for (var i = 0; i < 400 && !sb.M.plants.cheapcap.unlocked; i++) {
		sb.step();
		var plan = sb.mod.getPlan(), g = plan && plan.grid;
		if (sb.M.plot[2][2][0] !== id) { gone = true; break; }
		if (g) CARDINAL.forEach(function (c) {
			var t = sb.M.plot[c[1]][c[0]];
			if (t[0] && sb.M.plantsById[t[0] - 1].key === 'crumbspore' && sb.M.plantsById[t[0] - 1].unlocked &&
				t[1] >= sb.M.plantsById[t[0] - 1].mature) gone = 'mature crumbspore on edge at step ' + i;
		});
		if (gone) break;
	}
	ok('the seedling grows up undisturbed and is banked', sb.M.plants.cheapcap.unlocked && !gone, String(gone));
})();

/* ------------------------------------------------------------------ *
 * 14. Timed parent sowing (GG-3)
 *
 * Queenbeet wants chocoroot (mature in about 7 steps) and bakeberry (about
 * 34). Chocoroot is sown so it matures with the bakeberry, not 27 steps early.
 * ------------------------------------------------------------------ */
console.log('\ntimed sowing');

function queenbeetPlot(seed) {
	var sb = fresh({seed: seed || 501, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(QUEENBEET_PARENTS);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.getSettings().askBeforeClearing = false;
	sb.mod.replan();
	return sb;
}

function countOnPlot(sb, key) {
	var n = 0, id = sb.M.plants[key].id + 1;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (sb.M.plot[y][x][0] === id) n++;
	return n;
}

function countInGrid(grid, key) {
	var n = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) if (grid[y][x] === key) n++;
	return n;
}

(function () {
	var sb = queenbeetPlot();
	var plan = sb.mod.getPlan();
	eq('the fast parent is timed against the slow one', JSON.stringify(plan.timing), '{"chocoroot":"bakeberry"}');
	sb.mod.runStepNow();
	eq('the slow parent is sown at once', countOnPlot(sb, 'bakeberry'), countInGrid(plan.grid, 'bakeberry'));
	eq('the fast parent waits', countOnPlot(sb, 'chocoroot'), 0);
	ok('and the status says why', /wait to mature with the Bakeberry/.test(sb.mod.getStatus()), sb.mod.getStatus());

	// Bring the bakeberries to within a chocoroot's growth of maturity.
	var M = sb.M, bb = M.plants.bakeberry, cr = M.plants.chocoroot;
	var crSteps = Math.ceil(Math.ceil(cr.mature) / (cr.ageTick + cr.ageTickR / 2));
	var bbStep = bb.ageTick + bb.ageTickR / 2;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (M.plot[y][x][0] === bb.id + 1) M.plot[y][x][1] = Math.ceil(bb.mature) - Math.floor(bbStep * (crSteps + 3));
	}
	sb.mod.runStepNow();
	eq('still too early, it still waits', countOnPlot(sb, 'chocoroot'), 0);
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (M.plot[y][x][0] === bb.id + 1) M.plot[y][x][1] = Math.ceil(bb.mature) - Math.floor(bbStep * (crSteps - 1));
	}
	sb.mod.runStepNow();
	eq('once the windows line up it is sown', countOnPlot(sb, 'chocoroot'), countInGrid(plan.grid, 'chocoroot'));
})();

(function () {
	// A slow parent already mature: the fast one goes straight in.
	var sb = queenbeetPlot(502);
	var grid = sb.mod.getPlan().grid;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (grid[y][x] === 'bakeberry') sb.plant('bakeberry', x, y, 60);
	}
	sb.mod.runStepNow();
	eq('next to a mature slow parent the fast one is sown at once',
		countOnPlot(sb, 'chocoroot'), countInGrid(grid, 'chocoroot'));
})();

(function () {
	// Timing is part of the score, and can be turned off whole.
	var sb = queenbeetPlot(503);
	var timed = sb.mod.getPlan();
	near('the plan scores its grid with timing', sb.mod.scoreBreedGrid(timed.grid, 'queenbeet'), timed.score, 1e-12);
	sb.mod.setTimedSowing(false);
	sb.mod.replan();
	var plain = sb.mod.getPlan();
	eq('with timing off there is nothing to time', plain.timing, null);
	ok('and the scores differ (' + timed.score.toFixed(4) + ' timed, ' + plain.score.toFixed(4) + ' not)',
		Math.abs(timed.score - plain.score) > 1e-9);
	sb.mod.runStepNow();
	ok('and everything is sown at once', countOnPlot(sb, 'chocoroot') > 0);
	sb.mod.setTimedSowing(true);
})();

(function () {
	// A single-parent recipe has nothing to time.
	var sb = fresh({seed: 504, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(['bakerWheat']);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('thumbcorn');
	eq('a one-parent recipe is not timed', sb.mod.replan().timing, null);
})();

/* ------------------------------------------------------------------ *
 * 15. Switching soil automatically (GG-3)
 * ------------------------------------------------------------------ */
console.log('\nautomatic soil');

function soilPlot(opts) {
	opts = opts || {};
	var sb = fresh({seed: opts.seed || 601, level: 9, cookies: 1e30, cookiesPs: 1,
		amount: opts.amount === undefined ? 400 : opts.amount});
	sb.unlock(QUEENBEET_PARENTS);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('queenbeet');
	sb.mod.getSettings().askBeforeClearing = false;
	if (opts.auto !== false) sb.mod.getSettings().autoSoil = true;
	sb.mod.replan();
	return sb;
}

function soilKey(sb) { return sb.M.soilsById[sb.M.soil].key; }

/** Every planned parent on its tile, at the given age. */
function sowAll(sb, age) {
	var grid = sb.mod.getPlan().grid;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (grid[y][x]) sb.plant(grid[y][x], x, y, age);
	}
}

(function () {
	var sb = soilPlot({auto: false});
	eq('the setting is off by default', fresh().mod.getSettings().autoSoil, false);
	for (var i = 0; i < 30; i++) sb.step();
	eq('with it off the soil is never changed', soilKey(sb), 'dirt');
	eq('and there is no decision', sb.mod.getSoilDecision(), null);
})();

(function () {
	var sb = soilPlot();
	var d = sb.mod.getSoilDecision();
	eq('with no parent mature it wants fertilizer', d.soil, 'fertilizer');
	eq('because nothing can land yet', d.why, 'no parent mature yet');
	sb.mod.runStepNow();
	eq('and switches to it', soilKey(sb), 'fertilizer');
	ok('through the game\'s own control, which starts the cooldown',
		sb.M.nextSoil > sb.ctx.Date.now() + 9 * 60000, 'nextSoil ' + sb.M.nextSoil);
	eq('and the game\'s step length follows', sb.M.stepT, 3 * 60);
	ok('the status says so', /soil: fertilizer/.test(sb.mod.getStatus()), sb.mod.getStatus());
})();

(function () {
	var sb = soilPlot();
	sowAll(sb, 60);                                   // every parent mature
	ok('wood chips expect more (' + sb.mod.getSoilYield('woodchips', 'queenbeet').toFixed(3) + ' vs ' +
		sb.mod.getSoilYield('fertilizer', 'queenbeet').toFixed(3) + ')',
		sb.mod.getSoilYield('woodchips', 'queenbeet') > sb.mod.getSoilYield('fertilizer', 'queenbeet'));
	eq('so it wants wood chips', sb.mod.getSoilDecision().soil, 'woodchips');
})();

(function () {
	// Cooldown: fertilizer first, then parents mature - the swap waits.
	var sb = soilPlot();
	sb.mod.runStepNow();
	eq('fertilizer first', soilKey(sb), 'fertilizer');
	var until = sb.M.nextSoil;
	sowAll(sb, 60);
	sb.mod.runStepNow();
	eq('wood chips wanted but the cooldown holds', soilKey(sb), 'fertilizer');
	ok('the status says it is next', /soil: wood chips next/.test(sb.mod.getStatus()), sb.mod.getStatus());
	var switchedAt = null;
	for (var i = 0; i < 8 && soilKey(sb) !== 'woodchips'; i++) {
		sowAll(sb, 60);
		sb.step();
		if (soilKey(sb) === 'woodchips') switchedAt = sb.ctx.Date.now();
	}
	eq('it switches once the cooldown is over', soilKey(sb), 'woodchips');
	ok('and not before', switchedAt !== null && switchedAt >= until);
	ok('the status says it switched, not that it is next', /soil: wood chips \(switched\)|soil: wood chips \(parents/.test(sb.mod.getStatus()) &&
		!/wood chips next/.test(sb.mod.getStatus()), sb.mod.getStatus());
})();

(function () {
	var sb = soilPlot({amount: 100});
	sowAll(sb, 60);
	var d = sb.mod.getSoilDecision();
	eq('below 300 farms wood chips are never picked', d.soil, 'fertilizer');
	sb.mod.runStepNow();
	eq('fertilizer is all it can use', soilKey(sb), 'fertilizer');

	var sb2 = soilPlot({amount: 40});
	sb2.mod.runStepNow();
	eq('below 50 farms nothing is switched', soilKey(sb2), 'dirt');
	ok('and the status says why', /needs 50 farms/.test(sb2.mod.getStatus()), sb2.mod.getStatus());
})();

(function () {
	// Only Breed switches soil, and leaving it does not switch back.
	var sb = soilPlot();
	sb.mod.runStepNow();
	eq('Breed put fertilizer down', soilKey(sb), 'fertilizer');
	['boost', 'plant', 'unlocks', 'tend'].forEach(function (mode) {
		sb.mod.setMode(mode);
		for (var i = 0; i < 6; i++) sb.step();
		eq(mode + ' leaves the soil alone', soilKey(sb), 'fertilizer');
	});
	sb.mod.setMode('breed');
	sb.mod.getSettings().autoSoil = false;
	sb.mod.replan();
	sowAll(sb, 60);
	for (var i = 0; i < 6; i++) sb.step();
	eq('turning the setting off leaves it where it is', soilKey(sb), 'fertilizer');
})();

(function () {
	// A nursery is not a breed layout: no soil decision. Same collection as
	// the nursery test above: only the fungus branch is left.
	var sb = fresh({seed: 12, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.mod.getSettings().autoSoil = true;
	sb.unlock(['bakerWheat', 'thumbcorn', 'cronerice', 'gildmillet', 'clover',
		'goldenClover', 'shimmerlily', 'elderwort', 'bakeberry']);
	sb.clear();
	sb.mod.setMode('breed');
	sb.mod.setTarget('');
	var plan = sb.mod.replan();
	ok('the plot is a nursery', !!plan && plan.nursery === true);
	eq('there is no soil decision', sb.mod.getSoilDecision(), null);
	for (var i = 0; i < 6; i++) sb.step();
	eq('the nursery does not touch the soil', soilKey(sb), 'dirt');
})();

/* ------------------------------------------------------------------ *
 * 16. Immortals on the plot are planned around (GG-3)
 *
 * Nothing clears an immortal, so a layout that draws a parent on its tile
 * never gets that parent - on one benchmark seed every chocoroot tile of a
 * drowsyfern layout sat on elderwort and the recipe could never land.
 * ------------------------------------------------------------------ */
console.log('\nimmortals on the plot');

(function () {
	var sb = queenbeetPlot(701);
	var before = sb.mod.getPlan(), spots = [];
	for (var y = 0; y < 6 && spots.length < 3; y++) for (var x = 0; x < 6 && spots.length < 3; x++) {
		if (before.grid[y][x] === 'chocoroot' || before.grid[y][x] === 'bakeberry') spots.push([x, y]);
	}
	sb.unlock(['elderwort']);
	spots.forEach(function (s) { sb.plant('elderwort', s[0], s[1], 95); });
	sb.mod.runStepNow();
	var plan = sb.mod.getPlan();
	ok('an elderwort appearing re-plans', plan.key !== before.key);
	var held = 0;
	spots.forEach(function (s) { if (plan.grid[s[1]][s[0]] === 'elderwort') held++; });
	eq('its tiles hold the elderwort in the layout', held, spots.length);
	var parents = 0;
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		var t = sb.M.plot[y][x];
		if (t[0] && sb.M.plantsById[t[0] - 1].immortal &&
			(plan.grid[y][x] === 'chocoroot' || plan.grid[y][x] === 'bakeberry')) parents++;
	}
	eq('no parent is ever planned on an immortal', parents, 0);
	ok('the layout still has both parents', countInGrid(plan.grid, 'chocoroot') > 0 && countInGrid(plan.grid, 'bakeberry') > 0);
	eq('and the elderwort is still there', countOnPlot(sb, 'elderwort'), spots.length);
})();

(function () {
	// A wall of elderwort over every tile the old layout used for a parent:
	// the recipe still gets parents, on the free tiles.
	var sb = queenbeetPlot(702);
	var before = sb.mod.getPlan();
	sb.unlock(['elderwort']);
	for (var y = 0; y < 6; y++) for (var x = 0; x < 6; x++) {
		if (before.grid[y][x] === 'chocoroot') sb.plant('elderwort', x, y, 95);
	}
	sb.mod.replan();
	var plan = sb.mod.getPlan();
	ok('chocoroot moves to tiles it can actually have (' + countInGrid(plan.grid, 'chocoroot') + ')',
		countInGrid(plan.grid, 'chocoroot') > 0);
	ok('and the layout still scores', plan.score > 0, 'score ' + plan.score);
})();

(function () {
	// The library defaults are about the recipe, not today's plot.
	var sb = queenbeetPlot(703);
	sb.unlock(['elderwort']);
	sb.plant('elderwort', 0, 0, 95);
	sb.mod.replan();
	ok('the plan key names the elderwort', /:stay:elderwort@0,0/.test(sb.mod.getPlan().key), sb.mod.getPlan().key);
	ok('a linked layout still links by the recipe key', !/:stay:/.test(sb.mod.getPlan().recipeKey));
})();

/* ------------------------------------------------------------------ *
 * 17. A banked meddleweed is sown, not waited for
 *
 * The nursery used to clear the plot and wait for a wild weed even with the
 * seed in the bank, and whether it did depended on the soil in place.
 * ------------------------------------------------------------------ */
console.log('\nnursery with meddleweed banked');

function sownNursery(soil) {
	var sb = fresh({seed: 5, level: 9, cookies: 1e30, cookiesPs: 1});
	sb.unlock(['bakerWheat', 'thumbcorn', 'cronerice', 'gildmillet', 'clover',
		'shimmerlily', 'elderwort', 'meddleweed']);
	sb.clear();
	sb.M.soil = sb.M.soils[soil || 'dirt'].id;
	sb.mod.setMode('breed');
	sb.mod.setTarget('');
	sb.mod.replan();
	return sb;
}

['dirt', 'fertilizer', 'clay', 'pebbles', 'woodchips'].forEach(function (soil) {
	var sb = sownNursery(soil);
	sb.mod.runStepNow();
	eq('on ' + soil + ' every tile is sown with meddleweed', countOnPlot(sb, 'meddleweed'), 36);
	ok('and the status does not claim to wait for one', !/waiting for meddleweed|can sprout/.test(sb.mod.getStatus()),
		sb.mod.getStatus());
});

(function () {
	var sb = sownNursery();
	sb.plant('clover', 2, 2, 1);
	sb.mod.replan();
	eq('a young plant is not asked about: the plot need not be bare', sb.mod.getRemovals().length, 0);

	sb = sownNursery();
	sb.mod.getSettings().pullWeeds = false;
	sb.plant('meddleweed', 0, 0, 95);
	sb.plant('meddleweed', 3, 3, 60);
	sb.mod.runStepNow();
	ok('a ripe weed is uprooted for its spore', sb.M.plot[0][0][1] < 95, JSON.stringify(sb.M.plot[0][0]));
	eq('an unripe one is left to ripen', sb.M.plot[3][3][1], 60);
})();

(function () {
	var sb = sownNursery();
	sb.plant('brownMold', 2, 2, 5);
	sb.plant('meddleweed', 2, 1, 60);
	sb.mod.replan();
	var plan = sb.mod.getPlan();
	ok('a dropped spore is protected', plan.protect.some(function (p) { return p.key === 'brownMold'; }),
		JSON.stringify(plan.protect));
	ok('no weed is planned on its edges', plan.grid[1][2] !== 'meddleweed' && plan.grid[3][2] !== 'meddleweed' &&
		plan.grid[2][1] !== 'meddleweed' && plan.grid[2][3] !== 'meddleweed');
	sb.mod.runStepNow();
	ok('and the one standing there is pulled', sb.M.plot[1][2][1] !== 60, JSON.stringify(sb.M.plot[1][2]));
})();

(function () {
	var sb = sownNursery();
	for (var i = 0; i < 200; i++) sb.step();
	ok('the spores get banked', !!sb.M.plants.brownMold.unlocked && !!sb.M.plants.crumbspore.unlocked);
})();

/* ------------------------------------------------------------------ */
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);

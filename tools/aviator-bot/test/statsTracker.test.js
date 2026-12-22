'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const StatsTracker = require('../game/statsTracker');

test('tracks wins and losses in canonical fixed-point strings', () => {
  const tracker = new StatsTracker();
  tracker.addTrade({ profit: '2.25000000', loss: '0.00000000', won: true });
  tracker.addTrade({ profit: '0.00000000', loss: '-1.50000000', won: false });

  const stats = tracker.getStats();
  assert.equal(stats.totalTrades, 2);
  assert.equal(stats.winningTrades, 1);
  assert.equal(stats.losingTrades, 1);
  assert.equal(stats.totalProfit, '2.25000000');
  assert.equal(stats.totalLoss, '-1.50000000');
  assert.equal(stats.netProfit, '0.75000000');
  assert.equal(stats.winRate, 50);
});

test('largest results and averages use exact strings', () => {
  const tracker = new StatsTracker();
  tracker.addTrade({ profit: '2.25000000', loss: '0.00000000', won: true });
  tracker.addTrade({ profit: '0.00000000', loss: '-1.50000000', won: false });

  const stats = tracker.getStats();
  assert.equal(stats.largestWin, '2.25000000');
  assert.equal(stats.largestLoss, '-1.50000000');
  assert.equal(stats.averageWin, '2.25000000');
  assert.equal(stats.averageLoss, '-1.50000000');
});

test('tracks streaks from the ledger', () => {
  const tracker = new StatsTracker();
  tracker.addTrade({ profit: '1.00000000', loss: '0.00000000', won: true });
  tracker.addTrade({ profit: '1.00000000', loss: '0.00000000', won: true });
  tracker.addTrade({ profit: '0.00000000', loss: '-1.00000000', won: false });

  const stats = tracker.getStats();
  assert.equal(stats.longestWinStreak, 2);
  assert.equal(stats.longestLossStreak, 1);
  assert.equal(tracker.currentStreak, -1);
});

test('empty and reset ledgers report zeros, never NaN', () => {
  const tracker = new StatsTracker();
  assert.equal(tracker.getStats().winRate, 0);
  assert.equal(tracker.getStats().averageWin, '0.00000000');
  assert.equal(tracker.getStats().averageLoss, '0.00000000');

  tracker.addTrade({ profit: '1.00000000', loss: '0.00000000', won: true });
  tracker.reset();
  assert.equal(tracker.getStats().totalTrades, 0);
  assert.equal(tracker.getStats().netProfit, '0.00000000');
});

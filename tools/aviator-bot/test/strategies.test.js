'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const BettingStrategy = require('../game/strategies');
const config = require('../util/config');

const base = () => ({
  initialBet: 1,
  minBet: 1,
  maxBet: 10,
  targetMultiplier: 1.5,
  stopLoss: 10,
  takeProfit: 20,
  martingaleMultiplier: 2
});

test('validates strategy configuration', () => {
  assert.throws(() => new BettingStrategy({ ...base(), initialBet: 0 }), RangeError);
  assert.throws(() => new BettingStrategy({ ...base(), targetMultiplier: 1 }), RangeError);
  assert.throws(() => new BettingStrategy({ ...base(), martingaleMultiplier: 0 }), RangeError);
  assert.throws(() => new BettingStrategy({ ...base(), maxBet: 0.5 }), RangeError);
});

test('presets keep the five consecutive-loss default', () => {
  const strategy = new BettingStrategy(config.BETTING_STRATEGIES.CONSERVATIVE);
  assert.equal(strategy.maxConsecutiveLosses, 5);
  assert.equal(strategy.initialBet, '1.00000000');
});

test('martingale progression uses fixed-point stakes and respects maxBet', () => {
  const strategy = new BettingStrategy(base());
  assert.equal(strategy.calculateNextBet(), '1.00000000');
  strategy.recordResult(false);
  assert.equal(strategy.calculateNextBet(), '2.00000000');
  strategy.recordResult(false);
  assert.equal(strategy.calculateNextBet(), '4.00000000');
  strategy.recordResult(false);
  assert.equal(strategy.calculateNextBet(), '8.00000000');
  strategy.recordResult(false);
  assert.equal(strategy.calculateNextBet(), '10.00000000');
});

test('wins reset the stake and the loss streak', () => {
  const strategy = new BettingStrategy(base());
  strategy.recordResult(false);
  strategy.recordResult(true);
  assert.equal(strategy.currentBet, '1.00000000');
  assert.equal(strategy.consecutiveWins, 1);
  assert.equal(strategy.consecutiveLosses, 0);
});

test('stop-loss and take-profit apply to net cash flow', () => {
  const strategy = new BettingStrategy(base());
  assert.ok(strategy.shouldStopTrading({ netProfit: '-10.00000000', totalTrades: 1 }));
  assert.ok(strategy.shouldStopTrading({ netProfit: '20.00000000', totalTrades: 1 }));
  assert.ok(!strategy.shouldStopTrading({ netProfit: '0.00000000', totalTrades: 1 }));
});

test('streak and trade-count limits are configurable', () => {
  const wins = new BettingStrategy({ ...base(), maxConsecutiveWins: 1 });
  wins.recordResult(true);
  assert.ok(wins.shouldStopTrading({ netProfit: '0.00000000', totalTrades: 1 }));

  const losses = new BettingStrategy({ ...base(), maxConsecutiveLosses: 2 });
  losses.recordResult(false);
  losses.recordResult(false);
  assert.ok(losses.shouldStopTrading({ netProfit: '0.00000000', totalTrades: 2 }));

  const trades = new BettingStrategy({ ...base(), maxTrades: 2 });
  assert.ok(trades.shouldStopTrading({ netProfit: '0.00000000', totalTrades: 2 }));
});

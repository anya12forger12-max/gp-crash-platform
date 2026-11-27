'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const BetManager = require('../game/betManager');
const BettingStrategy = require('../game/strategies');
const StatsTracker = require('../game/statsTracker');
const config = require('../util/config');

const strategyConfig = () => ({
  initialBet: 1.5,
  minBet: 1,
  maxBet: 10,
  targetMultiplier: 2,
  stopLoss: 100,
  takeProfit: 100,
  martingaleMultiplier: 2
});

function setup() {
  const strategy = new BettingStrategy(strategyConfig());
  const stats = new StatsTracker();
  const manager = new BetManager(config, strategy, stats);
  manager.isWaitingForResult = true;
  manager.currentBet = { amount: '1.50000000', targetMultiplier: 2, timestamp: Date.now() };
  return { manager, strategy, stats };
}

function frameWith({ payout = '₹3.75', stake = '1.50000000', click = { clicked: true, reason: null }, cashoutMultiplier = 2.5, bubble = null } = {}) {
  let clicks = 0;
  return {
    evaluate: async (fn, ...args) => {
      if (args.length === 2) {
        return clicks > 0 ? { payout, stake } : { payout: null, stake: null };
      }
      if (args[0] === config.SELECTORS.GAME.CASHOUT_BUTTON) {
        clicks++;
        return click;
      }
      if (args[0] === config.SELECTORS.GAME.CASHOUT_MULTIPLIER) return cashoutMultiplier;
      if (args[0] === config.SELECTORS.GAME.BUBBLE_MULTIPLIER) return bubble;
      throw new Error(`Unexpected selector: ${args[0]}`);
    }
  };
}

test('cash-out books the confirmed payout and stake, not the projection', async () => {
  const { manager, strategy, stats } = setup();
  const trade = await manager.executeCashout(frameWith());

  assert.equal(trade.multiplier, '2.50000000');
  assert.equal(trade.profit, '2.25000000');
  assert.equal(trade.payout, '3.75000000');
  assert.equal(stats.getStats().netProfit, '2.25000000');
  assert.equal(strategy.consecutiveWins, 1);
  assert.equal(manager.isWaitingForResult, false);
});

test('missing confirmed payout records a conservative loss and clears the pending bet', async () => {
  const { manager, strategy, stats } = setup();
  const trade = await manager.executeCashout(frameWith({ payout: null }));

  assert.equal(trade.won, false);
  assert.equal(trade.unconfirmed, true);
  assert.equal(stats.getStats().totalTrades, 1);
  assert.equal(stats.getStats().netProfit, '-1.50000000');
  assert.equal(strategy.consecutiveLosses, 1);
  assert.equal(manager.isWaitingForResult, false);
});

test('a disabled cash-out button is not clicked and does not book a trade', async () => {
  const { manager, stats } = setup();
  const trade = await manager.executeCashout(frameWith({ click: { clicked: false, reason: 'disabled' } }));

  assert.equal(trade, false);
  assert.equal(stats.getStats().totalTrades, 0);
  assert.equal(manager.isWaitingForResult, true);
});

test('payout below stake is recorded as a loss', async () => {
  const { manager, strategy, stats } = setup();
  const trade = await manager.executeCashout(frameWith({ payout: '1.00000000', stake: '1.50000000' }));

  assert.equal(trade.won, false);
  assert.equal(trade.multiplier, '0.66666667');
  assert.equal(trade.loss, '-0.50000000');
  assert.equal(stats.getStats().losingTrades, 1);
  assert.equal(strategy.consecutiveLosses, 1);
});

test('crash loses exactly the placed stake', () => {
  const { manager, strategy, stats } = setup();
  const trade = manager.handleGameCrash(1.01);

  assert.equal(trade.loss, '-1.50000000');
  assert.equal(trade.profit, '0.00000000');
  assert.equal(stats.getStats().netProfit, '-1.50000000');
  assert.equal(strategy.consecutiveLosses, 1);
});

test('checkCashout waits for the strategy target multiplier', async () => {
  const below = setup();
  const frame = frameWith();
  frame.evaluate = async (fn, ...args) => {
    if (args[0] === config.SELECTORS.GAME.CASHOUT_MULTIPLIER) return 1.9;
    if (args[0] === config.SELECTORS.GAME.BUBBLE_MULTIPLIER) return null;
    throw new Error('cash-out should not have executed');
  };
  assert.equal(await below.manager.checkCashout(frame), false);
  assert.equal(below.stats.getStats().totalTrades, 0);

  const atTarget = setup();
  const trade = await atTarget.manager.checkCashout(frameWith());
  assert.equal(trade.multiplier, '2.50000000');
});

test('the bubble multiplier is a fallback when the cash-out label is absent', async () => {
  const { manager } = setup();
  const trade = await manager.checkCashout(frameWith({
    cashoutMultiplier: null,
    bubble: '2.75x',
    payout: '4.12500000',
    stake: '1.50000000'
  }));

  assert.equal(trade.multiplier, '2.75000000');
});

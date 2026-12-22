'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const GameMonitor = require('../game/gameMonitor');
const BettingStrategy = require('../game/strategies');
const config = require('../util/config');

const strategyConfig = () => ({
  initialBet: 1,
  minBet: 1,
  maxBet: 10,
  targetMultiplier: 2,
  stopLoss: 1,
  takeProfit: 100,
  martingaleMultiplier: 2,
  averageMultiplierThreshold: 1.5
});

function fakePage({ multiplier = 1.4, betButton = {}, balance = 100 } = {}) {
  const button = { exists: true, visible: true, disabled: false, ...betButton };
  const frame = {
    waitForSelector: async () => {},
    evaluate: async (fn, selector) => {
      if (selector === config.SELECTORS.GAME.BUBBLE_MULTIPLIER) return multiplier;
      if (selector === config.SELECTORS.GAME.BET_BUTTON) return button;
      if (selector === config.SELECTORS.GAME.BALANCE) return balance;
      if (selector === config.SELECTORS.GAME.CASHOUT_MULTIPLIER) return null;
      throw new Error(`Unexpected selector: ${selector}`);
    }
  };
  return { frames: () => [frame], frame };
}

function monitorWith(page, strategy) {
  const monitor = new GameMonitor(page, config, strategy || new BettingStrategy(strategyConfig()));
  let bets = 0;
  monitor.betManager.placeBet = async () => {
    bets++;
    return true;
  };
  return { monitor, bets: () => bets };
}

test('the injected strategy is shared with the bet manager', () => {
  const strategy = new BettingStrategy(strategyConfig());
  const monitor = new GameMonitor(fakePage(), config, strategy);
  assert.strictEqual(monitor.strategy, strategy);
  assert.strictEqual(monitor.betManager.strategy, strategy);
});

test('places a bet when the average and button conditions allow it', async () => {
  const { monitor, bets } = monitorWith(fakePage());
  monitor.multiplierHistory = [1.2, 1.3];

  await monitor.monitorGame();

  assert.equal(bets(), 1);
  assert.equal(monitor.gameState.betPlaced, true);
});

test('a stop rule prevents further bets', async () => {
  const { monitor, bets } = monitorWith(fakePage());
  monitor.multiplierHistory = [1.2, 1.3];
  monitor.statsTracker.addTrade({ profit: '0.00000000', loss: '-2.00000000', won: false });

  await monitor.monitorGame();

  assert.equal(monitor.stopped, true);
  assert.equal(bets(), 0);
});

test('empty history never turns into NaN or a bet', async () => {
  const { monitor, bets } = monitorWith(fakePage({ multiplier: null }));

  await monitor.monitorGame();

  assert.equal(Number.isNaN(monitor.calculateAverageMultiplier()), false);
  assert.equal(monitor.calculateAverageMultiplier(), 0);
  assert.equal(bets(), 0);
});

test('a new game after a crash books exactly the pending stake as a loss', async () => {
  const { monitor, bets } = monitorWith(fakePage({ multiplier: 3 }));
  monitor.previousMultiplier = 2;
  monitor.betManager.isWaitingForResult = true;
  monitor.betManager.currentBet = { amount: '1.00000000', targetMultiplier: 2 };

  await monitor.monitorGame();

  assert.equal(monitor.statsTracker.getStats().totalTrades, 1);
  assert.equal(monitor.statsTracker.getStats().totalLoss, '-1.00000000');
  assert.equal(bets(), 0);
});

test('cash-out is checked even when the crash bubble is absent', async () => {
  const { monitor } = monitorWith(fakePage({ multiplier: null }));
  let checks = 0;
  monitor.betManager.isWaitingForResult = true;
  monitor.betManager.checkCashout = async () => {
    checks++;
    return false;
  };

  await monitor.monitorGame();

  assert.equal(checks, 1);
});

'use strict';

const money = require('../util/money');

function requireNumber(name, value, options = {}) {
    const { min = 0, allowInfinity = false, integer = false, required = true } = options;
    if (value === undefined || value === null || value === '') {
        if (required) throw new TypeError(`${name} is required`);
        return undefined;
    }
    if (value === Infinity && allowInfinity) return Infinity;
    const number = Number(value);
    if (!Number.isFinite(number)) throw new TypeError(`${name} must be a finite number`);
    if (!integer && min !== undefined && number <= min) {
        throw new RangeError(`${name} must be greater than ${min}`);
    }
    if (integer && (!Number.isInteger(number) || number < 1)) {
        throw new RangeError(`${name} must be a positive integer`);
    }
    return number;
}

class BettingStrategy {
    constructor(config = {}) {
        const initialBet = requireNumber('initialBet', config.initialBet, { min: 0 });
        const minBet = requireNumber('minBet', config.minBet, { min: 0 });
        const maxBet = requireNumber('maxBet', config.maxBet, { min: 0 });
        const martingaleMultiplier = config.martingaleMultiplier === undefined
            ? 2
            : requireNumber('martingaleMultiplier', config.martingaleMultiplier, { min: 0 });
        if (money.lt(maxBet, minBet)) throw new RangeError('maxBet must be at least minBet');
        if (money.lt(martingaleMultiplier, 1)) {
            throw new RangeError('martingaleMultiplier must be at least 1');
        }

        this.initialBetUnits = money.parse(money.format(money.fromNumber(initialBet)));
        this.currentBetUnits = this.initialBetUnits;
        this.minBetUnits = money.parse(money.format(money.fromNumber(minBet)));
        this.maxBetUnits = money.parse(money.format(money.fromNumber(maxBet)));
        this.martingaleUnits = money.parse(money.format(money.fromNumber(martingaleMultiplier)));

        this.targetMultiplier = requireNumber('targetMultiplier', config.targetMultiplier, { min: 1 });
        this.targetMultiplierUnits = money.parse(money.format(money.fromNumber(this.targetMultiplier)));
        this.stopLoss = requireNumber('stopLoss', config.stopLoss, { min: 0 });
        this.takeProfit = requireNumber('takeProfit', config.takeProfit, { min: 0 });
        this.stopLossUnits = money.parse(money.format(money.fromNumber(this.stopLoss)));
        this.takeProfitUnits = money.parse(money.format(money.fromNumber(this.takeProfit)));

        this.averageMultiplierThreshold = config.averageMultiplierThreshold === undefined
            ? 1.5
            : requireNumber('averageMultiplierThreshold', config.averageMultiplierThreshold, { min: 0 });

        // Limits are configurable; the pre-sets keep the original 5-loss stop.
        this.maxConsecutiveWins = config.maxConsecutiveWins === undefined
            ? Infinity
            : requireNumber('maxConsecutiveWins', config.maxConsecutiveWins, { allowInfinity: true, integer: true });
        this.maxConsecutiveLosses = config.maxConsecutiveLosses === undefined
            ? 5
            : requireNumber('maxConsecutiveLosses', config.maxConsecutiveLosses, { allowInfinity: true, integer: true });
        this.maxTrades = config.maxTrades === undefined
            ? Infinity
            : requireNumber('maxTrades', config.maxTrades, { allowInfinity: true, integer: true });

        this.consecutiveLosses = 0;
        this.consecutiveWins = 0;
    }

    get initialBet() { return money.format(this.initialBetUnits); }
    get currentBet() { return money.format(this.currentBetUnits); }
    get minBet() { return money.format(this.minBetUnits); }
    get maxBet() { return money.format(this.maxBetUnits); }
    get martingaleMultiplier() { return money.toNumber(this.martingaleUnits); }

    recordResult(won) {
        if (won === true) {
            this.consecutiveWins++;
            this.consecutiveLosses = 0;
            this.currentBetUnits = this.initialBetUnits;
        } else {
            this.consecutiveLosses++;
            this.consecutiveWins = 0;
            this.currentBetUnits = money.max(
                money.min(money.multiply(this.currentBetUnits, this.martingaleUnits), this.maxBetUnits),
                this.minBetUnits
            );
        }
    }

    calculateNextBet(lastResult = null) {
        if (lastResult) this.recordResult(lastResult.won === true);
        return money.format(this.currentBetUnits);
    }

    shouldStopTrading(stats = {}) {
        const net = money.parse(stats.netProfit || '0');
        return money.lte(net, -this.stopLossUnits)
            || money.gte(net, this.takeProfitUnits)
            || this.consecutiveWins >= this.maxConsecutiveWins
            || this.consecutiveLosses >= this.maxConsecutiveLosses
            || (stats.totalTrades || 0) >= this.maxTrades;
    }

    shouldBet(currentMultiplier) {
        return currentMultiplier === null || currentMultiplier === 0;
    }
}

module.exports = BettingStrategy;
module.exports.requireNumber = requireNumber;

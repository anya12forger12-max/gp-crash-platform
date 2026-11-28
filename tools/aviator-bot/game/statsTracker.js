'use strict';

const money = require('../util/money');

class StatsTracker {
    constructor() {
        this.reset();
    }

    reset() {
        this.trades = [];
        this.totalTrades = 0;
        this.winningTrades = 0;
        this.losingTrades = 0;
        // Ledgers stay in fixed-point units; getStats() publishes canonical strings.
        this.profitUnits = 0n;
        this.lossUnits = 0n;
        this.largestWinUnits = 0n;
        this.largestLossUnits = 0n;
        this.currentStreak = 0;
        this.longestWinStreak = 0;
        this.longestLossStreak = 0;
    }

    addTrade(trade) {
        this.trades.push(trade);
        this.totalTrades++;

        const profit = money.parse(trade.profit || '0');
        const loss = money.parse(trade.loss || '0');

        if (money.gt(profit, 0n)) {
            this.winningTrades++;
            this.profitUnits = money.add(this.profitUnits, profit);
            if (money.gt(profit, this.largestWinUnits)) this.largestWinUnits = profit;
            this.currentStreak = this.currentStreak > 0 ? this.currentStreak + 1 : 1;
            this.longestWinStreak = Math.max(this.longestWinStreak, this.currentStreak);
        } else {
            this.losingTrades++;
            this.lossUnits = money.add(this.lossUnits, loss);
            if (money.lt(loss, this.largestLossUnits)) this.largestLossUnits = loss;
            this.currentStreak = this.currentStreak < 0 ? this.currentStreak - 1 : -1;
            this.longestLossStreak = Math.min(this.longestLossStreak, this.currentStreak);
        }
    }

    getStats() {
        const netUnits = money.add(this.profitUnits, this.lossUnits);
        return {
            totalTrades: this.totalTrades,
            winningTrades: this.winningTrades,
            losingTrades: this.losingTrades,
            winRate: this.totalTrades ? (this.winningTrades / this.totalTrades) * 100 : 0,
            totalProfit: money.format(this.profitUnits),
            totalLoss: money.format(this.lossUnits),
            netProfit: money.format(netUnits),
            largestWin: money.format(this.largestWinUnits),
            largestLoss: money.format(this.largestLossUnits),
            averageWin: this.winningTrades
                ? money.format(money.divide(this.profitUnits, money.fromNumber(this.winningTrades)))
                : money.format(0n),
            averageLoss: this.losingTrades
                ? money.format(money.divide(this.lossUnits, money.fromNumber(this.losingTrades)))
                : money.format(0n),
            longestWinStreak: this.longestWinStreak,
            longestLossStreak: Math.abs(this.longestLossStreak)
        };
    }
}

module.exports = StatsTracker;

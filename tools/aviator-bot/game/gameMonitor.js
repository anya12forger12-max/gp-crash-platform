'use strict';

const BettingStrategy = require('./strategies');
const StatsTracker = require('./statsTracker');
const BetManager = require('./betManager');
const FrameHelper = require('../util/frameHelper');
const logger = require('../util/logger');
const money = require('../util/money');

class GameMonitor {
    constructor(page, config, strategy = null) {
        this.page = page;
        this.config = config;
        // The selected strategy is injected once and shared with the bet
        // manager; mutating strategy after construction cannot desync them.
        this.strategy = strategy instanceof BettingStrategy
            ? strategy
            : new BettingStrategy(strategy || config.BETTING_STRATEGIES.AGGRESSIVE);
        this.statsTracker = new StatsTracker();
        this.betManager = new BetManager(config, this.strategy, this.statsTracker);
        this.previousMultiplier = null;
        this.multiplierHistory = [];
        this.historySize = config.GAME.HISTORY_SIZE;
        this.stopped = false;
        this.monitoringInFlight = false;
        this.gameState = {
            inProgress: false,
            lastCrashPoint: null,
            betPlaced: false
        };
    }

    isGameEnd(currentMultiplier) {
        if (!currentMultiplier || !this.previousMultiplier) return false;
        return currentMultiplier !== this.previousMultiplier;
    }

    calculateAverageMultiplier() {
        if (this.multiplierHistory.length === 0) return 0;
        const sum = this.multiplierHistory.reduce((acc, val) => acc + val, 0);
        return sum / this.multiplierHistory.length;
    }

    async getGameState(frame) {
        try {
            const bubbleValue = await frame.evaluate((selector) => {
                const bubbleMultipliers = document.querySelectorAll(selector);
                const latestBubbleMultiplier = bubbleMultipliers[0];
                if (!latestBubbleMultiplier) return null;
                const value = latestBubbleMultiplier.textContent.trim();
                return value ? parseFloat(value.slice(0, -1)) : null;
            }, this.config.SELECTORS.GAME.BUBBLE_MULTIPLIER);

            const betButton = await frame.evaluate((selector) => {
                const button = document.querySelector(selector);
                if (!button) return { exists: false };
                const boundingBox = button.getBoundingClientRect();
                return {
                    exists: true,
                    text: button.textContent.trim().toLowerCase(),
                    disabled: button.disabled || false,
                    visible: boundingBox.width > 0 && boundingBox.height > 0
                };
            }, this.config.SELECTORS.GAME.BET_BUTTON);

            const balance = await frame.evaluate((selector) => {
                const el = document.querySelector(selector);
                return el ? parseFloat(el.textContent.replace(/,/g, '')) : null;
            }, this.config.SELECTORS.GAME.BALANCE);

            return {
                multiplier: bubbleValue,
                betButton,
                balance,
                formattedBalance: balance ? balance.toFixed(2) : '0.00'
            };
        } catch (error) {
            logger.error(`Error getting game state: ${error.message}`);
            return null;
        }
    }

    async monitorGame() {
        try {
            // The bet button is present across rounds; the crash bubble can be
            // absent while a live multiplier is already displayed.
            const frame = await FrameHelper.waitForSelectorInFrames(
                this.page,
                this.config.SELECTORS.GAME.BET_BUTTON
            );

            const gameState = await this.getGameState(frame);
            if (!gameState) return;

            if (this.isGameEnd(gameState.multiplier)) {
                logger.info(`Game ended at ${this.previousMultiplier}x, new game starting at ${gameState.multiplier}x`);

                if (this.betManager.isWaitingForResult) {
                    const crash = this.betManager.handleGameCrash(this.previousMultiplier);
                    if (crash) logger.info(`Recorded crash loss of ${crash.loss}`);
                }

                if (this.previousMultiplier) {
                    this.multiplierHistory.unshift(this.previousMultiplier);
                    if (this.multiplierHistory.length > this.historySize) {
                        this.multiplierHistory.pop();
                    }
                    logger.info(`Updated multiplier history: [${this.multiplierHistory.join(', ')}]`);
                }

                this.gameState.inProgress = false;
                this.gameState.lastCrashPoint = this.previousMultiplier;
                this.gameState.betPlaced = false;
            }

            const currentHistory = [...this.multiplierHistory];
            if (gameState.multiplier) {
                currentHistory.unshift(gameState.multiplier);
                if (currentHistory.length > this.historySize) currentHistory.pop();
            }
            const avgMultiplier = this.calculateAverageMultiplierFor(currentHistory);
            const averageThreshold = this.strategy.averageMultiplierThreshold;

            logger.info(
                `Current game: ${gameState.multiplier}x | History: [${currentHistory.join(', ')}] | `
                + `Average: ${avgMultiplier.toFixed(2)}x vs threshold: ${averageThreshold}`
            );

            const stats = this.statsTracker.getStats();
            if (this.strategy.shouldStopTrading(stats)) {
                if (!this.stopped) {
                    logger.info(`Stop rule reached after ${stats.totalTrades} trades (net ${stats.netProfit}); no more bets`);
                }
                this.stopped = true;
            } else {
                this.stopped = false;
            }

            if (!this.stopped
                && !this.gameState.betPlaced
                && gameState.betButton.exists
                && gameState.betButton.visible
                && !gameState.betButton.disabled
                && this.multiplierHistory.length >= this.historySize - 1
                && avgMultiplier <= averageThreshold) {

                logger.info(`Bet opportunity detected (Avg: ${avgMultiplier.toFixed(2)} <= ${averageThreshold})`);
                const success = await this.betManager.placeBet(this.page);
                if (success) {
                    this.gameState.betPlaced = true;
                    this.gameState.inProgress = true;
                }
            }

            // Do not gate cash-out on the bubble value: the live multiplier may
            // be available even when the bubble has not rendered yet.
            if (this.betManager.isWaitingForResult) {
                await this.betManager.checkCashout(frame);
            }

            this.previousMultiplier = gameState.multiplier;

            logger.info(
                `Multiplier: ${gameState.multiplier || 0}x | `
                + `Balance: ${gameState.formattedBalance} | `
                + `Net: ${money.toNumber(stats.netProfit).toFixed(2)} | `
                + `Win Rate: ${stats.winRate.toFixed(1)}% | `
                + `Trades: ${stats.totalTrades} | `
                + `Can Bet: ${gameState.betButton.exists && !this.gameState.betPlaced && !this.stopped}`
            );
        } catch (error) {
            logger.error(`Game monitoring error: ${error.message}`);
        }
    }

    calculateAverageMultiplierFor(history) {
        if (!history.length) return 0;
        return history.reduce((acc, val) => acc + val, 0) / history.length;
    }

    startMonitoring() {
        logger.info('Starting game monitoring...');
        let running = true;
        let timer = null;

        // Self-scheduling: the next poll is armed only after monitorGame()
        // (including all of its awaits) has finished, so two rounds can never
        // overlap. The in-flight flag is a second guard for manual ticks.
        const schedule = () => {
            if (!running) return;
            timer = setTimeout(tick, this.config.GAME.POLLING_INTERVAL);
        };

        const tick = async () => {
            if (!running) return;
            if (this.monitoringInFlight) {
                schedule();
                return;
            }
            this.monitoringInFlight = true;
            try {
                await this.monitorGame();
            } catch (error) {
                logger.error(`Game monitoring error: ${error.message}`);
            } finally {
                this.monitoringInFlight = false;
                schedule();
            }
        };

        schedule();
        return {
            stop: () => {
                running = false;
                if (timer !== null) clearTimeout(timer);
            }
        };
    }
}

module.exports = GameMonitor;

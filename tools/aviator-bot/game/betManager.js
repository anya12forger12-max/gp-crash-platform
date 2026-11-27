'use strict';

const logger = require('../util/logger');
const FrameHelper = require('../util/frameHelper');
const money = require('../util/money');

class BetManager {
    constructor(config, strategy, statsTracker) {
        this.config = config;
        this.strategy = strategy;
        this.statsTracker = statsTracker;
        this.currentBet = null;
        this.isWaitingForResult = false;
    }

    finishBet() {
        this.isWaitingForResult = false;
        this.currentBet = null;
    }

    async placeBet(page) {
        if (this.isWaitingForResult) return false;

        try {
            const frame = await FrameHelper.waitForSelectorInFrames(
                page,
                this.config.SELECTORS.GAME.BET_BUTTON
            );

            // Stakes are canonical fixed-point strings, never binary floats.
            const betAmount = this.strategy.calculateNextBet();
            logger.info(`Attempting to place bet of ${betAmount}`);

            const inputSet = await frame.evaluate(async (amount, selector) => {
                const input = document.querySelector(selector);
                if (!input) return false;
                input.value = '';
                await new Promise(r => setTimeout(r, 100));
                input.value = amount;
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }, betAmount, this.config.SELECTORS.GAME.BET_INPUT);

            if (!inputSet) return false;
            await new Promise(r => setTimeout(r, 200));

            const betPlaced = await frame.evaluate((selector) => {
                const button = document.querySelector(selector);
                if (button && !button.disabled && button.textContent.toLowerCase().includes('bet')) {
                    button.click();
                    return true;
                }
                return false;
            }, this.config.SELECTORS.GAME.BET_BUTTON);

            if (betPlaced) {
                this.currentBet = {
                    amount: betAmount,
                    timestamp: Date.now(),
                    targetMultiplier: this.strategy.targetMultiplier
                };
                this.isWaitingForResult = true;
                logger.info(`Successfully placed bet of ${betAmount}`);
            }

            return betPlaced;
        } catch (error) {
            logger.error(`Error placing bet: ${error.message}`);
            return false;
        }
    }

    async checkCashout(frame) {
        if (!this.isWaitingForResult) return false;

        try {
            const multiplier = await frame.evaluate((selector) => {
                const element = document.querySelector(selector);
                return element ? parseFloat(element.textContent) : null;
            }, this.config.SELECTORS.GAME.CASHOUT_MULTIPLIER);

            if (multiplier !== null && Number.isFinite(multiplier)
                && money.gte(money.fromNumber(multiplier), this.strategy.targetMultiplierUnits)) {
                logger.info(`Target multiplier reached: ${multiplier}x >= ${this.strategy.targetMultiplier}x`);
                return this.executeCashout(frame);
            }
        } catch (error) {
            logger.debug(`Cashout check: ${error.message}`);
        }
        return false;
    }

    /**
     * Read the server-confirmed payout and stake from the game page. The
     * projected multiplier is never used to book a win or its profit.
     */
    async readCashoutResult(frame) {
        return frame.evaluate((payoutSelector, stakeSelector) => {
            const read = (selector) => {
                if (!selector) return null;
                const element = document.querySelector(selector);
                if (!element) return null;
                const value = element.value ?? element.textContent;
                return value === null || value === undefined ? null : String(value).trim();
            };
            return { payout: read(payoutSelector), stake: read(stakeSelector) };
        },
        this.config.SELECTORS.GAME.CASHOUT_PAYOUT,
        this.config.SELECTORS.GAME.CASHOUT_STAKE);
    }

    async executeCashout(frame) {
        try {
            const clicked = await frame.evaluate((selector) => {
                const button = document.querySelector(selector);
                if (button) {
                    button.click();
                    return true;
                }
                return false;
            }, this.config.SELECTORS.GAME.CASHOUT_BUTTON);

            if (!clicked) return false;

            const result = await this.readCashoutResult(frame);
            const placedAmount = this.currentBet ? this.currentBet.amount : null;
            let payout;
            try {
                payout = money.parse(result.payout);
            } catch {
                payout = null;
            }
            if (payout === null) {
                // No confirmed payout: do not invent a win from the target.
                logger.error('Cashout clicked but no confirmed payout was available');
                this.finishBet();
                return null;
            }

            let stake;
            try {
                stake = money.parse(result.stake);
            } catch {
                stake = null;
            }
            if (stake === null && placedAmount) stake = money.parse(placedAmount);
            if (stake === null || money.lte(stake, 0n)) {
                logger.error('Cashout clicked but no valid stake was available');
                this.finishBet();
                return null;
            }

            const multiplier = money.divide(payout, stake);
            const profit = money.subtract(payout, stake);
            const won = money.gt(profit, 0n);
            const trade = {
                betAmount: money.format(stake),
                multiplier: money.format(multiplier),
                profit: money.format(won ? profit : 0n),
                loss: money.format(won ? 0n : profit),
                timestamp: Date.now(),
                won,
                payout: money.format(payout)
            };

            this.statsTracker.addTrade(trade);
            this.strategy.recordResult(won);
            logger.info(`Cashout confirmed: payout ${trade.payout}, multiplier ${trade.multiplier}x, profit ${money.format(profit)}`);
            this.finishBet();
            return trade;
        } catch (error) {
            logger.error(`Error executing cashout: ${error.message}`);
            return false;
        }
    }

    handleGameCrash(multiplier) {
        if (!this.isWaitingForResult || !this.currentBet) return null;

        const stake = money.parse(this.currentBet.amount);
        logger.info(`Game crashed at ${multiplier}x - Lost bet of ${money.format(stake)}`);

        const trade = {
            betAmount: money.format(stake),
            multiplier: Number.isFinite(Number(multiplier)) ? Number(multiplier) : 0,
            profit: money.format(0n),
            loss: money.format(-stake),
            timestamp: Date.now(),
            won: false
        };

        this.statsTracker.addTrade(trade);
        this.strategy.recordResult(false);
        this.finishBet();
        return trade;
    }
}

module.exports = BetManager;

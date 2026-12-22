'use strict';

const logger = require('../util/logger');
const FrameHelper = require('../util/frameHelper');
const money = require('../util/money');

const CASHOUT_RESULT_TIMEOUT_MS = 2000;
const CASHOUT_RESULT_POLL_MS = 100;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function parseDisplayedMultiplier(raw) {
    if (raw === null || raw === undefined) return null;
    const match = String(raw).trim().match(/(\d+(?:\.\d+)?)/);
    if (!match) return null;
    const value = Number(match[1]);
    return Number.isFinite(value) ? value : null;
}

class BetManager {
    constructor(config, strategy, statsTracker) {
        this.config = config;
        this.strategy = strategy;
        this.statsTracker = statsTracker;
        this.currentBet = null;
        this.isWaitingForResult = false;
        // Set synchronously before any await so overlapping ticks cannot start
        // a second bet or a second cash-out for the same pending stake.
        this.isPlacingBet = false;
        this.isCashingOut = false;
    }

    finishBet() {
        this.isWaitingForResult = false;
        this.currentBet = null;
    }

    async placeBet(page) {
        if (this.isWaitingForResult || this.isPlacingBet || this.isCashingOut) return false;
        this.isPlacingBet = true;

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
        } finally {
            this.isPlacingBet = false;
        }
    }

    /**
     * Read the live multiplier. The cash-out label is authoritative when it is
     * present; the bubble is a fallback because it can be absent mid-round.
     */
    async readLiveMultiplier(frame) {
        for (const selector of [
            this.config.SELECTORS.GAME.CASHOUT_MULTIPLIER,
            this.config.SELECTORS.GAME.BUBBLE_MULTIPLIER
        ]) {
            if (!selector) continue;
            const raw = await frame.evaluate((itemSelector) => {
                const element = document.querySelector(itemSelector);
                if (!element) return null;
                return element.value ?? element.textContent ?? null;
            }, selector);
            const multiplier = parseDisplayedMultiplier(raw);
            if (multiplier !== null) return multiplier;
        }
        return null;
    }

    async checkCashout(frame) {
        if (!this.isWaitingForResult || this.isPlacingBet || this.isCashingOut) return false;
        this.isCashingOut = true;

        try {
            const multiplier = await this.readLiveMultiplier(frame);

            if (multiplier !== null
                && money.gte(money.fromNumber(multiplier), this.strategy.targetMultiplierUnits)) {
                logger.info(`Target multiplier reached: ${multiplier}x >= ${this.strategy.targetMultiplier}x`);
                // Use the internal implementation: the in-flight flag is
                // already owned by this call.
                return await this._executeCashout(frame);
            }
        } catch (error) {
            logger.debug(`Cashout check: ${error.message}`);
        } finally {
            this.isCashingOut = false;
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

    async clickCashout(frame) {
        return frame.evaluate((selector) => {
            const button = document.querySelector(selector);
            if (!button) return { clicked: false, reason: 'missing' };
            if (button.disabled || button.getAttribute('aria-disabled') === 'true') {
                return { clicked: false, reason: 'disabled' };
            }
            const style = getComputedStyle(button);
            const box = button.getBoundingClientRect();
            if (style.display === 'none' || style.visibility === 'hidden'
                || box.width === 0 || box.height === 0) {
                return { clicked: false, reason: 'not-visible' };
            }
            button.click();
            return { clicked: true, reason: null };
        }, this.config.SELECTORS.GAME.CASHOUT_BUTTON);
    }

    async waitForConfirmedResult(frame, before) {
        const deadline = Date.now() + CASHOUT_RESULT_TIMEOUT_MS;
        while (Date.now() < deadline) {
            const result = await this.readCashoutResult(frame);
            const changed = result.payout !== before.payout || result.stake !== before.stake;
            if (changed && result.payout && result.stake) return result;
            await sleep(CASHOUT_RESULT_POLL_MS);
        }
        return null;
    }

    recordUnconfirmedLoss() {
        if (!this.currentBet) {
            this.finishBet();
            return null;
        }
        const stake = money.parse(this.currentBet.amount);
        const trade = {
            betAmount: money.format(stake),
            multiplier: '0.00000000',
            profit: money.format(0n),
            loss: money.format(-stake),
            timestamp: Date.now(),
            won: false,
            unconfirmed: true
        };
        logger.error('Cashout result was not confirmed; booking the placed stake as a conservative loss');
        this.statsTracker.addTrade(trade);
        this.strategy.recordResult(false);
        this.finishBet();
        return trade;
    }

    async executeCashout(frame) {
        if (this.isCashingOut || this.isPlacingBet) return false;
        this.isCashingOut = true;
        try {
            return await this._executeCashout(frame);
        } finally {
            this.isCashingOut = false;
        }
    }

    async _executeCashout(frame) {
        let clicked = false;
        try {
            const before = await this.readCashoutResult(frame);
            const clickResult = await this.clickCashout(frame);
            if (!clickResult || !clickResult.clicked) {
                logger.debug(`Cash-out button unavailable: ${clickResult?.reason || 'unknown'}`);
                return false;
            }
            clicked = true;

            const result = await this.waitForConfirmedResult(frame, before);
            if (!result) return this.recordUnconfirmedLoss();

            const placedAmount = this.currentBet ? this.currentBet.amount : null;
            let payout;
            try {
                payout = money.parse(result.payout);
            } catch {
                payout = null;
            }
            let stake;
            try {
                stake = money.parse(result.stake);
            } catch {
                stake = null;
            }
            if (stake === null && placedAmount) stake = money.parse(placedAmount);
            if (payout === null || stake === null || money.lte(payout, 0n) || money.lte(stake, 0n)) {
                return this.recordUnconfirmedLoss();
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
            // A failed DOM read after the click must not strand the bet or let
            // a later crash booking double-count it.
            if (clicked) return this.recordUnconfirmedLoss();
            return false;
        }
    }

    handleGameCrash(multiplier) {
        // A cash-out may still be waiting for its confirmed result; booking a
        // crash in parallel would double-count the same stake.
        if (!this.isWaitingForResult || !this.currentBet || this.isCashingOut || this.isPlacingBet) return null;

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

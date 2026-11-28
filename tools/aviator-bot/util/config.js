'use strict';

// Container-overridable settings. Locally the bot still prompts for a strategy;
// in a container stdin is closed, so BOT_STRATEGY selects one non-interactively.
// Invalid values fail fast instead of silently falling back to a default that
// can extend a run or enlarge a stake beyond the operator's intent.
const readEnv = (name) => {
    const raw = process.env[name];
    return raw === undefined || raw === '' ? undefined : raw;
};

const envInt = (name, fallback) => {
    const raw = readEnv(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new TypeError(`${name} must be a positive integer (received ${raw})`);
    }
    return value;
};

const envNumber = (name, fallback) => {
    const raw = readEnv(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) {
        throw new TypeError(`${name} must be a positive number (received ${raw})`);
    }
    return value;
};

// BOT_MULTIPLIER_THRESHOLD is the fallback for the average-round threshold.
// The strategy-specific variable wins when both are supplied.
const averageThreshold = (fallback) =>
    envNumber('BOT_AVERAGE_MULTIPLIER_THRESHOLD', envNumber('BOT_MULTIPLIER_THRESHOLD', fallback));

const config = {
    NAVIGATION: {
        BASE_URL: process.env.BOT_BASE_URL || 'https://spribe.co/welcome',
        TIMEOUT: envInt('BOT_NAVIGATION_TIMEOUT_MS', 60000),
        RUN_DURATION: envInt('BOT_RUN_DURATION_MS', 24 * 60 * 60 * 1000)
    },
    HEADLESS: /^(1|true|yes)$/i.test(process.env.BOT_HEADLESS || ''),
    GAME: {
        // A 4s loop can miss a round that crosses the target and crashes
        // between polls. Keep the cash-out check in the same tight loop.
        POLLING_INTERVAL: envInt('BOT_GAME_POLLING_INTERVAL_MS', 250),
        MULTIPLIER_THRESHOLD: envNumber('BOT_MULTIPLIER_THRESHOLD', 1.50),
        HISTORY_SIZE: envInt('BOT_GAME_HISTORY_SIZE', 3)
    },
    SELECTORS: {
        INITIAL: {
            ACCORDION: '.accordion-body.shadow',
            DEMO_BUTTON: '.btn.btn-primary.btn-lg.px-5.btn-demo.btn-danger',
            AGE_BUTTON: '.btn.btn-md.btn-primary.btn-age'
        },
        GAME: {
            BUBBLE_MULTIPLIER: '.payouts-wrapper .bubble-multiplier',
            BALANCE: '.balance .amount',
            BET_BUTTON: 'div.buttons-block > button.btn.btn-success.bet.ng-star-inserted',
            CASHOUT_BUTTON: 'button.cashout.ng-star-inserted',
            BET_INPUT: 'input[inputmode="decimal"]',
            CASHOUT_MULTIPLIER: '.amount span:first-child',
            // The cash-out result is confirmed by the server, not projected.
            CASHOUT_PAYOUT: process.env.BOT_CASHOUT_PAYOUT_SELECTOR || '.cashout-payout',
            CASHOUT_STAKE: process.env.BOT_CASHOUT_STAKE_SELECTOR || '.cashout-stake'
        }
    },
    DATABASE: {
        host: process.env.DATABASE_HOST || 'localhost',
        user: process.env.DATABASE_USER || 'root',
        password: process.env.DATABASE_PASSWORD ?? '',
        database: process.env.DATABASE_NAME || 'aviatorBot'
    },
    BETTING_STRATEGIES: {
        CONSERVATIVE: {
            initialBet: 1.00,
            maxBet: 50.00,
            minBet: 1.00,
            targetMultiplier: 1.20,
            stopLoss: 20.00,
            takeProfit: 40.00,
            martingaleMultiplier: 1.5,
            averageMultiplierThreshold: averageThreshold(1.50),
            maxConsecutiveWins: Infinity,
            maxConsecutiveLosses: 5,
            maxTrades: Infinity
        },
        MODERATE: {
            initialBet: 2.00,
            maxBet: 100.00,
            minBet: 1.00,
            targetMultiplier: 1.50,
            stopLoss: 50.00,
            takeProfit: 100.00,
            martingaleMultiplier: 2,
            averageMultiplierThreshold: averageThreshold(2.00),
            maxConsecutiveWins: Infinity,
            maxConsecutiveLosses: 5,
            maxTrades: Infinity
        },
        AGGRESSIVE: {
            initialBet: 5.00,
            maxBet: 200.00,
            minBet: 1.00,
            targetMultiplier: 2.00,
            stopLoss: 100.00,
            takeProfit: 300.00,
            martingaleMultiplier: 2.5,
            averageMultiplierThreshold: averageThreshold(3.00),
            maxConsecutiveWins: Infinity,
            maxConsecutiveLosses: 5,
            maxTrades: Infinity
        }
    }
};

module.exports = config;

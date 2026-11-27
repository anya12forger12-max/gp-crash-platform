'use strict';

const config = require('./util/config');
const logger = require('./util/logger');
const GameMonitor = require('./game/gameMonitor');
const BettingStrategy = require('./game/strategies');
const readline = require('node:readline');

let rl = null;
function getReadline() {
    if (!rl) {
        rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    }
    return rl;
}

function closeReadline() {
    if (rl) {
        rl.close();
        rl = null;
    }
}

const askQuestion = (query) => new Promise((resolve) => getReadline().question(query, resolve));

const CUSTOM_ENV_FIELDS = {
    BOT_INITIAL_BET: 'initialBet',
    BOT_MAX_BET: 'maxBet',
    BOT_MIN_BET: 'minBet',
    BOT_TARGET_MULTIPLIER: 'targetMultiplier',
    BOT_STOP_LOSS: 'stopLoss',
    BOT_TAKE_PROFIT: 'takeProfit',
    BOT_MARTINGALE_MULTIPLIER: 'martingaleMultiplier',
    BOT_AVERAGE_MULTIPLIER_THRESHOLD: 'averageMultiplierThreshold',
    BOT_MAX_CONSECUTIVE_WINS: 'maxConsecutiveWins',
    BOT_MAX_CONSECUTIVE_LOSSES: 'maxConsecutiveLosses',
    BOT_MAX_TRADES: 'maxTrades'
};

function validateStrategy(values) {
    // Throws before any browser is started when limits are missing/invalid.
    return new BettingStrategy(values);
}

function customStrategyFromEnv() {
    const values = { ...config.BETTING_STRATEGIES.MODERATE };
    for (const [envName, field] of Object.entries(CUSTOM_ENV_FIELDS)) {
        if (process.env[envName] === undefined || process.env[envName] === '') continue;
        const raw = process.env[envName];
        values[field] = raw.toUpperCase() === 'INFINITY' ? Infinity : Number(raw);
        if (Number.isNaN(values[field])) {
            throw new TypeError(`${envName} must be a number`);
        }
    }
    validateStrategy(values);
    return values;
}

async function customStrategySetup() {
    if (!process.stdin.isTTY) return customStrategyFromEnv();

    const strategy = {
        initialBet: Number(await askQuestion('Initial bet amount: ')),
        maxBet: Number(await askQuestion('Maximum bet amount: ')),
        minBet: Number(await askQuestion('Minimum bet amount: ')),
        targetMultiplier: Number(await askQuestion('Target multiplier (e.g., 1.5): ')),
        stopLoss: Number(await askQuestion('Stop loss amount: ')),
        takeProfit: Number(await askQuestion('Take profit amount: ')),
        martingaleMultiplier: Number(await askQuestion('Martingale multiplier (e.g., 2): '))
    };

    return validateStrategy(strategy);
}

async function selectStrategy() {
    const preset = (process.env.BOT_STRATEGY || '').toUpperCase();
    if (preset === 'CUSTOM') {
        logger.info('Strategy selected from BOT_STRATEGY: CUSTOM');
        return customStrategySetup();
    }
    if (preset && config.BETTING_STRATEGIES[preset]) {
        logger.info(`Strategy selected from BOT_STRATEGY: ${preset}`);
        return config.BETTING_STRATEGIES[preset];
    }

    if (!process.stdin.isTTY) {
        logger.info('No TTY available; using Moderate strategy');
        return config.BETTING_STRATEGIES.MODERATE;
    }

    console.log('\nAvailable Strategies:');
    console.log('1. Conservative (Lower risk, smaller profits)');
    console.log('2. Moderate (Balanced risk and reward)');
    console.log('3. Aggressive (Higher risk, larger potential profits)');
    console.log('4. Custom (Define your own parameters)\n');

    const choice = await askQuestion('Select strategy (1-4): ');

    switch (choice.trim()) {
        case '1':
            return config.BETTING_STRATEGIES.CONSERVATIVE;
        case '2':
            return config.BETTING_STRATEGIES.MODERATE;
        case '3':
            return config.BETTING_STRATEGIES.AGGRESSIVE;
        case '4':
            return customStrategySetup();
        default:
            logger.warn('Invalid choice, using Moderate strategy');
            return config.BETTING_STRATEGIES.MODERATE;
    }
}

async function initializeBrowser() {
    // Puppeteer is a heavy optional runtime dependency; load it only when the
    // CLI actually starts a browser so tests can import this module cheaply.
    const puppeteer = require('puppeteer');
    const headless = config.HEADLESS;
    const browser = await puppeteer.launch({
        headless,
        defaultViewport: headless ? undefined : null,
        args: headless
            ? ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
            : ['--start-maximized']
    });
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(config.NAVIGATION.TIMEOUT);
    return { browser, page };
}

async function navigateInitialPages(page) {
    await page.goto(config.NAVIGATION.BASE_URL);

    for (const [name, selector] of Object.entries(config.SELECTORS.INITIAL)) {
        try {
            await page.waitForSelector(selector, { timeout: config.NAVIGATION.TIMEOUT });
            await page.click(selector);
            logger.info(`Clicked ${name}`);
            await new Promise(r => setTimeout(r, 1000));
        } catch (error) {
            logger.error(`Failed to click ${name}: ${error.message}`);
            throw error;
        }
    }
}

async function handleNewTab(target, browser, strategyConfig) {
    if (target.type() !== 'page') return;

    const newPage = await target.page();
    if (!newPage) return;

    try {
        await newPage.waitForNavigation({ timeout: config.NAVIGATION.TIMEOUT });
        const landedUrl = new URL(await newPage.url());
        // Log only origin + path: callback/session params must never be persisted.
        logger.info(`Navigated to game page: ${landedUrl.origin}${landedUrl.pathname}`);

        const gameMonitor = new GameMonitor(newPage, config, strategyConfig);
        const strategy = gameMonitor.strategy;

        newPage.on('error', error => logger.error(`Page error: ${error.message}`));
        newPage.on('pageerror', error => logger.error(`Page error: ${error.message}`));

        gameMonitor.startMonitoring();

        logger.info('Strategy Configuration:');
        logger.info(`Initial Bet: ${strategy.initialBet}`);
        logger.info(`Target Multiplier: ${strategy.targetMultiplier}`);
        logger.info(`Stop Loss: ${strategy.stopLoss}`);
        logger.info(`Take Profit: ${strategy.takeProfit}`);
    } catch (error) {
        logger.error(`Error in new tab: ${error.message}`);
        await newPage.close();
    }
}

async function setupGracefulShutdown(browser) {
    const signals = ['SIGINT', 'SIGTERM', 'SIGQUIT'];

    for (const signal of signals) {
        process.on(signal, async () => {
            logger.info(`Received ${signal}, shutting down gracefully...`);
            try {
                await browser.close();
                logger.info('Cleanup completed');
                closeReadline();
                process.exit(0);
            } catch (error) {
                logger.error(`Error during shutdown: ${error.message}`);
                process.exit(1);
            }
        });
    }
}

async function main() {
    try {
        logger.info('Starting Aviator Bot...');

        // Validate the selected strategy (including custom limits) first.
        const strategyConfig = await selectStrategy();
        validateStrategy(strategyConfig);
        logger.info('Strategy selected, initializing bot...');

        const { browser, page } = await initializeBrowser();
        logger.info('Browser initialized');

        await setupGracefulShutdown(browser);
        await navigateInitialPages(page);

        browser.on('targetcreated', (target) => handleNewTab(target, browser, strategyConfig));

        setTimeout(async () => {
            await browser.close();
            logger.info('Bot shutdown completed');
            closeReadline();
            process.exit(0);
        }, config.NAVIGATION.RUN_DURATION);
    } catch (error) {
        logger.error(`Bot initialization error: ${error.message}`);
        closeReadline();
        throw error;
    }
}

process.on('unhandledRejection', (reason, promise) => {
    logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

if (require.main === module) {
    process.on('uncaughtException', (error) => {
        logger.error('Uncaught Exception:', error);
        process.exit(1);
    });

    main().then(() => {
        logger.info('Bot initialization completed');
    }).catch(error => {
        logger.error(`Failed to start bot: ${error.message}`);
        process.exit(1);
    });
}

module.exports = {
    selectStrategy,
    customStrategySetup,
    customStrategyFromEnv,
    validateStrategy,
    initializeBrowser,
    navigateInitialPages,
    handleNewTab,
    setupGracefulShutdown,
    main
};

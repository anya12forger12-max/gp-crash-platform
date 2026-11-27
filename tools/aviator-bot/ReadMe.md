# Aviator Betting Bot

## ⚠️ Important Notice

Please note: This project is open source and intended for community collaboration. I'm unable to provide free bot creation services or individual configuration support due to time constraints. This repository is meant for developers to contribute and learn together.

[![License: ISC](https://img.shields.io/badge/License-ISC-yellow.svg)](https://opensource.org/licenses/ISC)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D%2022-brightgreen.svg)](https://nodejs.org/)
[![contributions welcome](https://img.shields.io/badge/contributions-welcome-brightgreen.svg?style=flat)](https://github.com/yourusername/aviator-bot/issues)

An intelligent automation tool for the Aviator game, leveraging Node.js, Puppeteer, and advanced betting strategies. This bot automates the betting process while implementing smart risk management and real-time analytics.

## Table of Contents

- [Features](#features)
- [Requirements](#requirements)
- [Installation](#installation)
- [Configuration](#configuration)
- [How It Works](#how-it-works)
- [Architecture](#architecture)
- [Strategies](#strategies)
- [Deprecated Features](#deprecated-support-for-major-betting-sites-like-betika)
- [Future Enhancements](#future-enhancements)
- [FAQ](#faq)
- [Contributing](#-contributing)
- [Support This Project](#-support-this-project)
- [Disclaimer](#-disclaimer)
- [License](#license)

## Features

### Core Features
- Fully automated betting with customizable strategies
- Real-time game monitoring and analysis
- Smart bankroll management
- Comprehensive statistics tracking
- Martingale and custom betting progressions
- Fast and reliable browser automation
- Detailed logging and error handling

### Advanced Features
- Multiple pre-configured betting strategies
- Configurable stop-loss, take-profit, streak and trade-count limits
- Exact fixed-point (1e-8) money accounting for every stake and payout
- CLI-only operation: logs go to the console/files, no HTTP API is exposed

## Requirements

- Node.js (version >= 22)
- npm (comes with Node.js)
- MySQL (optional, for database features)
- Modern web browser
- Stable internet connection

## Installation

1. **Clone the repository:**
   ```bash
   git clone https://github.com/Raccoon254/Aviator-Automated-Betika-Bot.git aviator-bot
   cd aviator-bot
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Run the bot:**

   You can test the bot on the live demo site:
   ```bash
   npm run start
   ```

   Or alternatively:
   ```bash
   node index.js
   ```

4. **Configure (Optional):**

   Copy `.env.example` values into your environment. In containers there is no
   TTY, so set `BOT_STRATEGY` (or use `BOT_STRATEGY=CUSTOM` with the
   `BOT_*` limit variables) to start non-interactively. Invalid custom limits
   fail immediately, before a browser is launched.

## Configuration

All runtime settings are read from `BOT_*` environment variables with safe
defaults from `util/config.js`:

| Variable | Purpose | Default |
| --- | --- | --- |
| `BOT_BASE_URL` | Game page to open | `https://spribe.co/welcome` |
| `BOT_HEADLESS` | Run Chromium without a UI | `false` |
| `BOT_NAVIGATION_TIMEOUT_MS` | Navigation timeout | `60000` |
| `BOT_RUN_DURATION_MS` | Automatic shutdown delay | `86400000` |
| `BOT_STRATEGY` | `CONSERVATIVE`, `MODERATE`, `AGGRESSIVE` or `CUSTOM` | prompt (non-TTY: `MODERATE`) |
| `BOT_GAME_POLLING_INTERVAL_MS` | Poll and cash-out check interval | `250` |
| `BOT_GAME_HISTORY_SIZE` | Previous rounds in the average | `3` |
| `BOT_MULTIPLIER_THRESHOLD` | Fallback for the preset average multiplier threshold | `1.50` |
| `BOT_CASHOUT_PAYOUT_SELECTOR` | Element with the confirmed payout | `.cashout-payout` |
| `BOT_CASHOUT_STAKE_SELECTOR` | Element with the confirmed stake | `.cashout-stake` |

Custom strategies (`BOT_STRATEGY=CUSTOM`) accept `BOT_INITIAL_BET`,
`BOT_MIN_BET`, `BOT_MAX_BET`, `BOT_TARGET_MULTIPLIER`, `BOT_STOP_LOSS`,
`BOT_TAKE_PROFIT`, `BOT_MARTINGALE_MULTIPLIER`,
`BOT_AVERAGE_MULTIPLIER_THRESHOLD`, `BOT_MAX_CONSECUTIVE_WINS`,
`BOT_MAX_CONSECUTIVE_LOSSES` and `BOT_MAX_TRADES`. `Infinity` disables a limit;
the built-in strategies stop after five consecutive losses by default. When
`BOT_AVERAGE_MULTIPLIER_THRESHOLD` is not set, `BOT_MULTIPLIER_THRESHOLD` is used
for the preset average threshold. Invalid numeric values fail at startup.

The optional database integration reads `DATABASE_HOST`, `DATABASE_USER`,
`DATABASE_PASSWORD` and `DATABASE_NAME`; the defaults are `localhost`, `root`,
an empty password and `aviatorBot`.

### Money and results

Stakes, payouts and ledger entries are stored as integer 1e-8 units and
formatted as canonical eight-decimal strings. A cash-out is only booked as a
win when the server-confirmed payout and stake are present: the multiplier is
`payout / stake` and the profit is `payout - stake`, never the projected target.
A crash books exactly the placed stake as a loss. If a cash-out click happens
but the confirmed result never appears, the placed stake is booked as a
conservative loss so stop rules cannot be bypassed.

## Development checks

```bash
npm test    # node --test
npm run lint
```

## How It Works

### 1. Game State Monitoring
```javascript
// game/gameMonitor.js
async monitorGame() {
    // Continuously monitor game state
    const gameState = await this.getGameState(frame);
    
    // Check for game phases
    if (this.isGameEnd(gameState.multiplier)) {
        // Handle game end
    }
    
    // Monitor for betting opportunities
    if (this.shouldPlaceBet(gameState)) {
        // Place bet
    }
}
```

### 2. Betting Logic
The bot implements a sophisticated betting system:

1. **Game Phase Detection**:
   - Monitors multiplier changes
   - Detects game start/end
   - Tracks betting opportunities

2. **Bet Placement**:
   ```javascript
   async placeBet(frame) {
       // Set bet amount
       await setBetAmount(frame);
       
       // Click bet button
       await clickBetButton(frame);
       
       // Monitor result
       await monitorBetResult(frame);
   }
   ```

3. **Cashout Management**:
   ```javascript
   async checkCashout(frame) {
       if (currentMultiplier >= targetMultiplier) {
           await executeCashout(frame); // books server-confirmed payout/stake
       }
   }
   ```

### 3. Risk Management
- Stop-loss and take-profit on net cash flow
- Configurable win/loss streak and maximum trade limits
- Martingale bet sizing bounded by `minBet`/`maxBet`
- Exact fixed-point exposure accounting

## Deprecated Support for Major Betting Sites Like Betika

**Note**: The following features have been temporarily removed from the current version:

- **Live betting site integration** - Configuration for major betting sites (Betika, etc.) has been removed
- **Database integration** - MySQL database features are currently disabled
- **Web interface** - The monitoring dashboard is temporarily unavailable
- **Statistical analysis tools** - Predictive analytics features are under development

These features are planned for re-implementation in future releases. If you need access to legacy configurations, please open an issue on GitHub.

## How It Works
The bot operates in a series of steps as outlined below:

1. **Navigation**: Opens the configured game page and clicks through the demo/age prompts.
2. **Game tab handling**: The first game tab becomes the single betting session; additional tabs are ignored.
3. **Monitoring**: The bot reads the live multiplier every 250ms by default.
4. **Analysis & Decision Making**: It analyzes the latest win values and decides whether to place a bet based on predefined conditions.
5. **Betting**: If the conditions are met, the bot places a bet.
6. **Loop**: The bot repeats the monitoring and betting process, providing real-time feedback and data logging.

> **Note**: The bot shuts down automatically after `BOT_RUN_DURATION_MS` (24 hours by default). It also accepts `SIGINT`, `SIGTERM` and `SIGQUIT` for graceful shutdown; `CTRL + C` sends `SIGINT`.


## Future Enhancements

1. **Machine Learning Integration**
   - Pattern recognition
   - Predictive analytics
   - Risk assessment

2. **Enhanced UI**
   - Real-time statistics
   - Performance graphs
   - Strategy analysis

3. **Advanced Features**
   - Multiple account support
   - API integration
   - Mobile notifications

## FAQ

**Q: How do I customize betting strategies?**
A: Set `BOT_STRATEGY=CUSTOM` plus the `BOT_*` limit variables (see above), or use the interactive prompt when starting the bot in a terminal.

**Q: Is this bot guaranteed to make profit?**
A: No. This is a tool for automation and should be used responsibly with proper risk management.

**Q: How do I handle errors?**
A: Check the `logs/error.log` file for detailed error information. Most common issues are related to network connectivity or selector changes.

## ⚠️ Legal Disclaimer

**IMPORTANT - PLEASE READ CAREFULLY:**

This software is provided for **educational and research purposes only**. By using this bot, you acknowledge and agree to the following:

- **Financial Risk**: Gambling involves substantial financial risk. Never bet money you cannot afford to lose.
- **Terms of Service**: Using automated bots may violate the terms of service of betting platforms. Use at your own risk.
- **No Liability**: The developers and contributors are not responsible for any financial losses, legal issues, or other damages resulting from the use of this software.
- **Age Restriction**: You must be of legal gambling age in your jurisdiction to use this software.

## License

This project is licensed under the ISC License, as declared in `package.json`.

## 🤝 Contributing

Contributions are welcome! Please read our [Contributing Guide](CONTRIBUTING.md) for details on our code of conduct and the process for submitting pull requests.

## 💝 Support This Project

If you find this project helpful and would like to support its development, consider making a donation:

**[Donate via KenTom](https://www.kentom.co.ke/donate)**

Your support helps maintain and improve this project. Every contribution, no matter the size, is greatly appreciated!

---
Made with ❤️ by [Raccoon254](https://www.kentom.co.ke/)

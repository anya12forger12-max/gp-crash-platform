'use strict';

// Winston is an optional runtime dependency. Tests and thin containers do not
// need log files, so fall back to a console logger with the same interface.
let logger;
try {
    const winston = require('winston');
    const { format } = winston;
    const timestamp = () => format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' });
    const plainMessage = format.printf(({ timestamp: time, level, stack, message }) =>
        `[${time}] ${level}: ${stack || message}`);

    logger = winston.createLogger({
        level: 'info',
        transports: [
            new winston.transports.Console({
                format: format.combine(timestamp(), format.colorize(), plainMessage())
            }),
            // File logs must stay greppable: no ANSI colour codes.
            new winston.transports.File({
                filename: 'logs/error.log',
                level: 'error',
                format: format.combine(timestamp(), plainMessage())
            }),
            new winston.transports.File({
                filename: 'logs/combined.log',
                format: format.combine(timestamp(), plainMessage())
            })
        ]
    });
} catch {
    const write = (level) => (...args) => {
        if (level === 'debug') return;
        const method = level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log';
        console[method](`[${level}]`, ...args);
    };
    logger = {
        info: write('info'),
        warn: write('warn'),
        error: write('error'),
        debug: write('debug')
    };
}

module.exports = logger;

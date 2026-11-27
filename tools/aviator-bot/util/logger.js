'use strict';

// Winston is an optional runtime dependency. Tests and thin containers do not
// need log files, so fall back to a console logger with the same interface.
let logger;
try {
    const winston = require('winston');
    const { format } = winston;
    logger = winston.createLogger({
        level: 'info',
        format: format.combine(
            format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
            format.colorize(),
            format.printf(({ timestamp, level, message }) => `[${timestamp}] ${level}: ${message}`)
        ),
        transports: [
            new winston.transports.Console(),
            new winston.transports.File({ filename: 'logs/error.log', level: 'error' }),
            new winston.transports.File({ filename: 'logs/combined.log' })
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

const nodeGlobals = {
    BigInt: 'readonly',
    Buffer: 'readonly',
    URL: 'readonly',
    console: 'readonly',
    process: 'readonly',
    setTimeout: 'readonly',
    clearTimeout: 'readonly',
    setImmediate: 'readonly',
    setInterval: 'readonly',
    clearInterval: 'readonly',
    require: 'readonly',
    module: 'readonly',
    exports: 'readonly',
    __dirname: 'readonly',
    __filename: 'readonly'
};

const browserGlobals = {
    Chart: 'readonly',
    document: 'readonly',
    io: 'readonly'
};

export default [
    {
        ignores: ['node_modules/**', 'logs/**', 'coverage/**']
    },
    {
        files: ['**/*.js', '**/*.mjs'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: nodeGlobals
        },
        rules: {
            'no-undef': 'error',
            'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
            'no-dupe-keys': 'error',
            'no-unreachable': 'error',
            'no-const-assign': 'error'
        }
    },
    // Puppeteer callbacks are evaluated in the browser, not in Node.
    {
        files: ['game/**/*.js'],
        languageOptions: {
            globals: {
                ...nodeGlobals,
                document: 'readonly',
                Event: 'readonly',
                getComputedStyle: 'readonly'
            }
        }
    },
    // The dashboard script runs in a browser with Socket.IO and Chart.js loaded.
    {
        files: ['public/**/*.js'],
        languageOptions: {
            globals: {
                ...nodeGlobals,
                ...browserGlobals
            }
        }
    }
];

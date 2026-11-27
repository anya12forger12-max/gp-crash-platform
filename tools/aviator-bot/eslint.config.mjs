const nodeGlobals = {
    BigInt: 'readonly',
    Buffer: 'readonly',
    URL: 'readonly',
    console: 'readonly',
    process: 'readonly',
    setTimeout: 'readonly',
    clearTimeout: 'readonly',
    setInterval: 'readonly',
    clearInterval: 'readonly',
    require: 'readonly',
    module: 'readonly',
    exports: 'readonly',
    __dirname: 'readonly',
    __filename: 'readonly'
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
    }
];

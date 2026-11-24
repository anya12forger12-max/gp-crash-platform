const webpack = require('webpack');

module.exports = function override(config, _env) {
    // Add fallback for node modules
    config.resolve.fallback = {
        ...config.resolve.fallback,
        process: require.resolve('process/browser'),
        zlib: require.resolve('browserify-zlib'),
        stream: require.resolve('stream-browserify'),
        util: require.resolve('util/'),
        buffer: require.resolve('buffer/'),
        asset: require.resolve('assert/'),
        crypto: require.resolve('crypto-browserify'),
        http: require.resolve('stream-http'),
        https: require.resolve('https-browserify'),
        os: require.resolve('os-browserify/browser'),
        path: require.resolve('path-browserify'),
        url: require.resolve('url/')
    };

    // The legacy fork-ts-checker 6 plugin calls `minimatch_1.default(...)`,
    // which no longer exists on the security-patched minimatch 11 override.
    // Type checking runs as its own `pnpm typecheck` gate, so dropping the
    // duplicate in-process checker removes the crash without weakening checks.
    config.plugins = (config.plugins || []).filter(
        (plugin) => plugin && plugin.constructor?.name !== 'ForkTsCheckerWebpackPlugin'
    );

    // Add ProvidePlugin to make node modules available globally
    config.plugins = (config.plugins || []).concat([
        new webpack.ProvidePlugin({
            process: 'process/browser',
            Buffer: ['buffer', 'Buffer'],
        }),
    ]);

    return config;
};
require('dotenv').config({path: __dirname+'/./../../.env'});

const https = (process.env.APP_HTTPS == 'true') || false;
const port = Number(process.env.APP_PORT || 8100);
// Bot URLs are built from config.domain, so carry the configured app port there.
// Strip a port already present in APP_DOMAIN to avoid appending it twice, and
// omit it entirely when it is the protocol default.
const domain = (process.env.APP_DOMAIN || 'localhost').replace(/:\d+$/, '');
const defaultPort = https ? 443 : 80;

module.exports = {
	domain: port && port !== defaultPort ? domain + ':' + port : domain,
    port: port,
    https: https,
    // The bot reads the same .env as Laravel. Protected /api/* routes require
    // this token; an unset value still fails closed at the PHP middleware.
    serviceToken: process.env.GAME_SERVICE_TOKEN || '',
    ssl: {
        key: process.env.SSL_KEY_PATH || null,
        cert: process.env.SSL_CERT_PATH || ''
    }
};
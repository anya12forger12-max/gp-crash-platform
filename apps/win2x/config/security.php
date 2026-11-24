<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Internal API authentication
    |--------------------------------------------------------------------------
    |
    | The /api/* game-control endpoints are outside the browser session and
    | CSRF protection. They are authenticated with an HMAC over the signed
    | request instead of a client IP check. Set WIN2X_API_SECRET to a random
    | value of at least 32 characters; requests are rejected when it is unset.
    |
    */
    'api_secret' => env('WIN2X_API_SECRET'),

    'api_max_skew' => (int) env('WIN2X_API_MAX_SKEW', 300),

    'api_nonce_ttl' => (int) env('WIN2X_API_NONCE_TTL', 300),

    /*
    | Optional host allowlist for social profile avatars. Empty means any
    | publicly routable HTTPS host is accepted. Entries may use `*.` prefixes.
    */
    'avatar_hosts' => array_values(array_filter(array_map(
        'trim',
        explode(',', (string) env('WIN2X_AVATAR_HOSTS', ''))
    ))),

    /*
    | CSP sources for third-party assets used by the legacy Blade views.
    */
    'csp' => [
        'script' => [
            "'self'",
            'https://ajax.googleapis.com',
            'https://cdnjs.cloudflare.com',
            'https://code.jquery.com',
            'https://d3js.org',
            'https://stackpath.bootstrapcdn.com',
            'https://use.fontawesome.com',
        ],
        'style' => [
            "'self'",
            'https://stackpath.bootstrapcdn.com',
            'https://use.fontawesome.com',
        ],
        'font' => [
            "'self'",
            'data:',
            'https://use.fontawesome.com',
        ],
        'image' => [
            "'self'",
            'data:',
            'https:',
        ],
        'connect' => [
            "'self'",
            'ws:',
            'wss:',
        ],
    ],
];

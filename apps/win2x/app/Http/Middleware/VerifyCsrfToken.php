<?php

namespace App\Http\Middleware;

use Illuminate\Foundation\Http\Middleware\VerifyCsrfToken as Middleware;

class VerifyCsrfToken extends Middleware
{
    /**
     * The URIs that should be excluded from CSRF verification.
     *
     * @var array
     */
    protected $except = [
        'api/*',
        // Payment providers POST their IPNs without a browser session/token.
        // Both handlers verify the provider HMAC before touching a deposit.
        'result/cp',
        'result/pm',
    ];
	

}
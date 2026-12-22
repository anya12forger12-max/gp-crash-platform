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
        // Provider IPNs arrive as POSTs from another host. Their HMAC is
        // verified in PagesController; CSRF must not reject them with a 419.
        // Keep these exact URIs only - everything else stays CSRF-protected.
        'result/cp',
        'result/pm'
    ];
	

}
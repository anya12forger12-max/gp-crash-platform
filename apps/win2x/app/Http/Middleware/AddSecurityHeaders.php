<?php

namespace App\Http\Middleware;

use Closure;
use Symfony\Component\HttpFoundation\Response;

/**
 * Adds a restrictive Content-Security-Policy to every response.
 *
 * The legacy Blade templates contain inline scripts, so 'unsafe-inline' is
 * still required for script-src; all remote script/style/font origins are
 * allowlisted explicitly and object/frame embedding is disabled.
 */
class AddSecurityHeaders
{
    public function handle($request, Closure $next)
    {
        $response = $next($request);

        if ($response instanceof Response) {
            $response->headers->set('Content-Security-Policy', $this->policy());
            $response->headers->set('Referrer-Policy', 'strict-origin-when-cross-origin');
            $response->headers->set('X-Content-Type-Options', 'nosniff');
            $response->headers->set('X-Frame-Options', 'SAMEORIGIN');
        }

        return $response;
    }

    public function policy(): string
    {
        $csp = (array) config('security.csp', []);

        $sources = static fn(string $key, array $extra = []) => implode(' ', array_values(array_unique(array_merge(
            (array) ($csp[$key] ?? ["'self'"]),
            $extra
        ))));

        return implode('; ', [
            "default-src 'self'",
            "script-src ".$sources('script', ["'unsafe-inline'"]),
            "style-src ".$sources('style', ["'unsafe-inline'"]),
            "font-src ".$sources('font'),
            "img-src ".$sources('image'),
            "connect-src ".$sources('connect'),
            "form-action 'self' https://perfectmoney.is https://www.perfectmoney.is https://www.coinpayments.net",
            "frame-ancestors 'self'",
            "base-uri 'self'",
            "object-src 'none'",
            "upgrade-insecure-requests",
        ]);
    }
}

<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * Authenticates the /api/* game-control endpoints.
 *
 * The old implementation trusted $_SERVER['SERVER_ADDR'], which is either
 * missing in CLI/FPM or trivially spoofed with a Host/X-Forwarded-For header
 * behind a proxy. These routes are CSRF-exempt, so they must carry their own
 * authentication. Clients sign the following canonical string with HMAC-SHA256:
 *
 *   METHOD + "\n" + PATH + "\n" + CANONICAL_QUERY + "\n" +
 *   TIMESTAMP + "\n" + NONCE + "\n" + hash('sha256', RAW_BODY)
 *
 * and send the hex signature in X-Win2x-Signature. Timestamps must be within
 * the configured skew and nonces may only be used once.
 */
class secretKey
{
    const SIGNATURE_HEADER = 'X-Win2x-Signature';
    const TIMESTAMP_HEADER = 'X-Win2x-Timestamp';
    const NONCE_HEADER = 'X-Win2x-Nonce';

    /**
     * @param  \Illuminate\Http\Request  $request
     * @param  \Closure  $next
     * @return mixed
     */
    public function handle($request, Closure $next)
    {
        $secret = (string) config('security.api_secret', '');
        $context = [
            'ip' => $request->ip(),
            'method' => $request->getMethod(),
            'path' => '/'.ltrim($request->path(), '/'),
        ];

        if (strlen($secret) < 32) {
            Log::critical('api.auth.misconfigured', $context);
            return response()->json(['error' => 'API authentication is unavailable'], 403);
        }

        $signature = (string) $request->header(self::SIGNATURE_HEADER, '');
        $timestamp = (string) $request->header(self::TIMESTAMP_HEADER, '');
        $nonce = (string) $request->header(self::NONCE_HEADER, '');

        if ($signature === '' || $timestamp === '' || $nonce === '') {
            return $this->reject($request, $context, 'missing_credentials', 401);
        }

        if (!ctype_digit($timestamp) || abs(time() - (int) $timestamp) > $this->maxSkew()) {
            return $this->reject($request, $context, 'invalid_timestamp', 401);
        }

        if (!preg_match('/^[A-Za-z0-9_-]{16,128}$/', $nonce)) {
            return $this->reject($request, $context, 'invalid_nonce', 401);
        }

        $expected = hash_hmac('sha256', $this->canonicalRequest($request, $timestamp, $nonce), $secret);
        if (!hash_equals($expected, strtolower($signature))) {
            return $this->reject($request, $context, 'invalid_signature', 401);
        }

        // Cache::add is atomic on every supported driver, so concurrent replays
        // cannot both consume the same nonce.
        $nonceKey = 'api.nonce.'.hash('sha256', $secret.'|'.$nonce);
        if (!Cache::add($nonceKey, 1, $this->nonceTtl())) {
            return $this->reject($request, $context, 'replayed_nonce', 403);
        }

        Log::info('api.auth.success', $context + ['nonce' => substr($nonce, 0, 8)]);

        return $next($request);
    }

    /**
     * Build the exact byte string the client is expected to sign.
     */
    public function canonicalRequest(Request $request, string $timestamp, string $nonce): string
    {
        $query = $request->query();
        ksort($query);
        $canonicalQuery = http_build_query($query, '', '&', PHP_QUERY_RFC3986);

        return implode("\n", [
            strtoupper($request->getMethod()),
            '/'.ltrim($request->path(), '/'),
            $canonicalQuery,
            $timestamp,
            $nonce,
            hash('sha256', (string) $request->getContent()),
        ]);
    }

    private function maxSkew(): int
    {
        $skew = (int) config('security.api_max_skew', 300);
        return $skew > 0 ? $skew : 300;
    }

    private function nonceTtl(): int
    {
        // Keep a nonce blocked at least as long as a signed request is valid.
        return max($this->maxSkew(), (int) config('security.api_nonce_ttl', 300));
    }

    private function reject(Request $request, array $context, string $reason, int $status)
    {
        Log::warning('api.auth.failed', $context + ['reason' => $reason]);

        $messages = [
            'missing_credentials' => 'Missing API credentials',
            'invalid_timestamp' => 'Invalid or expired request timestamp',
            'invalid_nonce' => 'Invalid request nonce',
            'invalid_signature' => 'Invalid request signature',
            'replayed_nonce' => 'Request nonce has already been used',
        ];

        return response()->json(['error' => $messages[$reason]], $status);
    }
}

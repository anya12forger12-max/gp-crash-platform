<?php

namespace App\Http\Middleware;

use Closure;

class secretKey
{

    /**
     * Guard the internal game-control endpoints (/api/*).
     *
     * Every caller must present the configured GAME_SERVICE_TOKEN in the
     * X-Service-Token header (constant-time comparison). The legacy
     * REMOTE_ADDR/SERVER_ADDR check is never used: behind a same-host reverse
     * proxy it lets arbitrary external requests through, and an unset token
     * must not fail open.
     */
    public function handle($request, Closure $next)
    {
        $deny = function() {
            return response()->json(['error' => 'Invalid Request'], 403);
        };

        $configured = (string) getenv('GAME_SERVICE_TOKEN');
        $provided = (string) $request->header('X-Service-Token', '');
        if($configured === '' || $provided === '' || !hash_equals($configured, $provided)) return $deny();

        return $next($request);
    }
}

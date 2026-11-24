<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Support\Facades\Log;

/**
 * Blocks accounts that are banned from moving value (withdrawals, exchanges,
 * promo redemptions, deposits and bets). Login, profile history and the chat
 * appeal route deliberately remain reachable so a banned player can appeal.
 */
class EnsureNotBanned
{
    public function handle($request, Closure $next)
    {
        $user = $request->user();

        if ($user && $user->ban) {
            Log::warning('banned_user.value_action_blocked', [
                'user_id' => $user->id,
                'path' => '/'.ltrim($request->path(), '/'),
                'ip' => $request->ip(),
            ]);

            return response()->json([
                'success' => false,
                'type' => 'error',
                'msg' => 'This account is banned. Value transfers are disabled.',
            ], 403);
        }

        return $next($request);
    }
}

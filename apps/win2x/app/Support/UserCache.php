<?php namespace App\Support;

use Illuminate\Support\Facades\Cache;

/**
 * User-scoped cache cleanup.
 *
 * Logging out used to call Cache::flush(), which erased every user's throttles
 * and shared game state. Only keys belonging to the logout user may be removed.
 */
final class UserCache
{
    /** @return string[] */
    public static function keys(int $userId): array
    {
        return [
            'action.user.'.$userId,
            'addmsg.user.'.$userId,
            'bal.balance.user.'.$userId,
            'bal.bonus.user.'.$userId,
        ];
    }

    public static function forget(int $userId): void
    {
        foreach (self::keys($userId) as $key) {
            Cache::forget($key);
        }
    }
}

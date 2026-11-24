<?php namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;

/**
 * Deploy-time session invalidation. Deleting the stored sessions forces every
 * browser to present a new session ID on its next request.
 */
class InvalidateSessions extends Command
{
    protected $signature = 'sessions:invalidate';
    protected $description = 'Delete all existing sessions and generate a fresh session id';

    public function handle(): int
    {
        $driver = (string) config('session.driver', 'file');

        if ($driver === 'file') {
            $removed = 0;
            foreach (glob(storage_path('framework/sessions/*')) ?: [] as $file) {
                if (is_file($file) && !str_starts_with(basename($file), '.')) {
                    @unlink($file);
                    $removed++;
                }
            }
            $this->info("Removed {$removed} file sessions.");
            Log::info('sessions.invalidated', ['driver' => $driver, 'count' => $removed]);
        } elseif ($driver === 'redis') {
            $prefix = (string) config('session.prefix', '');
            if ($prefix === '') {
                $this->warn('Redis sessions have no session.prefix; refusing to scan a shared Redis instance.');
                Log::warning('sessions.invalidate_skipped', ['driver' => $driver, 'reason' => 'no_prefix']);
                return 1;
            }
            // A dedicated prefix makes it safe to enumerate only session keys.
            $redis = \Redis::connection(config('session.connection'));
            $cursor = null;
            $removed = 0;
            do {
                [$cursor, $keys] = $redis->scan($cursor, 'MATCH', $prefix.'*', 'COUNT', 500);
                foreach ($keys as $key) {
                    $redis->del($key);
                    $removed++;
                }
            } while ($cursor != 0);
            $this->info("Removed {$removed} Redis sessions.");
            Log::info('sessions.invalidated', ['driver' => $driver, 'count' => $removed]);
        } else {
            $this->warn('No session invalidation routine for driver '.$driver);
            Log::warning('sessions.invalidate_skipped', ['driver' => $driver]);
            return 1;
        }

        // The next request receives a newly generated session id; authenticate
        // after deployment to obtain a fresh login session.
        return 0;
    }
}

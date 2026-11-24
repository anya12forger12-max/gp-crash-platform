<?php namespace App\Support;

use InvalidArgumentException;

/**
 * Commit-reveal protocol used by rounds that advertise verifiable outcomes.
 *
 *  1. Before the bet, the server generates a 256-bit server seed and publishes
 *     HASH(server seed). The client may supply its own seed at bet time.
 *  2. Once the bet is fixed, the server commits with
 *     HMAC-SHA256(server seed, round id | client seed | bet data).
 *  3. The outcome is derived only from a second, domain-separated HMAC of the
 *     same inputs; no re-rolling and no profit-based adjustment is possible.
 *  4. After settlement the server reveals both seeds, and anybody can verify
 *     the seed hash, the commitment, and the outcome.
 */
final class ProvablyFair
{
    public const VERSION = 1;

    public static function newServerSeed(): string
    {
        return bin2hex(random_bytes(32));
    }

    public static function newRoundId(string $game): string
    {
        return $game.':'.bin2hex(random_bytes(16));
    }

    public static function seedCommitment(string $serverSeed): string
    {
        return hash('sha256', $serverSeed);
    }

    /**
     * Canonical, unambiguous input encoding for all protocol messages.
     */
    public static function message(string $roundId, string $clientSeed, string $betData, string $label = 'commit'): string
    {
        return implode('|', [
            self::VERSION,
            $label,
            $roundId,
            $clientSeed,
            $betData,
        ]);
    }

    public static function commit(string $serverSeed, string $roundId, string $betData, string $clientSeed = ''): string
    {
        return hash_hmac('sha256', self::message($roundId, $clientSeed, $betData), $serverSeed);
    }

    public static function verify(string $commit, string $serverSeed, string $roundId, string $betData, string $clientSeed = ''): bool
    {
        return hash_equals($commit, self::commit($serverSeed, $roundId, $betData, $clientSeed));
    }

    /**
     * Uniform integer in [$min, $max] via rejection sampling (no modulo bias).
     */
    public static function roll(string $serverSeed, string $roundId, string $betData, string $clientSeed = '', int $min = 0, int $max = 10000): int
    {
        if ($min > $max) {
            throw new InvalidArgumentException('min must not exceed max');
        }

        $span = $max - $min + 1;
        $limit = intdiv(PHP_INT_MAX, $span) * $span;
        $bytes = hash_hmac('sha256', self::message($roundId, $clientSeed, $betData, 'roll'), $serverSeed, true);

        $candidate = 0;
        $offset = 0;
        while (true) {
            $chunk = substr($bytes, $offset, 8);
            if (strlen($chunk) < 8) {
                $bytes .= hash_hmac('sha256', self::message($roundId, $clientSeed, $betData, 'roll-'.$offset), $serverSeed, true);
                continue;
            }
            $candidate = unpack('J', $chunk)[1] & PHP_INT_MAX;
            if ($candidate < $limit) {
                break;
            }
            $offset += 8;
        }

        return $min + ($candidate % $span);
    }

    /**
     * Client seeds are user-controlled strings; bound their size so they
     * cannot be used to bloat the audit table or the verification response.
     */
    public static function normalizeClientSeed(?string $seed): string
    {
        $seed = trim((string) $seed);
        if ($seed === '') {
            return '';
        }
        if (!preg_match('/^[A-Za-z0-9_-]{1,64}$/', $seed)) {
            throw new InvalidArgumentException('Invalid client seed');
        }
        return $seed;
    }
}

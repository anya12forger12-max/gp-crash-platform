<?php namespace App\Support;

use InvalidArgumentException;

/**
 * Shared cURL defaults for outbound payment-provider calls.
 *
 * All provider endpoints must be HTTPS and the TLS certificate and hostname
 * must be verified. Redirects are disabled so a provider cannot bounce the
 * request to another origin after authentication headers have been added.
 */
final class SecureHttpClient
{
    /**
     * @return array<int, mixed>
     */
    public static function options(string $url): array
    {
        if (strtolower((string) parse_url($url, PHP_URL_SCHEME)) !== 'https') {
            throw new InvalidArgumentException('Payment provider URLs must use HTTPS');
        }

        return [
            CURLOPT_URL => $url,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FAILONERROR => true,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 30,
        ];
    }

    /**
     * CoinPayments returns {"error":"ok", ...} on success. Anything else must
     * be surfaced as an error instead of being treated as a successful payout
     * or exchange-rate response.
     *
     * @param  array<string, mixed>|null  $decoded
     * @return array<string, mixed>
     */
    public static function validateCoinPaymentsResponse(?array $decoded): array
    {
        if ($decoded === null || !array_key_exists('error', $decoded) || !is_scalar($decoded['error'])) {
            return ['error' => 'Unexpected CoinPayments response'];
        }

        if (strtolower(trim((string) $decoded['error'])) !== 'ok') {
            return ['error' => 'CoinPayments error: '.(string) $decoded['error']];
        }

        return $decoded;
    }
}

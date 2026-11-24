<?php namespace App\Support;

use InvalidArgumentException;

/**
 * Minimal Perfect Money confirmation client.
 *
 * Credentials are sent in the POST body (never in the URL, where they end up
 * in proxy logs and browser history) and TLS certificate/hostname checks are
 * always enabled. The HTML confirmation reply is parsed into a whitelist of
 * hidden fields; no markup is ever trusted or reflected.
 */
final class PerfectMoneyClient
{
    const ENDPOINT = 'https://perfectmoney.is/acct/confirm.asp';

    /**
     * @param  array<string, scalar|null>  $params
     * @return array{ok: bool, fields: array<string, string>, error: string}
     */
    public function confirmWithdrawal(array $params): array
    {
        $fields = [
            'AccountID' => trim((string) ($params['AccountID'] ?? '')),
            'PassPhrase' => (string) ($params['PassPhrase'] ?? ''),
            'Payer_Account' => trim((string) ($params['Payer_Account'] ?? '')),
            'Payee_Account' => trim((string) ($params['Payee_Account'] ?? '')),
            'Amount' => (string) ($params['Amount'] ?? ''),
            'Memo' => trim((string) ($params['Memo'] ?? '')),
            'PAYMENT_ID' => (string) ($params['PAYMENT_ID'] ?? ''),
        ];

        foreach (['AccountID', 'PassPhrase', 'Payer_Account', 'Payee_Account', 'Amount', 'PAYMENT_ID'] as $required) {
            if ($fields[$required] === '') {
                return ['ok' => false, 'fields' => [], 'error' => 'Missing withdrawal parameter: '.$required];
            }
        }
        if (!is_numeric($fields['Amount']) || (float) $fields['Amount'] <= 0) {
            return ['ok' => false, 'fields' => [], 'error' => 'Invalid withdrawal amount'];
        }

        $ch = curl_init();
        curl_setopt_array($ch, [
            CURLOPT_URL => self::ENDPOINT,
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => http_build_query($fields, '', '&'),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FAILONERROR => true,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_TIMEOUT => 30,
        ]);

        $body = curl_exec($ch);
        if (!is_string($body) || $body === '') {
            $error = curl_error($ch);
            curl_close($ch);
            if (function_exists('logger')) {
                logger()->warning('perfectmoney.transport_error', ['error' => $error]);
            }
            return ['ok' => false, 'fields' => [], 'error' => 'Connection error'];
        }
        curl_close($ch);

        return $this->parseReply($body);
    }

    /**
     * Extract only the known hidden inputs. Provider errors are surfaced to the
     * caller instead of being silently treated as a successful payout.
     *
     * @return array{ok: bool, fields: array<string, string>, error: string}
     */
    public function parseReply(string $body): array
    {
        if (!preg_match_all("/<input\\s+name='([A-Za-z0-9_]+)'\\s+type='hidden'\\s+value='([^']*)'\\s*\\/?>/i", $body, $matches, PREG_SET_ORDER)) {
            return ['ok' => false, 'fields' => [], 'error' => 'Invalid provider response'];
        }

        $fields = [];
        foreach ($matches as $item) {
            $fields[$item[1]] = html_entity_decode($item[2], ENT_QUOTES | ENT_HTML5, 'UTF-8');
        }

        if (isset($fields['ERROR']) && $fields['ERROR'] !== '') {
            return ['ok' => false, 'fields' => [], 'error' => $fields['ERROR']];
        }

        foreach (['PAYMENT_BATCH_NUM', 'PAYMENT_ID', 'PAYMENT_AMOUNT'] as $required) {
            if (!isset($fields[$required]) || $fields[$required] === '') {
                return ['ok' => false, 'fields' => [], 'error' => 'Incomplete provider response'];
            }
        }

        return ['ok' => true, 'fields' => $fields, 'error' => ''];
    }
}

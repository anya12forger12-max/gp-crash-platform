<?php namespace Tests\Unit;

use App\Support\SecureHttpClient;
use InvalidArgumentException;
use PHPUnit\Framework\TestCase;

final class SecureHttpClientTest extends TestCase
{
    public function testProviderUrlsMustUseHttps(): void
    {
        $this->expectException(InvalidArgumentException::class);
        SecureHttpClient::options('http://perfectmoney.is/acct/confirm.asp');
    }

    public function testTlsVerificationIsAlwaysEnabledAndRedirectsAreDisabled(): void
    {
        $options = SecureHttpClient::options('https://www.coinpayments.net/api.php');

        $this->assertSame('https://www.coinpayments.net/api.php', $options[CURLOPT_URL]);
        $this->assertTrue($options[CURLOPT_SSL_VERIFYPEER]);
        $this->assertSame(2, $options[CURLOPT_SSL_VERIFYHOST]);
        $this->assertFalse($options[CURLOPT_FOLLOWLOCATION]);
    }

    public function testCoinPaymentsOkResponseIsAccepted(): void
    {
        $response = SecureHttpClient::validateCoinPaymentsResponse(['error' => 'ok', 'amount' => '1.00']);

        $this->assertSame('1.00', $response['amount']);
    }

    public function testCoinPaymentsErrorResponseIsNotTreatedAsSuccess(): void
    {
        $response = SecureHttpClient::validateCoinPaymentsResponse(['error' => 'Invalid API key']);

        $this->assertStringContainsString('Invalid API key', $response['error']);
    }

    public function testMalformedProviderResponseIsRejected(): void
    {
        foreach ([null, ['amount' => '1.00'], ['error' => ['nested']]] as $body) {
            $response = SecureHttpClient::validateCoinPaymentsResponse($body);
            $this->assertStringContainsString('Unexpected CoinPayments response', $response['error']);
        }
    }
}

<?php namespace Tests\Unit;

use App\Support\PerfectMoneyClient;
use PHPUnit\Framework\TestCase;

final class PerfectMoneyClientTest extends TestCase
{
    public function testItExtractsOnlyKnownConfirmationFields(): void
    {
        $body = "<html><body>\n"
            ."<input name='PAYMENT_BATCH_NUM' type='hidden' value='12345'>\n"
            ."<input name='PAYMENT_ID' type='hidden' value='42'>\n"
            ."<input name='PAYMENT_AMOUNT' type='hidden' value='10.50'>\n"
            ."<script>alert('provider markup must never be trusted')</script>\n"
            ."</body></html>";

        $result = (new PerfectMoneyClient())->parseReply($body);

        $this->assertTrue($result['ok']);
        $this->assertSame('12345', $result['fields']['PAYMENT_BATCH_NUM']);
        $this->assertSame('42', $result['fields']['PAYMENT_ID']);
        $this->assertSame('10.50', $result['fields']['PAYMENT_AMOUNT']);
        $this->assertArrayNotHasKey('script', $result['fields']);
    }

    public function testProviderErrorIsSurfaced(): void
    {
        $body = "<input name='ERROR' type='hidden' value='Not enough funds'>";

        $result = (new PerfectMoneyClient())->parseReply($body);

        $this->assertFalse($result['ok']);
        $this->assertSame('Not enough funds', $result['error']);
    }

    public function testIncompleteConfirmationIsRejected(): void
    {
        $body = "<input name='PAYMENT_ID' type='hidden' value='42'>";

        $result = (new PerfectMoneyClient())->parseReply($body);

        $this->assertFalse($result['ok']);
        $this->assertSame('Incomplete provider response', $result['error']);
    }

    public function testGarbageResponseIsRejected(): void
    {
        $result = (new PerfectMoneyClient())->parseReply('<html>no hidden fields</html>');

        $this->assertFalse($result['ok']);
        $this->assertSame('Invalid provider response', $result['error']);
    }

    public function testMissingCredentialsAreRejectedBeforeAnyNetworkCall(): void
    {
        $result = (new PerfectMoneyClient())->confirmWithdrawal(['PassPhrase' => 'secret']);

        $this->assertFalse($result['ok']);
        $this->assertStringContainsString('AccountID', $result['error']);
    }
}

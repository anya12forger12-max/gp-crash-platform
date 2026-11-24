<?php namespace Tests\Unit;

use App\Http\Middleware\VerifyCsrfToken;
use PHPUnit\Framework\TestCase;
use ReflectionClass;

final class CsrfExemptionTest extends TestCase
{
    public function testOnlyTheTwoPaymentIpnsAndTheInternalApiAreExempt(): void
    {
        $middleware = (new ReflectionClass(VerifyCsrfToken::class))->newInstanceWithoutConstructor();
        $property = (new ReflectionClass(VerifyCsrfToken::class))->getProperty('except');
        $except = $property->getValue($middleware);

        $this->assertContains('api/*', $except);
        $this->assertContains('result/cp', $except);
        $this->assertContains('result/pm', $except);
        $this->assertCount(3, $except, 'No additional CSRF exemptions may be added.');
    }
}

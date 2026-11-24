<?php namespace Tests\Feature;

use App\Http\Middleware\AddSecurityHeaders;
use Illuminate\Http\Request;
use Tests\TestCase;

final class SecurityHeadersTest extends TestCase
{
    public function testResponsesCarryARestrictiveContentSecurityPolicy(): void
    {
        $response = (new AddSecurityHeaders())->handle(
            Request::create('/'),
            fn () => response('ok', 200)
        );

        $csp = $response->headers->get('Content-Security-Policy');

        $this->assertStringContainsString("default-src 'self'", $csp);
        $this->assertStringContainsString("object-src 'none'", $csp);
        $this->assertStringContainsString("frame-ancestors 'self'", $csp);
        $this->assertStringContainsString('upgrade-insecure-requests', $csp);
        $this->assertStringContainsString('https://cdnjs.cloudflare.com', $csp);
        $this->assertStringNotContainsString('unsafe-eval', $csp);
        $this->assertSame('nosniff', $response->headers->get('X-Content-Type-Options'));
        $this->assertSame('SAMEORIGIN', $response->headers->get('X-Frame-Options'));
        $this->assertSame('strict-origin-when-cross-origin', $response->headers->get('Referrer-Policy'));
    }
}

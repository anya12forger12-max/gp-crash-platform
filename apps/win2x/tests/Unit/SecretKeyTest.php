<?php namespace Tests\Unit;

use App\Http\Middleware\secretKey;
use Illuminate\Http\Request;
use Tests\TestCase;

final class SecretKeyTest extends TestCase
{
    private const SECRET = '0123456789abcdef0123456789abcdef';

    protected function setUp(): void
    {
        parent::setUp();
        config([
            'security.api_secret' => self::SECRET,
            'security.api_max_skew' => 300,
            'security.api_nonce_ttl' => 300,
        ]);
    }

    public function testSignedRequestIsAccepted(): void
    {
        $request = $this->request('{"amount":1}', $this->nonce());
        $this->sign($request, self::SECRET, (string) time(), (string) $request->headers->get('X-Win2x-Nonce'));

        $response = $this->handle($request);

        $this->assertSame(200, $response->getStatusCode());
        $this->assertSame('ok', $response->getContent());
    }

    public function testMissingCredentialsAreRejected(): void
    {
        $response = $this->handle($this->request('{}', $this->nonce(), false));

        $this->assertSame(401, $response->getStatusCode());
        $this->assertSame('Missing API credentials', $response->getData(true)['error']);
    }

    public function testTamperedBodyIsRejected(): void
    {
        $nonce = $this->nonce();
        $timestamp = (string) time();
        $request = $this->request('{"amount":1}', $nonce);
        // Sign a different body than the one actually sent.
        $this->sign($request, self::SECRET, $timestamp, $nonce, '{"amount":100}');

        $response = $this->handle($request);

        $this->assertSame(401, $response->getStatusCode());
        $this->assertSame('Invalid request signature', $response->getData(true)['error']);
    }

    public function testTamperedQueryIsRejected(): void
    {
        $nonce = $this->nonce();
        $timestamp = (string) time();
        $request = $this->request('{}', $nonce);
        $this->sign($request, self::SECRET, $timestamp, $nonce);

        $request->query->set('injected', '1');

        $this->assertSame(401, $this->handle($request)->getStatusCode());
    }

    public function testExpiredTimestampIsRejected(): void
    {
        $nonce = $this->nonce();
        $timestamp = (string) (time() - 3600);
        $request = $this->request('{}', $nonce);
        $this->sign($request, self::SECRET, $timestamp, $nonce);

        $response = $this->handle($request);

        $this->assertSame(401, $response->getStatusCode());
        $this->assertSame('Invalid or expired request timestamp', $response->getData(true)['error']);
    }

    public function testReplayedNonceIsRejected(): void
    {
        $nonce = $this->nonce();
        $timestamp = (string) time();
        $first = $this->request('{}', $nonce);
        $this->sign($first, self::SECRET, $timestamp, $nonce);
        $second = $this->request('{}', $nonce);
        $this->sign($second, self::SECRET, $timestamp, $nonce);

        $this->assertSame(200, $this->handle($first)->getStatusCode());

        $response = $this->handle($second);
        $this->assertSame(403, $response->getStatusCode());
        $this->assertSame('Request nonce has already been used', $response->getData(true)['error']);
    }

    public function testUnconfiguredSecretFailsClosed(): void
    {
        config(['security.api_secret' => 'too-short']);
        $nonce = $this->nonce();
        $request = $this->request('{}', $nonce);
        $this->sign($request, 'too-short', (string) time(), $nonce);

        $response = $this->handle($request);

        $this->assertSame(403, $response->getStatusCode());
        $this->assertSame('API authentication is unavailable', $response->getData(true)['error']);
    }

    private function request(string $body, string $nonce, bool $withCredentials = true): Request
    {
        $server = [];
        if ($withCredentials) {
            $server = [
                'HTTP_X_WIN2X_NONCE' => $nonce,
                'HTTP_X_WIN2X_TIMESTAMP' => (string) time(),
                'HTTP_X_WIN2X_SIGNATURE' => str_repeat('0', 64),
            ];
        }

        return Request::create('/api/game/action?z=1&a=2', 'POST', [], [], [], $server, $body);
    }

    /**
     * Independently construct the canonical HMAC string instead of calling the
     * middleware's own helper, so a broken helper cannot make the test pass.
     */
    private function sign(Request $request, string $secret, string $timestamp, string $nonce, ?string $body = null): void
    {
        $query = $request->query();
        ksort($query);

        $canonical = implode("\n", [
            'POST',
            '/api/game/action',
            http_build_query($query, '', '&', PHP_QUERY_RFC3986),
            $timestamp,
            $nonce,
            hash('sha256', $body ?? (string) $request->getContent()),
        ]);

        $request->headers->set(secretKey::TIMESTAMP_HEADER, $timestamp);
        $request->headers->set(secretKey::NONCE_HEADER, $nonce);
        $request->headers->set(secretKey::SIGNATURE_HEADER, hash_hmac('sha256', $canonical, $secret));
    }

    private function handle(Request $request)
    {
        return (new secretKey())->handle($request, fn () => response('ok', 200));
    }

    private function nonce(): string
    {
        return bin2hex(random_bytes(16));
    }
}

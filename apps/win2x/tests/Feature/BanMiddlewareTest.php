<?php namespace Tests\Feature;

use App\Http\Middleware\EnsureNotBanned;
use Illuminate\Http\Request;
use Tests\TestCase;

final class BanMiddlewareTest extends TestCase
{
    public function testBannedUsersCannotMoveValue(): void
    {
        $user = (object) ['id' => 7, 'ban' => 1];
        $request = $this->requestFor($user);

        $response = $this->handle($request);

        $this->assertSame(403, $response->getStatusCode());
        $this->assertFalse($response->getData(true)['success']);
    }

    public function testUnbannedUsersAndGuestsAreAllowedThrough(): void
    {
        $unbanned = $this->handle($this->requestFor((object) ['id' => 8, 'ban' => 0]));
        $guest = $this->handle($this->requestFor(null));

        $this->assertSame(200, $unbanned->getStatusCode());
        $this->assertSame(200, $guest->getStatusCode());
    }

    private function requestFor(?object $user): Request
    {
        $request = Request::create('/withdraw', 'POST');
        $request->setUserResolver(fn () => $user);

        return $request;
    }

    private function handle(Request $request)
    {
        return (new EnsureNotBanned())->handle($request, fn () => response('ok', 200));
    }
}

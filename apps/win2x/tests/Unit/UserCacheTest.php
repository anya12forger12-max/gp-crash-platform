<?php namespace Tests\Unit;

use App\Support\UserCache;
use Illuminate\Support\Facades\Cache;
use Tests\TestCase;

final class UserCacheTest extends TestCase
{
    public function testLogoutCleanupIsScopedToOneUser(): void
    {
        Cache::put('action.user.1', 'first', 60);
        Cache::put('action.user.2', 'second', 60);
        Cache::put('addmsg.user.1', 'message', 60);
        Cache::put('api.nonce.shared', 'shared', 60);

        UserCache::forget(1);

        $this->assertNull(Cache::get('action.user.1'));
        $this->assertNull(Cache::get('addmsg.user.1'));
        $this->assertSame('second', Cache::get('action.user.2'));
        $this->assertSame('shared', Cache::get('api.nonce.shared'));
        $this->assertNotContains('api.nonce.user.1', UserCache::keys(1));
    }
}

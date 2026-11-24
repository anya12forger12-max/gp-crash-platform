<?php namespace App\Http\Controllers;

use Socialite;
use App\User;
use App\Profit;
use Auth;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Input;
use Illuminate\Support\Facades\Cookie;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Session;
use App\Support\UserCache;

class AuthController extends Controller {

    public function __construct() {
        parent::__construct();
    }
	
    public function login($provider)
    {
        return Socialite::driver($provider)->redirect();
    }

    public function callback($provider)
    {
		try { 
			$user = json_decode(json_encode(Socialite::driver($provider)->stateless()->user()));
		} catch (\Exception $e) { 
			return redirect()->route('index')->with('error', 'Session data is out of date, please try again!'); 
		}
        if(isset($user->returnUrl)) return redirect('/');
        $user = $this->createOrGetUser($user, $provider);
        Auth::login($user, true);
        return redirect()->intended('/');
    }

    public function createOrGetUser($socialUser, $provider) {
        // Socialite exposes mapped attributes on the user object itself. The
        // old code dereferenced ->user for vkontakte/google, which crashes
        // with current Socialite versions. Normalise every provider first.
        $profile = \App\Support\SocialProfile::fromSocialite($socialUser, $provider);
        $identity = $profile->identity();
        $ids = $profile->lookupIds();

        // Provider ids are only unique per provider, so a bare id must never
        // be used as a cross-provider account key. Prefer the namespaced
        // identity; fall back to the legacy bare id only for existing rows.
        $u = User::where('user_id', $identity)->first();
        if(!$u && count($ids) > 1) {
            $u = User::where('user_id', $ids[1])->first();
        }

        $ref_id = Cookie::get('ref');
        $ref = User::where('unique_id', $ref_id)->first();
        $plus = 0;
        $ban = 0;
        $ban_reason = null;

        $ipCheck = User::where('ban', 0)->where('ip', request()->ip())->where('is_admin', 0)->first();
        $banCheck = User::where('ban', 1)->whereIn('user_id', $ids)->where('is_admin', 0)->count();
        $linkedElsewhere = !is_null($ipCheck) && !in_array($ipCheck->user_id, $ids, true);
        if($linkedElsewhere || $banCheck > 0) {
            $ban = 1;
            $ban_reason = 'Violation of rules 7.4.1. - "It is forbidden to register more than one account through the site. Such actions will result in account blocking"';
        }

        if($u) {
            // Upgrade legacy bare ids to the scoped identity so a different
            // provider can never resolve to this account in the future.
            User::where('id', $u->id)->update([
                'user_id'   => $identity,
                'username'  => $profile->name,
                'avatar'    => $profile->avatar,
                'ip'        => request()->ip(),
                'ban'       => $ban,
                'ban_reason' => $ban_reason
            ]);
            return User::find($u->id);
        }

        if(!is_null($ref) && !$ban) {
            $ref->link_reg += 1;
            $ref->save();
            $plus = $this->settings->ref_sum;
            if($plus > 0) Profit::create([
                'game' => 'ref',
                'sum' => -$plus
            ]);
        } else {
            $ref_id = null;
        }

        return User::create([
            'unique_id' => bin2hex(random_bytes(6)),
            'user_id'   => $identity,
            'username'  => $profile->name,
            'avatar'    => $profile->avatar,
            'ip'        => request()->ip(),
            'balance'   => $plus,
            'ref_id'    => $ref_id,
            'ban'       => $ban,
            'ban_reason' => $ban_reason
        ]);
    }

    public function logout()
    {
		// Never flush the shared cache: one user's logout must not clear
		// throttles, game state or API nonces for every other player.
		if($this->user) UserCache::forget((int) $this->user->id);
        Auth::logout();
		Session::flush();
        return redirect()->intended('/');
    }
}
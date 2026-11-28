<?php namespace App\Http\Controllers;

use App\User;
use App\Jackpot;
use App\Wheel;
use App\Crash;
use App\CoinFlip;
use App\Battle;
use App\Dice;
use App\Settings;
use App\Withdraw;
use Illuminate\Foundation\Bus\DispatchesJobs;
use Illuminate\Routing\Controller as BaseController;
use Illuminate\Foundation\Validation\ValidatesRequests;
use Illuminate\Foundation\Auth\Access\AuthorizesRequests;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Redis;
use Auth;
use DB;
use Carbon\Carbon;
use Storage;

class Controller extends BaseController
{
    use AuthorizesRequests, DispatchesJobs, ValidatesRequests;

    protected $user;
	public $ch = null;

    public function __construct()
    {
        $this->middleware(function ($request, $next) {
            $this->user = Auth::user();
            view()->share('u', $this->user);
            return $next($request);
        });
        Carbon::setLocale('en');
        $this->redis = Redis::connection();
		$this->settings = Settings::first();
        view()->share('gws', $this->getWithSettings());
        view()->share('messages', $this->chatMessage());
        view()->share('stats', $this->stats());
		view()->share('settings', $this->settings);
		// Share the accessor, not the result: the ticker is only contacted when
		// a view actually renders a BTC conversion, and then only via cache.
		view()->share('btcr', function () {
			return $this->btcr();
		});
		view()->share('rates', $this->rates());
    }
	
	public function getWithSettings() {
        $settings = Settings::where('id', 1)->select('vk_url', 'bonus_group_time', 'max_active_ref', 'exchange_min', 'exchange_curs', 'pm_fee', 'pm_min', 'coinpayments_fee', 'coinpayments_min')->first();
        return $settings;
    }
	
	public function chatMessage() {
        $messages = ChatController::chat();
        return $messages;
    }
	
	public function stats() {
        $countUsers = User::count();
        $countUsersToday = User::where('created_at', '>=', Carbon::today())->count();
		$jackpot = Jackpot::where('status', 3)->orderBy('id', 'desc')->count();
		$wheel = Wheel::where('status', 3)->orderBy('id', 'desc')->count();
		$crash = Crash::where('status', 2)->orderBy('id', 'desc')->count();
		$coin = CoinFlip::where('status', 1)->orderBy('id', 'desc')->count();
		$battle = Battle::where('status', 3)->orderBy('id', 'desc')->count();
		$dice = Dice::orderBy('id', 'desc')->count();
		$totalGames = $jackpot+$wheel+$crash+$coin+$battle+$dice;
		$totalWithdraw = Withdraw::where('status', 1)->sum('value');
		
		$data = [
			'countUsers' => $countUsers,
			'countUsersToday' => $countUsersToday,
			'totalGames' => $totalGames,
			'totalWithdraw' => $totalWithdraw
		];
        return $data;
    }
	
	public function btcr() {
		// Cache the numeric rate so a slow/unreachable ticker cannot add latency
		// or break every rendered page. A previous good value is preferred over
		// the configured fallback when the provider is unavailable.
		return Cache::remember('btc_rate_usd', 300, function () {
			$fallback = (float) Cache::get('btc_rate_usd.last_good', (float) env('BTC_USD_FALLBACK', 1));
			$context = stream_context_create([
				'http' => ['timeout' => 2],
				'ssl'  => ['verify_peer' => true, 'verify_peer_name' => true]
			]);

			try {
				$body = @file_get_contents('https://blockchain.info/ticker', false, $context);
				if($body !== false) {
					$decoded = json_decode($body);
					if(is_object($decoded) && isset($decoded->USD->last) && is_numeric($decoded->USD->last) && (float)$decoded->USD->last > 0) {
						$rate = (float)$decoded->USD->last;
						Cache::put('btc_rate_usd.last_good', $rate, now()->addDay());
						return $rate;
					}
				}
			} catch (\Throwable $e) {
				// Fall through to the cached numeric value.
			}

			return $fallback > 0 ? $fallback : 1.0;
		});
    }
	
	public function rates() {
        $content = Storage::disk('local')->get('currency.json');
		
		return $content;
    }
	
	public function api_call($cmd, $req = array()) {
    	$req['version'] = 1;
		$req['cmd'] = $cmd;
		$req['key'] = $this->settings->public_key;
		$req['format'] = 'json';
		$post_data = http_build_query($req, '', '&');
		$hmac = hash_hmac('sha512', $post_data, $this->settings->private_key);
		if($this->ch === null) {
			$this->ch = curl_init('https://www.coinpayments.net/api.php');
			curl_setopt($this->ch, CURLOPT_FAILONERROR, TRUE);
			curl_setopt($this->ch, CURLOPT_RETURNTRANSFER, TRUE);
			curl_setopt($this->ch, CURLOPT_SSL_VERIFYPEER, TRUE);
			curl_setopt($this->ch, CURLOPT_SSL_VERIFYHOST, 2);
			curl_setopt($this->ch, CURLOPT_CONNECTTIMEOUT, 5);
			curl_setopt($this->ch, CURLOPT_TIMEOUT, 15);
		}
		curl_setopt($this->ch, CURLOPT_HTTPHEADER, array('HMAC: '.$hmac));
		curl_setopt($this->ch, CURLOPT_POSTFIELDS, $post_data);
	    
		$data = curl_exec($this->ch);                
		if($data !== FALSE) {
			if(PHP_INT_SIZE < 8 && version_compare(PHP_VERSION, '5.4.0') >= 0) {
				$dec = json_decode($data, TRUE, 512, JSON_BIGINT_AS_STRING);
			} else {
				$dec = json_decode($data, TRUE);
			}
			if($dec !== NULL && count($dec)) {
				return $dec;
			} else {
				return array('error' => 'Unable to parse JSON result ('.json_last_error().')');
			}
		} else {
			return array('error' => 'cURL error: '.curl_error($this->ch));
		}
	}

	/**
	 * Cryptographically secure replacement for mt_rand().
	 *
	 * Real-money game outcomes must be unpredictable. The Mersenne Twister
	 * behind mt_rand()/rand()/shuffle() can be reconstructed from a modest
	 * number of observed outputs (crash multipliers are public), letting an
	 * attacker predict future rounds. random_int() uses the OS CSPRNG.
	 * Argument order is normalised to match mt_rand()'s lenient behaviour.
	 */
	protected function secureInt($min, $max) {
		if ($min > $max) { $t = $min; $min = $max; $max = $t; }
		return random_int($min, $max);
	}

	/** Secure equivalent of array_rand(), including its $num > 1 key-array form. */
	protected function secureArrayKey($array, $num = 1) {
		$keys = array_keys($array);
		$count = count($keys);
		if ($num === 1) {
			return $keys[random_int(0, $count - 1)];
		}
		if ($num >= $count) {
			$this->secureShuffle($keys);
			return $keys;
		}
		for ($i = 0; $i < $num; $i++) {
			$j = random_int($i, $count - 1);
			$t = $keys[$i]; $keys[$i] = $keys[$j]; $keys[$j] = $t;
		}
		return array_slice($keys, 0, $num);
	}

	/** Secure Fisher-Yates shuffle; reindexes exactly like native shuffle(). */
	protected function secureShuffle(array &$array) {
		$values = array_values($array);
		for ($i = count($values) - 1; $i > 0; $i--) {
			$j = random_int(0, $i);
			$t = $values[$i]; $values[$i] = $values[$j]; $values[$j] = $t;
		}
		$array = $values;
	}

	/**
	 * End only the current session and drop only this user's rate-limit keys.
	 * Cache::flush() here would clear every other player's action locks and the
	 * shared BTC rate cache.
	 */
	protected function logoutCurrentUser(Request $request)
	{
		$userId = Auth::id();
		if($userId) {
			foreach ([
				'action.user.' . $userId,
				'addmsg.user.' . $userId,
				'bal.balance.user.' . $userId,
				'bal.bonus.user.' . $userId
			] as $key) {
				Cache::forget($key);
			}
		}

		Auth::logout();
		$request->session()->invalidate();
		$request->session()->regenerateToken();

		return redirect('/');
	}

}
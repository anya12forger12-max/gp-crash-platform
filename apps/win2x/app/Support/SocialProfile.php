<?php namespace App\Support;

/**
 * Normalised identity extracted from a Socialite user.
 *
 * Socialite exposes mapped attributes on the object itself, not through a
 * `user` property. Older code in this application dereferenced `->user` for
 * vkontakte and google, which crashes with current Socialite versions. Raw
 * provider fields are accepted as a fallback so existing sessions keep working.
 */
final class SocialProfile
{
    public function __construct(
        public readonly string $provider,
        public readonly string $providerId,
        public readonly string $name,
        public readonly string $avatar,
    ) {
    }

    public static function fromSocialite(object $user, string $provider): self
    {
        $raw = isset($user->user) && is_object($user->user) ? $user->user : null;

        $providerId = self::firstNonEmpty([
            $user->id ?? null,
            $raw->id ?? null,
        ]);

        $name = trim(self::firstNonEmpty([
            $user->name ?? null,
            $user->nickname ?? null,
            isset($raw->first_name, $raw->last_name)
                ? trim($raw->first_name.' '.$raw->last_name)
                : null,
            $raw->displayName ?? null,
            $raw->name ?? null,
        ], ''));

        $avatar = self::firstNonEmpty([
            $user->avatar ?? null,
            $raw->photo_max ?? null,
            $raw->photo_200 ?? null,
            $raw->picture ?? null,
            isset($raw->image) && is_object($raw->image) ? ($raw->image->url ?? null) : null,
        ], '');

        return new self(
            strtolower($provider),
            $providerId !== '' ? $providerId : 'unknown',
            self::sanitizeName($name !== '' ? $name : 'Player'),
            self::sanitizeAvatar($avatar),
        );
    }

    /**
     * Display names are stored in the database and interpolated by legacy
     * JavaScript, so strip markup/control characters before persisting them.
     */
    public static function sanitizeName(string $name): string
    {
        $name = strip_tags($name);
        $name = preg_replace('/[\x00-\x1F\x7F]/u', ' ', $name) ?? '';
        $name = preg_replace('/\s+/u', ' ', $name) ?? '';
        $name = trim($name);

        if ($name === '') {
            return 'Player';
        }

        return function_exists('mb_substr') ? mb_substr($name, 0, 64) : substr($name, 0, 64);
    }

    /**
     * Only public HTTPS image URLs may be stored as avatars. An optional
     * `security.avatar_hosts` allowlist (comma-separated env value, `*.`
     * wildcards supported) can restrict hosts further.
     */
    public static function sanitizeAvatar(string $url): string
    {
        $url = trim($url);
        if ($url === '' || preg_match('/[\x00-\x20\x7F]/', $url)) {
            return '';
        }

        $parts = parse_url($url);
        if (!is_array($parts) || strtolower((string) ($parts['scheme'] ?? '')) !== 'https' ||
            empty($parts['host']) || isset($parts['user']) || isset($parts['pass'])) {
            return '';
        }

        $host = strtolower((string) $parts['host']);
        if (filter_var($host, FILTER_VALIDATE_IP) !== false ||
            preg_match('/(^|\.)(localhost|local|internal|test|invalid)$/', $host)) {
            return '';
        }

        $allowed = function_exists('config') ? (array) config('security.avatar_hosts', []) : [];
        if ($allowed !== []) {
            $matched = false;
            foreach ($allowed as $pattern) {
                $pattern = strtolower(trim((string) $pattern));
                if ($pattern === '') {
                    continue;
                }
                if (str_starts_with($pattern, '*.')) {
                    $suffix = substr($pattern, 2);
                    $matched = $host === $suffix || str_ends_with($host, '.'.$suffix);
                } else {
                    $matched = $host === $pattern;
                }
                if ($matched) {
                    break;
                }
            }
            if (!$matched) {
                return '';
            }
        }

        return $url;
    }

    /**
     * Provider-scoped value for the legacy `users.user_id` column.
     *
     * Provider ids are only unique inside their own provider. Namespacing them
     * stops a vkontakte id from resolving to a facebook/google account (and the
     * reverse), which would otherwise hand one player control of another.
     */
    public function identity(): string
    {
        return $this->provider.':'.$this->providerId;
    }

    /**
     * Legacy rows stored the bare provider id; keep accepting them for existing
     * accounts so upgrading does not duplicate or lock out players.
     *
     * @return string[]
     */
    public function lookupIds(): array
    {
        return array_values(array_unique([$this->identity(), $this->providerId]));
    }

    private static function firstNonEmpty(array $values, string $default = ''): string
    {
        foreach ($values as $value) {
            if ($value === null || $value === '') {
                continue;
            }
            if (is_scalar($value)) {
                return (string) $value;
            }
        }

        return $default;
    }
}

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Badge, Button, EmptyState, ErrorState, Input, Skeleton } from "@gp/ui";
import { ArrowRight, Heart, Star, Sparkles } from "lucide-react";
import type { AppDispatch, RootState } from "../../app/store.js";
import { favoriteToggled } from "../../app/store.js";
import { endpoints } from "../../api/client.js";
import {
  CATEGORIES,
  categorize,
  gameRoute,
  normalizeCode,
  playedGameCodes,
  type CatalogGame,
  type GameCategory,
} from "./game-catalog.js";

type Bet = Awaited<ReturnType<typeof endpoints.historyBets>>["items"][number];

/**
 * Entertainment discovery. Search, filters, favorites and "recently played"
 * are computed from the live catalog and the player's own bet history only.
 * Nothing here promises or predicts a win.
 */
export function DiscoverScreen({ favoritesOnly = false }: { favoritesOnly?: boolean }) {
  const navigate = useNavigate();
  const dispatch = useDispatch<AppDispatch>();
  const favorites = useSelector((s: RootState) => s.preferences.favorites);
  const [games, setGames] = useState<CatalogGame[] | null>(null);
  const [bets, setBets] = useState<Bet[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<GameCategory>("All");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let stop = false;
    setError(null);
    void Promise.allSettled([endpoints.games(), endpoints.historyBets({ limit: 100 })])
      .then(([catalog, history]) => {
        if (stop) return;
        if (catalog.status === "rejected" && history.status === "rejected") {
          setError("Game catalog and bet history are unavailable. Nothing has been substituted.");
          setGames([]);
          return;
        }
        setGames(catalog.status === "fulfilled" ? catalog.value.items : []);
        setBets(history.status === "fulfilled" ? history.value.items : []);
      });
    return () => {
      stop = true;
    };
  }, [reloadKey]);

  const enabled = useMemo(() => (games ?? []).filter((g) => g.enabled), [games]);
  const played = useMemo(() => playedGameCodes(bets), [bets]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return enabled.filter((game) => {
      if (favoritesOnly && !favorites.includes(game.code)) return false;
      if (category !== "All" && categorize(game.code) !== category) return false;
      if (!needle) return true;
      return `${game.code} ${game.name}`.toLowerCase().includes(needle);
    });
  }, [enabled, favorites, favoritesOnly, query, category]);

  const recentlyPlayed = useMemo(() => {
    const byCode = new Map(enabled.map((g) => [normalizeCode(g.code), g]));
    return played.map((code) => byCode.get(code)).filter((g): g is CatalogGame => Boolean(g)).slice(0, 6);
  }, [enabled, played]);

  const recommended = useMemo(
    () => enabled.filter((g) => !played.includes(normalizeCode(g.code))).slice(0, 3),
    [enabled, played],
  );

  if (error) return <ErrorState message={error} onRetry={() => setReloadKey((n) => n + 1)} />;
  if (!games) {
    return (
      <div className="grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-32" />)}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-3 sm:p-4">
      <div>
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--info)]">
          <Sparkles size={13} aria-hidden /> Intelligent discovery
        </p>
        <h1 className="mt-1 font-display text-[var(--text-xl)] font-extrabold text-[var(--text)]">
          {favoritesOnly ? "Your favorite games" : "Explore the games floor"}
        </h1>
        <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
          Search and filter the live catalog. Entertainment only — no expected winnings are claimed.
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="sm:max-w-sm sm:flex-1">
          <Input
            label="Search games"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name or code"
            aria-label="Search games"
          />
        </div>
        <div className="flex flex-wrap items-end gap-2" role="group" aria-label="Filter by category">
          {CATEGORIES.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={category === option}
              onClick={() => setCategory(option)}
              className={`min-h-11 rounded-full border px-3 text-[var(--text-xs)] font-bold transition-colors ${
                category === option
                  ? "border-[var(--primary)] bg-[color-mix(in_srgb,var(--primary)_16%,transparent)] text-[var(--primary)]"
                  : "border-[var(--hairline)] bg-[var(--glass)] text-[var(--text-muted)] hover:border-[var(--primary)]"
              }`}
            >
              {option}
            </button>
          ))}
        </div>
      </div>

      {!favoritesOnly ? (
        <>
          <Section eyebrow="Recently played" title="From your own bet history">
            {recentlyPlayed.length === 0 ? (
              <EmptyState icon="🕑" title="No recorded games yet" message="Play a game and it will appear here from your history." />
            ) : (
              <GameGrid games={recentlyPlayed} favorites={favorites} onToggle={(code) => dispatch(favoriteToggled(code))} onOpen={navigate} />
            )}
          </Section>

          <Section eyebrow="Recommendations" title="Enabled games you have not played">
            {recommended.length === 0 ? (
              <EmptyState icon="🎯" title="Nothing new to suggest" message="Every enabled game is already in your recorded history." />
            ) : (
              <GameGrid games={recommended} favorites={favorites} onToggle={(code) => dispatch(favoriteToggled(code))} onOpen={navigate} />
            )}
            <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">
              Derived only from your recorded activity. No outcome is predicted.
            </p>
          </Section>
        </>
      ) : null}

      <Section
        eyebrow={favoritesOnly ? "Saved by you" : "Featured"}
        title={favoritesOnly ? "Starred games" : "Available now"}
      >
        {!favoritesOnly ? (
          <p className="mb-2 text-[var(--text-xs)] text-[var(--text-muted)]">
            “Available now” means enabled in the live game catalog; no editorial or win claim is made.
          </p>
        ) : null}
        {visible.length === 0 ? (
          <EmptyState
            icon={favoritesOnly ? "⭐" : "🔍"}
            title={favoritesOnly ? "No favorites yet" : "No games match"}
            message={favoritesOnly ? "Star a game to keep it here." : "Try a different search term or category."}
            action={favoritesOnly ? <Button onClick={() => navigate("/discover")}>Browse games</Button> : undefined}
          />
        ) : (
          <GameGrid games={visible} favorites={favorites} onToggle={(code) => dispatch(favoriteToggled(code))} onOpen={navigate} />
        )}
      </Section>
    </div>
  );
}

function Section({ eyebrow, title, children }: { eyebrow: string; title: string; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-[var(--accent)]">{eyebrow}</p>
        <h2 className="font-display text-[var(--text-lg)] font-bold text-[var(--text)]">{title}</h2>
      </div>
      {children}
    </section>
  );
}

function GameGrid({
  games,
  favorites,
  onToggle,
  onOpen,
}: {
  games: CatalogGame[];
  favorites: string[];
  onToggle: (code: string) => void;
  onOpen: (route: string) => void;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {games.map((game) => {
        const route = gameRoute(game.code);
        const starred = favorites.includes(game.code);
        return (
          <div key={game.code} className="holo-panel flex min-h-16 items-center gap-2 rounded-xl border border-[var(--hairline)] p-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="truncate text-[var(--text-sm)] font-semibold text-[var(--text)]">{game.name}</p>
                <Badge tone="info">{categorize(game.code)}</Badge>
              </div>
              <p className="truncate text-[var(--text-xs)] text-[var(--text-muted)]">
                {route ? `Code: ${game.code}` : `Code: ${game.code} · not playable in this build`}
              </p>
            </div>
            <button
              type="button"
              aria-label={starred ? `Remove ${game.name} from favorites` : `Add ${game.name} to favorites`}
              aria-pressed={starred}
              onClick={() => onToggle(game.code)}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-[var(--hairline)] text-[var(--text-muted)] transition-colors hover:border-[var(--primary)]"
            >
              <Star size={18} fill={starred ? "var(--warning)" : "none"} color={starred ? "var(--warning)" : "currentColor"} />
            </button>
            <button
              type="button"
              disabled={!route}
              onClick={() => route && onOpen(route)}
              aria-label={route ? `Play ${game.name}` : `${game.name} has no screen in this build`}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-[var(--hairline)] text-[var(--primary)] transition-colors enabled:hover:border-[var(--primary)] disabled:opacity-40"
            >
              {route ? <ArrowRight size={18} /> : <Heart size={16} />}
            </button>
          </div>
        );
      })}
    </div>
  );
}

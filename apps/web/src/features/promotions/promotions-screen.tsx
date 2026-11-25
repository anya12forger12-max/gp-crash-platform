import { useEffect, useState } from "react";
import { Badge, EmptyState, ErrorState, Money, Skeleton } from "@gp/ui";
import { ShieldCheck, Ticket } from "lucide-react";
import { endpoints, type PromotionClaim, type PromotionItem } from "../../api/client.js";
import { HoloHeading, HoloPanel } from "../../components/holo-viz.js";

/**
 * Promotions catalogue from GET /v1/promotions plus the player's own claims.
 * Claims are read-only here: crediting is a server-side wallet action and must
 * not be triggered by a decorative button in an informational screen.
 */
export function PromotionsScreen() {
  const [items, setItems] = useState<PromotionItem[] | null>(null);
  const [claims, setClaims] = useState<PromotionClaim[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let stop = false;
    setLoading(true);
    setFailed([]);
    void Promise.allSettled([endpoints.promotions(), endpoints.promotionClaims()])
      .then(([catalog, mine]) => {
        if (stop) return;
        if (catalog.status === "rejected" && mine.status === "rejected") {
          setFailed(["catalog", "claims"]);
        } else {
          setFailed([
            catalog.status === "rejected" ? "catalog" : null,
            mine.status === "rejected" ? "claims" : null,
          ].filter((v): v is string => Boolean(v)));
        }
        setItems(catalog.status === "fulfilled" ? catalog.value.items : []);
        setClaims(mine.status === "fulfilled" ? mine.value.items : []);
        setLoading(false);
      });
    return () => {
      stop = true;
    };
  }, [reloadKey]);

  if (loading) return <div className="grid gap-3 p-3"><Skeleton className="h-32" /><Skeleton className="h-32" /></div>;
  if (failed.length === 2) {
    return <ErrorState message="Promotions data is unavailable. No offers have been invented." onRetry={() => setReloadKey((n) => n + 1)} />;
  }

  const claimedIds = new Set(claims.map((claim) => claim.promotionId));

  return (
    <div className="flex flex-col gap-4 p-3 sm:p-4">
      <div>
        <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--warning)]">
          <Ticket size={13} aria-hidden /> Offers · simulated environment
        </p>
        <h1 className="mt-1 font-display text-[var(--text-xl)] font-extrabold text-[var(--text)]">Promotions</h1>
        <p className="text-[var(--text-xs)] text-[var(--text-muted)]">
          These are the active offers the server returned. Bonus values are demo credits, not cash.
        </p>
      </div>

      {failed.length ? (
        <div role="status" className="glass rounded-xl px-3 py-2 text-[var(--text-xs)] text-[var(--text-muted)]">
          Could not load: {failed.join(" and ")}.{" "}
          <button type="button" onClick={() => setReloadKey((n) => n + 1)} className="font-bold text-[var(--primary)] underline">Retry</button>
        </div>
      ) : null}

      <HoloPanel accent="var(--accent-2)" scan>
        <HoloHeading eyebrow="Live catalogue" title="Currently available offers" />
        {items && items.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {items.map((promo) => {
              const claimed = claimedIds.has(promo.id) || promo.claimed === true;
              const remaining = Math.max(0, promo.maxClaims - promo.claimsCount);
              return (
                <li key={promo.id} className="rounded-xl border border-[var(--hairline)] bg-[var(--surface-2)]/60 p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[var(--text-sm)] font-bold text-[var(--text)]">{promo.title}</p>
                      <p className="mt-1 text-[var(--text-xs)] text-[var(--text-muted)]">{promo.description}</p>
                    </div>
                    <Badge tone={claimed ? "success" : remaining > 0 ? "info" : "warning"}>
                      {claimed ? "Already claimed" : remaining > 0 ? "Available" : "Fully claimed"}
                    </Badge>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[var(--text-xs)] text-[var(--text-muted)]">
                    <span>Bonus: <Money value={promo.bonusAmount} currency="demo credits" size="sm" sign="none" /></span>
                    <span>Wagering requirement: {promo.wageringRequirement}×</span>
                    <span>Claims left: {remaining}</span>
                    <span>Ends: {new Date(promo.expiresAt).toLocaleDateString()}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState icon="🎟️" title={failed.length ? "Catalogue unavailable" : "No active promotions"} message={failed.length ? "Nothing has been substituted for the failed request." : "Check back later — this list comes from the server."} />
        )}
      </HoloPanel>

      <p className="flex items-center gap-1.5 text-[var(--text-xs)] text-[var(--text-muted)]">
        <ShieldCheck size={13} aria-hidden /> Claims, eligibility and crediting are server-controlled. This screen is informational only.
      </p>
    </div>
  );
}

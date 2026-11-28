import { Link } from "react-router-dom";
import { useSelector } from "react-redux";
import { Card, SectionTitle, Badge } from "@gp/ui";
import { LifeBuoy, ShieldCheck, Wallet, CircleHelp, MessageCircle, FileText } from "lucide-react";
import type { RootState } from "../../app/store.js";

const FAQS = [
  {
    q: "How do I know a round is fair?",
    a: "Every round's outcome is committed to a seed hash before it starts. After the crash, the seed is revealed and you can verify the result yourself under Provably Fair.",
  },
  {
    q: "When will my deposit appear?",
    a: "Crypto deposits credit after the required network confirmations. Fiat deposits depend on your provider. You can follow any payment live on its status page.",
  },
  {
    q: "Why was my bet refused?",
    a: "Bets can be refused by responsible-gaming limits (deposit, loss, session) or insufficient balance. The exact reason is shown at the moment of refusal.",
  },
  {
    q: "How do withdrawals work?",
    a: "Withdrawals are reviewed by risk before release. You can track the status from your wallet at any time.",
  },
  {
    q: "I think I have a problem with gambling.",
    a: "You can set deposit, loss and session limits, take a cooling-off period, or self-exclude from Play Responsibly. Support can point you to independent help.",
  },
];

export function SupportScreen() {
  const signedIn = useSelector((s: RootState) => s.session.status === "authenticated");
  const cards = [
    { id: "fairness", to: "/fairness", icon: ShieldCheck, title: "Provably fair", body: "Verify any round outcome", tint: "var(--success)" },
    { id: "payments", to: "/wallet", icon: Wallet, title: "Wallet & payments", body: "Deposits, withdrawals, status", tint: "var(--warning)" },
    { id: "responsible", to: "/responsible-gaming", icon: LifeBuoy, title: "Play responsibly", body: "Limits, cooling off, exclusion", tint: "var(--accent)" },
  ];

  return (
    <div className="motion-enter flex flex-col gap-4 p-3 sm:p-4">
      <Card className="p-5" style={{ background: "var(--grad-hero)" }}>
        <Badge tone="info" className="mb-3">Help centre</Badge>
        <h1 className="font-display text-2xl font-extrabold">How can we help?</h1>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-[var(--text-muted)]">
          Answers to the questions players ask most. If you need a person, use the in-app support
          channel and include your account username.
        </p>
      </Card>

      <section className="grid gap-3 sm:grid-cols-3" aria-label="Help topics">
        {cards.map((c) => {
          const content = (
            <>
              <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-xl" style={{ color: c.tint, background: `color-mix(in srgb, ${c.tint} 16%, transparent)` }}>
                <c.icon size={19} />
              </span>
              <span className="min-w-0">
                <span className="block font-display text-sm font-bold">{c.title}</span>
                <span className="block text-xs text-[var(--text-muted)]">{c.body}</span>
              </span>
              {signedIn ? null : <span className="ml-auto text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">Sign in</span>}
            </>
          );
          const className = "glass flex min-h-[var(--tap-min)] items-center gap-3 rounded-[var(--radius-card)] p-4 transition-all hover:-translate-y-0.5 hover:border-[var(--primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]";
          return (
            <div key={c.id} id={c.id}>
              {signedIn ? (
                <Link to={c.to} className={className}>{content}</Link>
              ) : (
                <div className={`${className} cursor-default`}>{content}</div>
              )}
            </div>
          );
        })}
      </section>

      <section>
        <SectionTitle eyebrow="Common questions">Frequently asked</SectionTitle>
        <div className="flex flex-col gap-2">
          {FAQS.map((f) => (
            <details key={f.q} className="glass group rounded-[var(--radius-card)] p-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-display text-sm font-bold marker:hidden">
                <span className="flex items-center gap-2">
                  <CircleHelp size={16} className="text-[var(--accent)]" /> {f.q}
                </span>
                <span aria-hidden className="text-[var(--text-muted)] transition-transform group-open:rotate-45">+</span>
              </summary>
              <p className="mt-3 border-t border-[var(--hairline)] pt-3 text-sm leading-relaxed text-[var(--text-muted)]">{f.a}</p>
            </details>
          ))}
        </div>
      </section>

      <Card className="p-4">
        <SectionTitle eyebrow="Need a person?">Contact support</SectionTitle>
        <p className="flex items-center gap-2 text-sm text-[var(--text-muted)]">
          <MessageCircle size={16} className="text-[var(--info)]" />
          Reach the team through the in-app support channel and include your username and the round or payment ID.
        </p>
        <Link
          to="/legal/terms"
          className="support-legal-link mt-3 inline-flex items-center gap-2 text-xs font-bold text-[var(--primary)] hover:underline"
        >
          <FileText size={13} /> Read the terms of service
        </Link>
      </Card>
    </div>
  );
}

import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ChevronRight,
  CircleHelp,
  FileText,
  HeartPulse,
  Search,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { ART, PageFrame, PageIntro, SectionHeading, Surface } from "../../components/visual-system.js";

/**
 * Support information for the demo environment.
 *
 * The guidance here is static and clearly labelled. There is no ticket service
 * in this build, so this screen never invents tickets, replies, helpful counts
 * or a submission button that goes nowhere. Every link targets a real route.
 */
const FAQ = [
  {
    id: "fairness",
    question: "How do I know a round is fair?",
    answer:
      "Each round commits to a server seed hash before play and reveals the seed afterwards. Open Provably Fair to verify a round from the values the service returned.",
    to: "/fairness",
  },
  {
    id: "balance",
    question: "What are demo credits?",
    answer:
      "Balances and payouts shown in this build are simulated credits. They have no cash value. Payments pages display the real status returned by the payment service; no deposits or withdrawals are processed here.",
    to: "/wallet",
  },
  {
    id: "refusal",
    question: "Why was my bet refused?",
    answer:
      "Bets are refused by the server when a responsible-gaming limit would be exceeded or the balance is insufficient. The exact refusal reason appears on the game screen; it is never overridden by the client.",
    to: "/responsible-gaming",
  },
  {
    id: "limits",
    question: "How do I change my limits?",
    answer:
      "Open Play Responsibly to set or tighten deposit, loss and session limits, take a cooling-off period, or self-exclude. A self-exclusion refuses every bet immediately.",
    to: "/responsible-gaming",
  },
  {
    id: "payments",
    question: "Where can I see a payment status?",
    answer:
      "Payment records are read from the payment service and polled on their status page from the wallet. Only records returned by that service are shown; this demo cannot start a real payment.",
    to: "/wallet",
  },
  {
    id: "account",
    question: "Where do I manage my account?",
    answer:
      "Profile holds the account details the auth service returns. Settings controls local preferences such as theme and sound. Command center and Discover are read-only views over live endpoints.",
    to: "/profile",
  },
] as const;

const SHORTCUTS = [
  {
    to: "/fairness",
    icon: ShieldCheck,
    title: "Provably fair",
    body: "Inspect seeds and verify a round result.",
    tint: "var(--success)",
  },
  {
    to: "/wallet",
    icon: Wallet,
    title: "Wallet & payments",
    body: "Demo balance, transactions and payment status.",
    tint: "var(--gold)",
  },
  {
    to: "/responsible-gaming",
    icon: HeartPulse,
    title: "Play responsibly",
    body: "Limits, cooling off and self-exclusion.",
    tint: "var(--cyan)",
  },
] as const;

export function SupportScreen() {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return FAQ;
    return FAQ.filter((item) =>
      `${item.question} ${item.answer}`.toLowerCase().includes(q)
    );
  }, [query]);

  return (
    <PageFrame>
      <PageIntro
        eyebrow="Help · demo environment"
        title="Support"
        artwork={ART.casino}
        description="Find answers about fairness, demo credits, payments and account controls. All guidance here is informational; no request is sent."
        icon={<CircleHelp size={22} aria-hidden />}
      />

      <Surface className="p-4 sm:p-5">
        <label htmlFor="support-search" className="eyebrow mb-2 block">
          Search help
        </label>
        <div className="relative">
          <Search size={18} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            id="support-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search fairness, wallet, limits…"
            className="h-12 w-full rounded-[var(--radius-input)] border border-[var(--hairline)] bg-[var(--surface-2)] pl-10 pr-3 text-[var(--text-base)] text-[var(--text)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--cyan)]"
          />
        </div>
        <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]" role="status">
          {results.length === 0
            ? "No matching guidance. Try a different term."
            : `${results.length} ${results.length === 1 ? "answer" : "answers"} available`}
        </p>
      </Surface>

      <section aria-labelledby="support-shortcuts">
        <SectionHeading eyebrow="Start here" title="What do you need?" />
        <div id="support-shortcuts" className="grid gap-3 sm:grid-cols-3">
          {SHORTCUTS.map(({ to, icon: Icon, title, body, tint }) => (
            <Link
              key={to}
              to={to}
              className="surface-card hover-lift group flex min-h-[140px] flex-col gap-3 p-4"
            >
              <span
                aria-hidden
                className="grid h-11 w-11 place-items-center rounded-[var(--radius-input)]"
                style={{ color: tint, background: `color-mix(in srgb, ${tint} 12%, transparent)` }}
              >
                <Icon size={21} />
              </span>
              <span className="font-display text-[var(--text-base)] font-bold text-[var(--text)]">{title}</span>
              <span className="flex-1 text-[var(--text-sm)] text-[var(--text-muted)]">{body}</span>
              <span aria-hidden className="flex items-center gap-1 text-[var(--text-xs)] font-bold text-[var(--cyan)] transition-transform group-hover:translate-x-0.5">
                Open <ChevronRight size={13} />
              </span>
            </Link>
          ))}
        </div>
      </section>

      <section aria-labelledby="support-faq">
        <SectionHeading eyebrow="Answers" title="Frequently asked" />
        <div id="support-faq" className="flex flex-col gap-2">
          {results.map((item) => {
            const expanded = open === item.id;
            return (
              <Surface key={item.id} className="overflow-hidden">
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={`faq-${item.id}`}
                  onClick={() => setOpen(expanded ? null : item.id)}
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left"
                >
                  <span className="flex-1 font-display text-[var(--text-base)] font-semibold text-[var(--text)]">
                    {item.question}
                  </span>
                  <ChevronRight
                    size={18}
                    aria-hidden
                    className={`shrink-0 text-[var(--text-muted)] transition-transform ${expanded ? "rotate-90" : ""}`}
                  />
                </button>
                {expanded ? (
                  <div id={`faq-${item.id}`} className="border-t border-[var(--hairline)] px-4 py-3">
                    <p className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">{item.answer}</p>
                    <Link
                      to={item.to}
                      className="mt-3 inline-flex min-h-11 items-center gap-1 text-[var(--text-sm)] font-bold text-[var(--cyan)] hover:underline"
                    >
                      Go to {item.to === "/fairness" ? "Provably Fair" : item.to === "/wallet" ? "Wallet" : item.to === "/profile" ? "Profile" : "Play Responsibly"}
                      <ChevronRight size={14} aria-hidden />
                    </Link>
                  </div>
                ) : null}
              </Surface>
            );
          })}
        </div>
      </section>

      <Surface className="p-4 sm:p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="font-display text-[var(--text-base)] font-bold text-[var(--text)]">
              No ticket has been created
            </p>
            <p className="mt-1 max-w-2xl text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
              This demo has no support ticket service. Nothing you type here is stored or sent. For
              account, payment or fairness questions, use the real screens linked above; for terms
              and privacy, read the committed legal documents.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Link to="/legal/terms" className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-input)] border border-[var(--hairline)] px-3 text-[var(--text-sm)] font-semibold text-[var(--text)] transition-colors hover:border-[var(--cyan)]">
              <FileText size={15} aria-hidden /> Terms
            </Link>
            <Link to="/legal/privacy" className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-input)] border border-[var(--hairline)] px-3 text-[var(--text-sm)] font-semibold text-[var(--text)] transition-colors hover:border-[var(--cyan)]">
              <FileText size={15} aria-hidden /> Privacy
            </Link>
            <Link to="/legal/refunds" className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-input)] border border-[var(--hairline)] px-3 text-[var(--text-sm)] font-semibold text-[var(--text)] transition-colors hover:border-[var(--cyan)]">
              <FileText size={15} aria-hidden /> Refunds
            </Link>
          </div>
        </div>
      </Surface>
    </PageFrame>
  );
}

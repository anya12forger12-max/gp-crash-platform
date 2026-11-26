import { useState, type MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button, scrollToId, useActiveSection } from "@gp/ui";
import { Crown, Menu, X } from "lucide-react";

const LINKS = [
  { href: "#top", label: "Home" },
  { href: "#games", label: "Games" },
  { href: "#live", label: "Live Casino" },
  { href: "#promotions", label: "Promotions" },
  { href: "#vip", label: "VIP Club" },
] as const;

/**
 * CasinoNav — the premium Las Vegas lobby bar: casino wordmark, floor anchors,
 * sign-in / join CTAs and a hamburger drawer on small screens.
 */
export function CasinoNav() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const active = useActiveSection(LINKS.map(({ href }) => href.slice(1)));

  const goAuth = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  const goSection = (event: MouseEvent<HTMLAnchorElement>, href: string) => {
    event.preventDefault();
    setOpen(false);
    scrollToId(href.slice(1));
  };

  return (
    <header className="sticky top-0 z-40 border-b border-[color-mix(in_srgb,var(--casino-gold)_26%,transparent)] bg-[rgba(10,6,22,0.78)] backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-2 px-3">
        <a
          href="#top"
          onClick={(event) => goSection(event, "#top")}
          aria-current={active === "top" ? "location" : undefined}
          className="gp-pressable gp-focus-ring flex min-h-11 items-center gap-2"
        >
          <span
            aria-hidden
            className="casino-neon grid h-10 w-10 place-items-center rounded-xl text-xl"
            style={{ background: "linear-gradient(135deg, var(--casino-gold-bright), var(--casino-gold-deep))" }}
          >
            ✈️
          </span>
          <span className="text-[15px] font-black tracking-[0.22em] text-[var(--casino-ink)]">AVIATOR</span>
        </a>

        <nav className="hidden items-center gap-1 md:flex" aria-label="Casino floor">
          {LINKS.map(({ href, label }) => (
            <a
              key={href}
              href={href}
              onClick={(event) => goSection(event, href)}
              aria-current={active === href.slice(1) ? "location" : undefined}
              className={`gp-pressable gp-focus-ring min-h-11 flex items-center rounded-[var(--radius-input)] px-3 text-[var(--text-sm)] font-semibold hover:bg-white/5 ${
                active === href.slice(1)
                  ? "text-[var(--casino-gold-bright)]"
                  : "text-[var(--casino-ink-soft)] hover:text-[var(--casino-gold-bright)]"
              }`}
            >
              {label}
            </a>
          ))}
        </nav>

        <div className="flex flex-1 items-center justify-end gap-2">
          <Button variant="ghost" size="sm" className="hidden md:inline-flex" onClick={() => goAuth("/login")}>
            Sign In
          </Button>
          <Button
            size="sm"
            magnetic
            className="hidden md:inline-flex"
            onClick={() => goAuth("/register")}
            style={{ background: "linear-gradient(135deg, var(--casino-gold-bright) 0%, var(--casino-gold) 45%, var(--casino-gold-deep) 100%)", color: "var(--casino-velvet)" }}
          >
            <Crown size={14} /> Join Now
          </Button>
          <button
            type="button"
            className="gp-pressable gp-focus-ring flex h-11 w-11 items-center justify-center rounded-[var(--radius-input)] text-[var(--casino-ink)] md:hidden"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </div>

      {open ? (
        <div className="gp-enter border-t border-[color-mix(in_srgb,var(--casino-gold)_26%,transparent)] bg-[rgba(10,6,22,0.96)] px-3 pb-4 pt-2 md:hidden">
          <nav className="flex flex-col gap-1" aria-label="Casino floor mobile">
            {LINKS.map(({ href, label }) => (
              <a
                key={href}
                href={href}
                onClick={(event) => goSection(event, href)}
                aria-current={active === href.slice(1) ? "location" : undefined}
                className="gp-pressable gp-focus-ring min-h-12 flex items-center rounded-[var(--radius-input)] px-3 text-[var(--text-base)] font-semibold text-[var(--casino-ink)] hover:bg-white/5"
              >
                {label}
              </a>
            ))}
          </nav>
          <div className="mt-3 flex flex-col gap-2">
            <Button variant="ghost" className="h-12" onClick={() => goAuth("/login")}>
              Sign In
            </Button>
            <Button
              magnetic
              className="h-12"
              onClick={() => goAuth("/register")}
              style={{ background: "linear-gradient(135deg, var(--casino-gold-bright) 0%, var(--casino-gold) 45%, var(--casino-gold-deep) 100%)", color: "var(--casino-velvet)" }}
            >
              <Crown size={16} /> Join Now
            </Button>
          </div>
        </div>
      ) : null}
    </header>
  );
}

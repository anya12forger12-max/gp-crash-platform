import { useEffect, useState } from "react";

/** In-page navigation that honours the OS reduced-motion preference. */
export function scrollToId(id: string): void {
  if (typeof document === "undefined") return;
  const target = document.getElementById(id);
  if (!target) return;
  const reduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
}

/**
 * Tracks which page section is currently under the sticky header. One observer
 * serves every link; older WebViews fall back to a passive scroll listener.
 */
export function useActiveSection(ids: readonly string[]): string | null {
  const [active, setActive] = useState<string | null>(ids[0] ?? null);
  const key = ids.join("|");

  useEffect(() => {
    if (typeof document === "undefined" || ids.length === 0) return;
    const elements = ids
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => el !== null);
    if (elements.length === 0) return;

    const update = () => {
      const threshold = 120;
      const current = elements.filter((el) => el.getBoundingClientRect().top <= threshold).pop();
      setActive(current?.id ?? elements[0]?.id ?? null);
    };

    if (typeof IntersectionObserver !== "function") {
      update();
      window.addEventListener("scroll", update, { passive: true });
      return () => window.removeEventListener("scroll", update);
    }

    const observer = new IntersectionObserver(
      () => update(),
      { rootMargin: "-120px 0px -60% 0px", threshold: [0, 1] },
    );
    elements.forEach((el) => observer.observe(el));
    update();
    return () => observer.disconnect();
    // `key` is the stable identity of the id list; `ids` is usually a module constant.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return active;
}

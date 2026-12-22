import { useEffect, useState } from "react";
import { useMotionValue, type MotionValue } from "framer-motion";

/** True document scroll progress (0–1), used by the landing page progress rail. */
export function useScrollProgress(): MotionValue<number> {
  const progress = useMotionValue(0);
  useEffect(() => {
    const update = () => {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      progress.set(max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0);
    };
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update, { passive: true });
    update();
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [progress]);
  return progress;
}

/** Active section for sticky navigation; no scroll listener or re-render per pixel. */
export function useActiveSection(ids: readonly string[]): string {
  const key = ids.join(",");
  const [active, setActive] = useState(ids[0] ?? "");
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(entry.target.id);
        }
      },
      { rootMargin: "-35% 0px -55% 0px", threshold: 0 },
    );
    for (const id of key.split(",").filter(Boolean)) {
      const element = document.getElementById(id);
      if (element) observer.observe(element);
    }
    return () => observer.disconnect();
  }, [key]);
  return active;
}

/** Back-to-top visibility driven by real scroll position, never a timer. */
export function useScrolledPast(threshold = 400): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    const update = () => setPast(window.scrollY > threshold);
    window.addEventListener("scroll", update, { passive: true });
    update();
    return () => window.removeEventListener("scroll", update);
  }, [threshold]);
  return past;
}

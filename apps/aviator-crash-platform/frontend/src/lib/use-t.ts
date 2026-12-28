import { useCallback } from "react";
import { useGameStore } from "./store";
import { translate, type MessageKey, intlLocale } from "./i18n";

/**
 * Translation hook: re-renders when the language changes and returns a
 * `t(key, vars)` function plus the active Intl locale.
 */
export function useT(): {
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
  locale: string;
} {
  const language = useGameStore((s) => s.language);
  const t = useCallback(
    (key: MessageKey, vars?: Record<string, string | number>) => translate(language, key, vars),
    [language],
  );
  return { t, locale: intlLocale(language) };
}

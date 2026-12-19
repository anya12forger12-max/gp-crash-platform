import { en } from "./locales/en";
import { hi } from "./locales/hi";
import { te } from "./locales/te";

export type LocaleCode = "en" | "hi" | "te";
export type LocaleStrings = typeof en;

const locales: Record<LocaleCode, LocaleStrings> = { en, hi, te };

let current: LocaleCode = (localStorage.getItem("gp.locale") as LocaleCode) || "en";

export function setLocale(code: LocaleCode): void {
  current = code;
  try { localStorage.setItem("gp.locale", code); } catch { /* ignore */ }
}

export function getLocale(): LocaleCode { return current; }

export function t(key: string): string {
  const parts = key.split(".");
  let obj: any = locales[current];
  for (const p of parts) {
    if (obj && typeof obj === "object" && p in obj) obj = obj[p];
    else { obj = undefined; break; }
  }
  if (typeof obj === "string") return obj;
  // fallback to English
  let fallback: any = locales.en;
  for (const p of parts) {
    if (fallback && typeof fallback === "object" && p in fallback) fallback = fallback[p];
    else { fallback = undefined; break; }
  }
  return typeof fallback === "string" ? fallback : key;
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(current === "hi" ? "hi-IN" : current === "te" ? "te-IN" : "en-IN", options).format(value);
}

/**
 * Play-money amounts are credits, not a fiat currency: formatting them with
 * `style: "currency"` and INR put a rupee sign on a simulated balance.
 */
export function formatCurrency(value: number): string {
  return `${formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} credits`;
}

export function formatDate(value: Date | string): string {
  const d = typeof value === "string" ? new Date(value) : value;
  return new Intl.DateTimeFormat(current === "hi" ? "hi-IN" : current === "te" ? "te-IN" : "en-IN").format(d);
}

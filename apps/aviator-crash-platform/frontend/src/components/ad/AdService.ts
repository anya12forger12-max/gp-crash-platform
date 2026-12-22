import { Capacitor } from "@capacitor/core";
import {
  AdMob,
  BannerAdPosition,
  BannerAdSize,
  type AdOptions,
  type BannerAdOptions,
} from "@capacitor-community/admob";

/* ========================================================================
   AdMob integration (banner + interstitial).

   Native only: every call is a no-op in the browser, so the web build never
   depends on the plugin being present. Ads are additionally gated on the
   VITE_ADMOB_* configuration and on the user's consent choice.
   ======================================================================== */

export type AdConsentState = "granted" | "denied" | "unknown";

export interface AdConfig {
  bannerId: string;
  interstitialId: string;
  enabled: boolean;
  consentRequired: boolean;
  testMode: boolean;
}

const INTERSTITIAL_COOLDOWN_MS = 5 * 60_000;
const LAST_INTERSTITIAL_KEY = "ad_last_interstitial";

export class AdService {
  private readonly consentKey = "ad_consent";
  private consent: AdConsentState = "unknown";
  private readonly bannerId: string;
  private readonly interstitialId: string;
  private initialized = false;
  private bannerLoaded = false;
  private interstitialLoaded = false;

  constructor() {
    const stored = localStorage.getItem(this.consentKey);
    if (stored === "granted") this.consent = "granted";
    else if (stored === "denied") this.consent = "denied";

    this.bannerId = import.meta.env.VITE_ADMOB_BANNER_ID || "ca-app-pub-3940256099942544/6300978111";
    this.interstitialId =
      import.meta.env.VITE_ADMOB_INTERSTITIAL_ID || "ca-app-pub-3940256099942544/1033025015";
  }

  get testMode(): boolean {
    return import.meta.env.VITE_ADMOB_ENABLED !== "1";
  }

  hasConsent(): boolean {
    return this.consent === "granted";
  }

  getConsentState(): AdConsentState {
    return this.consent;
  }

  giveConsent(): void {
    this.consent = "granted";
    localStorage.setItem(this.consentKey, "granted");
  }

  withdrawConsent(): void {
    this.consent = "denied";
    localStorage.setItem(this.consentKey, "denied");
  }

  config(): AdConfig {
    return {
      bannerId: this.bannerId,
      interstitialId: this.interstitialId,
      enabled: import.meta.env.VITE_ADMOB_ENABLED === "1",
      consentRequired: import.meta.env.VITE_ADMOB_CONSENT_REQUIRED !== "0",
      testMode: this.testMode,
    };
  }

  canLoadAds(): boolean {
    if (!Capacitor.isNativePlatform()) return false;
    const cfg = this.config();
    // Test ads may run without consent; real ads never do.
    return cfg.enabled && (this.consent === "granted" || cfg.testMode);
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await AdMob.initialize({ initializeForTesting: this.testMode });
    this.initialized = true;
  }

  async loadBanner(): Promise<boolean> {
    if (!this.canLoadAds()) return false;
    try {
      await this.ensureInitialized();
      const options: BannerAdOptions = {
        adId: this.bannerId,
        adSize: BannerAdSize.ADAPTIVE_BANNER,
        position: BannerAdPosition.BOTTOM_CENTER,
        isTesting: this.testMode,
      };
      await AdMob.showBanner(options);
      this.bannerLoaded = true;
      return true;
    } catch (error) {
      console.error("Banner ad failed:", error);
      this.bannerLoaded = false;
      return false;
    }
  }

  async hideBanner(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try {
      await AdMob.hideBanner();
    } catch {
      /* nothing to hide */
    }
    this.bannerLoaded = false;
  }

  isBannerLoaded(): boolean {
    return this.bannerLoaded;
  }

  private interstitialOnCooldown(): boolean {
    const last = Number(localStorage.getItem(LAST_INTERSTITIAL_KEY) ?? 0);
    return Number.isFinite(last) && Date.now() - last < INTERSTITIAL_COOLDOWN_MS;
  }

  async loadInterstitial(): Promise<boolean> {
    if (!this.canLoadAds() || this.interstitialOnCooldown()) return false;
    try {
      await this.ensureInitialized();
      const options: AdOptions = { adId: this.interstitialId, isTesting: this.testMode };
      await AdMob.prepareInterstitial(options);
      this.interstitialLoaded = true;
      return true;
    } catch (error) {
      console.error("Interstitial ad failed:", error);
      this.interstitialLoaded = false;
      return false;
    }
  }

  async showInterstitial(): Promise<boolean> {
    if (!this.interstitialLoaded || this.interstitialOnCooldown()) return false;
    try {
      await AdMob.showInterstitial();
      localStorage.setItem(LAST_INTERSTITIAL_KEY, String(Date.now()));
      this.interstitialLoaded = false;
      return true;
    } catch (error) {
      console.error("Failed to show interstitial:", error);
      return false;
    }
  }

  isInterstitialLoaded(): boolean {
    return this.interstitialLoaded;
  }
}

/** Shared instance so consent/banner state is consistent across components. */
export const adService = new AdService();

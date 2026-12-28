import { useCallback, useEffect, useState } from "react";
import { adService } from "./AdService";

/**
 * BannerAd - adaptive banner at the bottom of the screen.
 *
 * The banner itself is a native overlay rendered by the AdMob plugin, so this
 * component renders nothing in the DOM; it only drives load/hide. Ads stay
 * hidden when disabled, unconsented or unsupported (Capacitor web).
 */
export function BannerAd(): null {
  useEffect(() => {
    let cancelled = false;
    adService
      .loadBanner()
      .then(() => undefined)
      .catch(() => undefined);
    return () => {
      cancelled = true;
      void cancelled;
      void adService.hideBanner();
    };
  }, []);
  return null;
}

/** Hook for screens that want explicit control over the banner. */
export function useBannerAd() {
  const [isLoaded, setIsLoaded] = useState(adService.isBannerLoaded());

  const loadAd = useCallback(async () => {
    setIsLoaded(await adService.loadBanner());
  }, []);

  const hideAd = useCallback(async () => {
    await adService.hideBanner();
    setIsLoaded(false);
  }, []);

  return { isLoaded, loadAd, hideAd };
}

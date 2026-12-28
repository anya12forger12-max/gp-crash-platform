import { useCallback, useEffect, useState } from "react";
import { adService } from "./AdService";

/**
 * InterstitialAd - fullscreen ad at natural breaks.
 *
 * Policy rules kept from the original design: never during a round, at most
 * once every 5 minutes, and only with consent (or in test mode). The ad is
 * rendered natively, so the component returns nothing.
 */
export function InterstitialAd(): null {
  useEffect(() => {
    void adService.loadInterstitial();
  }, []);
  return null;
}

/** Hook for components that decide when an interstitial may be shown. */
export function useInterstitialAd() {
  const [isLoaded, setIsLoaded] = useState(adService.isInterstitialLoaded());
  const [lastShowTime, setLastShowTime] = useState(0);

  const loadAd = useCallback(async () => {
    setIsLoaded(await adService.loadInterstitial());
  }, []);

  const showAd = useCallback(async () => {
    const shown = await adService.showInterstitial();
    if (shown) {
      setLastShowTime(Date.now());
      setIsLoaded(false);
    }
    return shown;
  }, []);

  const resetFrequencyCap = useCallback(() => {
    localStorage.removeItem("ad_last_interstitial");
  }, []);

  return { isLoaded, loadAd, showAd, resetFrequencyCap, lastShowTime };
}

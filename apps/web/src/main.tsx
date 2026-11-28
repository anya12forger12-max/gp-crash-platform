import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AppProviders } from "./app/providers.js";
import { AppRouter } from "./app/router.js";
import { CustomCursor } from "@gp/ui";
import { bindApi } from "./api/client.js";
import { bootstrapApiBase, loadApiBase } from "./api/config.js";
import { initReferralCapture } from "./features/referral/referral-capture.js";
import { notifyOtaReady, otaEventReporter, startOtaResumeCheck } from "./native/ota.js";
import { store } from "./app/store.js";
// tokens first so component styles can reference the custom properties
import "@gp/ui/tokens.css";
import "./styles.css";

const el = document.getElementById("root");
if (!el) throw new Error("#root missing from index.html");

// The ambient layer is added once at boot so every screen gets neon depth.
function AmbientLayer() {
  return (
    <>
      <div className="cp-ambient-layer">
        <div className="cp-grid" aria-hidden="true" />
        <div className="cp-scanlines" aria-hidden="true" />
        <div className="cp-noise" aria-hidden="true" />
        <div className="cp-streak" style={{ top: -20, left: 0, width: '45%', height: '30vh', backgroundSize: '45vw 1px', animation: 'cp-streak-scroll 32s linear infinite' }} aria-hidden="true" />
        <div className="cp-streak" style={{ top: 40, right: 0, width: '45%', height: '28vh', animation: 'cp-streak-scroll 38s linear infinite 2s' }} aria-hidden="true" />
        <div className="cp-orb cp-orb-1" aria-hidden="true" />
        <div className="cp-orb cp-orb-2" aria-hidden="true" />
        <div className="cp-orb cp-orb-3" aria-hidden="true" />
      </div>
    </>
  );
}

void (async () => {
  // A gateway URL saved in Settings must be applied before the first request
  // or socket connection, otherwise the build-time default wins for that boot.
  await loadApiBase();
  // Refresh the ephemeral tunnel origin from its permanent public pointer.
  // A value saved in Settings is an explicit override and is not touched.
  await bootstrapApiBase();

  // let the api client read tokens from the store without a circular import
  bindApi(store);

  // capture a referral code from app://r/<code> or ?ref=<code> as early as
  // possible, so registration can pick it up (APK prompt Phase 7/9)
  void initReferralCapture();

  createRoot(el).render(
    <StrictMode>
      <AmbientLayer />
      <CustomCursor />
      <AppProviders>
        <AppRouter />
      </AppProviders>
    </StrictMode>,
  );

  // OTA health latch: Capgo rolls back a bundle that does not call
  // notifyAppReady() within 10s. Tell it only after the SPA has had a frame to
  // boot, and re-check for updates whenever the APK resumes.
  requestAnimationFrame(() => void notifyOtaReady());
  startOtaResumeCheck(otaEventReporter((action) => store.dispatch(action as never)));
})();

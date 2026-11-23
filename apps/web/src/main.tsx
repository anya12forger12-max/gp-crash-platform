import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AppProviders } from "./app/providers.js";
import { AppRouter } from "./app/router.js";
import { bindApi } from "./api/client.js";
import { loadApiBase } from "./api/config.js";
import { initReferralCapture } from "./features/referral/referral-capture.js";
import { store } from "./app/store.js";
// tokens first so component styles can reference the custom properties
import "@gp/ui/tokens.css";
import "./styles.css";

const el = document.getElementById("root");
if (!el) throw new Error("#root missing from index.html");

void (async () => {
  // A gateway URL saved in Settings must be applied before the first request
  // or socket connection, otherwise the build-time default wins for that boot.
  await loadApiBase();

  // let the api client read tokens from the store without a circular import
  bindApi(store);

  // capture a referral code from app://r/<code> or ?ref=<code> as early as
  // possible, so registration can pick it up (APK prompt Phase 7/9)
  void initReferralCapture();

  createRoot(el).render(
    <StrictMode>
      <AppProviders>
        <AppRouter />
      </AppProviders>
    </StrictMode>,
  );
})();

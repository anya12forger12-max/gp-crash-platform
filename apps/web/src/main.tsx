import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AppProviders } from "./app/providers.js";
import { AppRouter } from "./app/router.js";
import { ErrorBoundary } from "./components/error-boundary.js";
import { bindApi } from "./api/client.js";
import { bootstrapApiBase, loadApiBase } from "./api/config.js";
import { initReferralCapture } from "./features/referral/referral-capture.js";
import { store, hydrateClientState } from "./app/store.js";
// tokens first so component styles can reference the custom properties
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/space-grotesk/wght.css";
import "@gp/ui/tokens.css";
import "@gp/ui/motion.css";
import "./styles.css";
import "@gp/ui/brand.css";

// let the api client read tokens from the store without a circular import
bindApi(store);

// capture a referral code from app://r/<code> or ?ref=<code> as early as
// possible, so registration can pick it up (APK prompt Phase 7/9)
void initReferralCapture();

// Restore player-owned preferences and notifications received by this client.
// Only local choices are rehydrated; balances and session state always come
// from the server.
void hydrateClientState();

const el = document.getElementById("root");
if (!el) throw new Error("#root missing from index.html");

void (async () => {
  // The gateway origin must be final before the first request or socket
  // connection: an APK applies its saved override, then refreshes the
  // published tunnel pointer (a no-op for the same-origin web build).
  await loadApiBase();
  await bootstrapApiBase();

  createRoot(el).render(
    <StrictMode>
      <ErrorBoundary>
        <AppProviders>
          <AppRouter />
        </AppProviders>
      </ErrorBoundary>
    </StrictMode>,
  );
})();

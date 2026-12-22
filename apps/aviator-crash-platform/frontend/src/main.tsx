import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";
// Register the service worker (if supported) to enable PWA features
// like offline caching and the "Add to Home Screen" prompt on Android.
if ("serviceWorker" in navigator) {
  // We register the SW with a scope limited to the origin so it only
  // controls navigation under this app's domain.
  navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then((reg) => {
      console.info("Service worker registered:", reg.scope);
    })
    .catch((err) => {
      console.warn("Service worker registration failed:", err);
    });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

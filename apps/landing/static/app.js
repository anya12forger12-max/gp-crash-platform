/*
 * Landing page behaviour.
 *
 * Two jobs:
 *  1. Show the real release metadata (fetched from /api/release.json, which is
 *     computed from the APK on disk) so the integrity block can never drift.
 *  2. Referral bridge (APK prompt Phase 9): a visitor arriving with ?ref=CODE has
 *     the code copied to the clipboard, persisted locally, and offered an
 *     "Open app" deep link (app://r/CODE) that hands the code to the installed
 *     app on first launch.
 */
(function () {
  "use strict";

  var APP_SCHEME = "app://r/";
  var CODE_RE = /^[A-Z0-9_-]{4,24}$/;

  function normaliseRef(raw) {
    if (!raw) return null;
    var code = String(raw).trim().toUpperCase().slice(0, 24);
    return CODE_RE.test(code) ? code : null;
  }

  function readCookie(name) {
    var match = document.cookie.match(new RegExp("(?:^|; )" + name.replace(/([.$?*|{}()[\]\\/+^])/g, "\\$1") + "=([^;]*)"));
    return match ? decodeURIComponent(match[1]) : null;
  }

  function store(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* private mode */ }
  }

  function copy(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    // fallback for non-secure contexts, where the async clipboard API is absent
    return new Promise(function (resolve) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (e) { /* ignore */ }
      document.body.removeChild(ta);
      resolve();
    });
  }

  function flash(button, label) {
    if (!button) return;
    var original = button.textContent;
    button.textContent = label;
    setTimeout(function () { button.textContent = original; }, 1500);
  }

  /* ---------- release metadata ---------- */

  function loadRelease() {
    fetch("/api/release.json", { headers: { accept: "application/json" } })
      .then(function (res) { return res.ok ? res.json() : Promise.reject(new Error(String(res.status))); })
      .then(function (rel) {
        var set = function (id, value) { var el = document.getElementById(id); if (el && value) el.textContent = value; };
        set("rel-version", rel.version_name + " (build " + rel.version_code + ")");
        set("rel-size", rel.size_human + " · " + rel.size_bytes.toLocaleString() + " bytes");
        set("rel-sha", rel.sha256);
        if (rel.min_sdk) {
          // 26 = Android 8.0; anything higher is a stricter floor
          var names = { 24: "Android 7.0+", 26: "Android 8.0+", 28: "Android 9+", 29: "Android 10+", 31: "Android 12+" };
          set("rel-sdk", names[rel.min_sdk] || "API " + rel.min_sdk + "+");
        }
        var cta = document.getElementById("cta-size");
        if (cta) cta.textContent = rel.size_human + " · Android " + (rel.min_sdk ? "API " + rel.min_sdk + "+" : "8.0+");
      })
      .catch(function () {
        // no build yet: keep the page honest rather than inventing values
        var sha = document.getElementById("rel-sha");
        if (sha) sha.textContent = "no build available yet";
        var dl = document.getElementById("download");
        if (dl) dl.setAttribute("aria-disabled", "true");
        var cta = document.getElementById("cta-size");
        if (cta) cta.textContent = "no build available yet";
      });
  }

  /* ---------- referral bridge ---------- */

  function setupReferral() {
    var params = new URLSearchParams(window.location.search);
    var code = normaliseRef(params.get("ref")) || normaliseRef(readCookie("gp_ref"));
    if (!code) return;

    store("gp.ref", code);

    // The cookie is set server-side so a reload without ?ref= still knows the code.
    if (params.get("ref")) {
      document.cookie = "gp_ref=" + encodeURIComponent(code) + ";path=/;max-age=7776000;samesite=Lax";
    }

    var banner = document.getElementById("ref-banner");
    var label = document.getElementById("ref-code");
    if (label) label.textContent = code;

    var copyBtn = document.getElementById("copy-ref");
    if (copyBtn) {
      copyBtn.addEventListener("click", function () {
        copy(code).then(function () { flash(copyBtn, "copied ✓"); });
      });
    }

    // Best-effort: many browsers block clipboard writes outside a user gesture,
    // so the deep link below is the reliable path and the clipboard is a bonus.
    copy(code).catch(function () { /* ignore */ });

    // Once installed, this hands the code straight to the app.
    var open = document.getElementById("open-app");
    if (open) {
      open.href = APP_SCHEME + encodeURIComponent(code);
      open.hidden = false;
    }
  }

  /* ---------- theme ---------- */

  function setupTheme() {
    var button = document.getElementById("theme-toggle");
    if (!button) return;
    var current = document.documentElement.dataset.theme || "dark";
    button.textContent = current === "dark" ? "☀️" : "🌙";
    button.addEventListener("click", function () {
      var next = current === "dark" ? "light" : "dark";
      current = next;
      document.documentElement.dataset.theme = next;
      store("gp.theme", next);
      button.textContent = next === "dark" ? "☀️" : "🌙";
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", next === "light" ? "#F5F7FB" : "#07090D");
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    loadRelease();
    setupReferral();
    setupTheme();

    var copySha = document.getElementById("copy-sha");
    if (copySha) {
      copySha.addEventListener("click", function () {
        var sha = document.getElementById("rel-sha");
        if (sha) copy(sha.textContent.trim()).then(function () { flash(copySha, "copied ✓"); });
      });
    }
  });
})();

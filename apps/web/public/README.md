# City of Lights — static demo

A backend-free, browser-only build of the **City of Lights** frontend, hosted on GitHub Pages at a stable HTTPS address. It shares the landing, legal, and simulated-auth surfaces of the main app, but makes **no gateway, account, wallet, or payment requests**.

> **Simulated play only.** No real money, deposits, withdrawals, or bets are processed anywhere in this build. It is a front-end demonstration, not a production deployment.

## Live demo

**<https://anya12forger12-max.github.io/gp-city-of-lights-demo/>**

## What this repository contains

This is a **publishing target, not the project source**. It holds only the generated static assets needed to serve the demo:

| Path | Purpose |
| --- | --- |
| `index.html`, `static-demo.html` | Identical demo entry points |
| `assets/` | Hashed JavaScript and CSS build output |
| `manifest.json` | Web app metadata |
| `favicon.svg`, `icon.svg`, `icon-192.png`, `icon-512.png` | Browser and home-screen icons |

The application source, build tooling, and tests live in a private repository. Only built assets are mirrored here.

## Design notes

- **No backend dependency:** the demo runs entirely from these static files, so it does not rely on the rotating tunnel used by the live-backend build.
- **Stable URL:** GitHub Pages provides a durable HTTPS link that does not change when free tunnels rotate.
- **No credentials required:** there is nothing to configure — opening the URL is enough.

## Publishing and verification

From the private source tree:

```bash
pnpm static-demo:publish   # build, mirror assets here, enable GitHub Pages
pnpm static-demo:qa        # browser checks against the published URL
```

The last recorded QA run passed **15/15 browser checks**. The publish step force-pushes generated assets to `main`, so any manual edits to this repository are replaced on the next publish.

## Responsible use

This demo is for interface evaluation only. Do not attach it to a live backend, payment processor, or real-money service. Any future deployment with real accounts or funds requires separate licensing, security review, and regulatory compliance outside this repository.

## License

No `LICENSE` file is present here because this repository contains build output only. Licensing for the application source is documented in the private source repository.

## Quick start — 1 or 2 commands

No install is needed — this repository contains published build assets only. Open the demo at
<https://anya12forger12-max.github.io/gp-city-of-lights-demo/>.

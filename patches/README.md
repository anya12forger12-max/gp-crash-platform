# pnpm patches

`@capacitor__cli@6.2.3.patch` keeps the Capacitor 6 CLI compatible with the
patched `tar` 7 override in `package.json`. Capacitor's compiled `template.js`
uses `tar_1.default.extract`, but `tar` 7 sets `__esModule` without a `default`
export, so `cap sync android` fails with a `Cannot read properties of undefined
(reading 'extract')` error. The patch calls the module's named `extract`
export instead. It affects build tooling only; no runtime dependency is
downgraded.

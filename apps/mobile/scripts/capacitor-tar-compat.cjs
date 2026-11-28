/**
 * Compatibility shim for Capacitor CLI 6.2.3 with the lockfile's tar override.
 *
 * `pnpm-lock.yaml` pins tar >=7.5.0 (a security fix), but @capacitor/cli 6.2.3
 * was compiled against tar 6 and calls `tar.default.extract(...)`. tar 7 exposes
 * only named exports, so a clean `cap add android` dies with
 * "Cannot read properties of undefined (reading 'extract')".
 *
 * Restore the default export before the CLI loads. This only affects the
 * process running `cap add android`; it does not change application code or
 * weaken the tar override.
 */
const tar = require("tar");

if (!tar.default) tar.default = tar;

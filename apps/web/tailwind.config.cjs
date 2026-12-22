const preset = require("@gp/ui/tailwind-preset");

/** @type {import('tailwindcss').Config} */
module.exports = {
  presets: [preset],
  content: [
    "./index.html",
    "./src/**/*.{ts,tsx}",
    // the shared component package lives outside this app, so it must be scanned
    // explicitly or every class it uses is purged from the bundle
    "../../packages/ui/src/**/*.{ts,tsx}",
  ],
};

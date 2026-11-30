import { chromium } from "@playwright/test";

const URL = "https://anya12forger12-max.github.io/gp-city-of-lights-demo/";
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
const external = [];
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (!r.url().startsWith("https://anya12forger12-max.github.io/") && !r.url().startsWith("data:")) {
    external.push(r.url());
  }
});

const results = [];
const check = (name, ok) => results.push([name, Boolean(ok)]);

await page.goto(URL, { waitUntil: "networkidle", timeout: 60000 });
const body = await page.locator("body").innerText();
check("hero headline", body.includes("WELCOME TO THE CITY OF LIGHTS"));
check("hero subtitle", body.includes("Experience the thrill. Enter the extraordinary."));
check("hero CTAs", /EXPLORE GAMES/i.test(body) && /JOIN THE CLUB/i.test(body));
for (const label of ["Home", "Games", "Live Casino", "Promotions", "VIP Club"]) {
  check(`nav ${label}`, await page.getByRole("link", { name: label, exact: true }).count() > 0);
}
check("auth entry points", await page.getByRole("button", { name: "Sign In" }).count() > 0 && await page.getByRole("button", { name: "Join Now" }).count() > 0);

await page.getByRole("button", { name: /explore games/i }).click();
await page.waitForTimeout(800);
check("six demo cards", await page.getByRole("button", { name: "Play Demo" }).count() >= 6);
const gamesText = await page.locator("body").innerText();
check("slot game name", gamesText.includes("Slot Machines"));
check("welcome promotion", gamesText.includes("Welcome Bonus"));
check("events promotion", gamesText.includes("Special Events"));
await page.getByRole("button", { name: "Play Demo" }).first().click();
check("simulated toast", /simulated credits only/i.test(await page.locator("body").innerText()));

await page.getByRole("button", { name: "Sign In" }).click();
await page.waitForTimeout(500);
check("login route", page.url().includes("#/login"));
await page.getByLabel("Email, phone or username").fill("demo@example.com");
await page.getByLabel("Password").fill("anything");
await page.getByRole("button", { name: "Sign in", exact: true }).click();
check("simulated sign-in", /Demo only/i.test(await page.locator("body").innerText()));
check("no backend requests", external.length === 0);
check("no console errors", errors.length === 0);

for (const [name, ok] of results) console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
console.log(`${results.filter(([, ok]) => ok).length}/${results.length} checks passed`);
if (external.length) console.log("external requests:", external.slice(0, 5));
if (errors.length) console.log("console errors:", errors.slice(0, 5));
await browser.close();
process.exit(results.every(([, ok]) => ok) ? 0 : 1);

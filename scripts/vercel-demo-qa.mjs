import { chromium } from "@playwright/test";

const URL = "https://gaming-platform-git-feat-aviator-protocol-adapter-anya-de1d.vercel.app/";
const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
const requests = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => requests.push(r.url()));

const results = [];
const check = (name, ok) => results.push([name, Boolean(ok)]);

await page.goto(URL, { waitUntil: "networkidle", timeout: 60000 });
const body = await page.locator("body").innerText();
check("hero headline", body.includes("WELCOME TO THE CITY OF LIGHTS"));
check("hero subtitle", body.includes("Experience the thrill. Enter the extraordinary."));
check("hero CTAs", /EXPLORE GAMES/i.test(body) && /JOIN THE CLUB/i.test(body));
check("nav", ["Home", "Games", "Live Casino", "Promotions", "VIP Club"].every((l) => body.includes(l)));
await page.getByRole("button", { name: /explore games/i }).click();
await page.waitForTimeout(800);
check("six demo cards", await page.getByRole("button", { name: "Play Demo" }).count() >= 6);
const gamesText = await page.locator("body").innerText();
check("slot game name", gamesText.includes("Slot Machines"));
check("welcome promotion", gamesText.includes("Welcome Bonus"));
check("events promotion", gamesText.includes("Special Events"));
await page.getByRole("button", { name: "Play Demo" }).first().click();
check("demo toast", /simulated credits only/i.test(await page.locator("body").innerText()));
const money = requests.filter((u) => /deposit|withdraw|bet|cashout|payment/i.test(u) && !u.includes("favicon"));
check("no money requests", money.length === 0);
check("no console errors", errors.length === 0);
for (const [name, ok] of results) console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
console.log(`${results.filter(([, ok]) => ok).length}/${results.length} checks passed`);
if (errors.length) console.log("errors:", errors.slice(0, 5));
if (money.length) console.log("money:", money.slice(0, 5));
await browser.close();
process.exit(results.every(([, ok]) => ok) ? 0 : 1);

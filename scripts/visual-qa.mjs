// VOXBRIDGE visual QA: login, dashboard, upload, project pages with real screenshots.
import { chromium } from "playwright";

const BASE = "http://127.0.0.1:3000";
const OUT = "/tmp/render";
import { mkdirSync } from "fs";
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 850 } });

async function shot(name) {
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log("saved", name);
}

// 1. root gate (shows setup or login)
await page.goto(BASE + "/");
await shot("01-root-gate");

// 2. login as owner
await page.goto(BASE + "/login");
await page.waitForSelector('input[type="password"]');
await page.fill('input[type="password"]', "bridge-owner-2026");
await page.click("button.vx-btn-primary");
await page.waitForURL("**/dashboard", { timeout: 20000 });
await shot("02-dashboard");

// 3. upload center
await page.goto(BASE + "/upload");
await shot("03-upload");

// 4. languages page
await page.goto(BASE + "/languages");
await shot("04-languages");

// 5. project detail (real pipeline data)
const projects = await (await fetch(BASE + "/api/engine/projects", { headers: {} })).json().catch(() => null);
const res = await page.request.get(BASE + "/api/engine/projects");
const data = await res.json();
const pid = data.projects?.[0]?.id;
if (pid) {
  await page.goto(`${BASE}/projects/${pid}`);
  await shot("05-project");
  await page.goto(`${BASE}/projects/${pid}/translation`);
  await shot("06-translation");
  await page.goto(`${BASE}/projects/${pid}/export`);
  await shot("07-export");
}

// 6. queue
await page.goto(BASE + "/queue");
await shot("08-queue");

// 7. settings models
await page.goto(BASE + "/settings/models");
await shot("09-settings-models");

await browser.close();
console.log("DONE");

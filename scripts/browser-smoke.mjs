// Exercise the built UI against a disposable production server, without user data or external services.
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const cwd = await mkdtemp(join(tmpdir(), "review-browser-"));
const server = fork(resolve("dist/server.cjs"), [], {
  cwd,
  execArgv: ["--require", resolve("scripts/e2e-isolation.cjs")],
  env: {
    PATH: process.env.PATH,
    NODE_ENV: "production",
    PORT: "0",
    WEB_DIST: resolve("apps/web/dist"),
  },
});
const exited = once(server, "exit");
let browser;
try {
  const [{ port }] = await Promise.race([
    once(server, "message", { signal: AbortSignal.timeout(20000) }),
    exited.then(([code]) => { throw new Error(`Server stopped during startup (${code})`); }),
  ]);
  const origin = `http://127.0.0.1:${port}`;
  browser = await chromium.launch({ channel: process.env.PW_CHANNEL });
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  await page.route("**/*", route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );

  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => {
    if (msg.type() === "error" && msg.text().startsWith("UI crashed")) errors.push(msg.text());
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const email = "browser@example.test";
  const password = "LocalTestOnly42!";
  const queue = page.getByText("Your queue is empty.", { exact: true });
  try {
    await page.goto(origin);
    await page.getByLabel("Language", {exact:true}).selectOption("fa");
    await page.reload();
    await page.getByLabel("نام و نام خانوادگی").focus();
    await page.keyboard.press("Tab");
    if (!await page.getByLabel("ایمیل مدیر").evaluate(input => input === document.activeElement && input.dir === "ltr"))
      throw new Error("Keyboard order or email direction incorrect");
    await page.getByLabel("زبان", {exact:true}).selectOption("en");
    await page.locator('input[type="text"]').fill("Browser Test");
    await page.locator('input[type="email"]').fill(email);
    const passwords = page.locator('input[type="password"]');
    await passwords.first().fill(password);
    await passwords.last().fill(password);
    await button("Complete Setup & Sign In").click();
    await button("Review Queue").waitFor();
    console.log("PASS first-run setup");

    page.once("dialog", dialog => dialog.accept());
    await page.getByTitle("Sign Out").click();
    await page.locator('input[type="text"]').fill(email);
    await passwords.fill(password);
    await button("Sign In").click();
    await button("Review Queue").click();
    await queue.waitFor();
    console.log("PASS sign out, sign in and open queue");

    await page.goto(origin + "/reviews/example#/review-queue");
    await queue.waitFor();
    await page.reload();
    await queue.waitFor();
    console.log("PASS direct navigation and reload");
    await page.setViewportSize({width:390,height:844});
    await page.locator(".mobile-locale select").selectOption("fa");
    await page.reload();
    await page.getByText("صف شما خالی است.",{exact:true}).waitFor();
    if (!await page.evaluate(() => document.documentElement.dir === "rtl" &&
      document.documentElement.scrollWidth <= innerWidth && document.querySelector("#rq-url")?.dir === "ltr"))
      throw new Error("Mobile RTL queue layout failed");
    await page.locator(".mobile-locale select").selectOption("en");
    await page.setViewportSize({width:1280,height:800});
    await queue.waitFor();
    console.log("PASS persisted Persian, keyboard labels and mobile RTL");

    // Simulate transient read failures only. Polling must never resubmit a review.
    let reads = 0;
    let retryAt = 0;
    const url = "https://example.test/team/app/-/merge_requests/8";
    await page.route("**/api/review-jobs", async route => {
      if (route.request().method() !== "GET") throw new Error("Unexpected queue mutation");
      reads++;
      if (reads === 2) return route.abort();
      if (reads === 3) return route.fulfill({ status: 503 });
      if (reads === 4) {
        retryAt = Date.now() + 5000;
        return route.fulfill({ status: 429, headers: { "Retry-After": "5" } });
      }
      if (reads > 5) return route.fulfill({ status: 403 });
      if (reads === 5 && Date.now() < retryAt) throw new Error("Retry-After ignored");
      return route.fulfill({ json: { jobs: [{ id: "one", mrUrl: url,
        createdAt: new Date().toISOString(), status: reads === 5 ? "completed" : "running" }] } });
    });
    await button("Refresh").click();
    await page.getByText(url).waitFor();
    await page.locator(".rq-error").waitFor();
    if (!await page.getByText(url).isVisible()) throw new Error("Lost last known queue state");
    await page.getByText("Completed", { exact: true }).waitFor({ timeout: 25000 });
    await button("Refresh").click();
    await page.locator(".rq-error").waitFor();
    await page.waitForTimeout(3300);
    if (reads !== 6) throw new Error("Unexpected polling after access denial");
    console.log("PASS queue recovery and access denial");
  } finally {
    if (errors.length) throw new Error(errors.join("\n"));
  }
} finally {
  server.kill();
  await exited;
  await browser?.close();
  await rm(cwd, { recursive: true, force: true });
}

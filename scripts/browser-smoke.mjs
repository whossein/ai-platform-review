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
  } finally {
    if (errors.length) throw new Error(errors.join("\n"));
  }
} finally {
  server.kill();
  await exited;
  await browser?.close();
  await rm(cwd, { recursive: true, force: true });
}

const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const { loadPlaywright, browserExecutable } = require("./playwright-runtime.js");
const { chromium } = loadPlaywright();

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "allow" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (/push2\.eastmoney\.com|net::ERR_FAILED/.test(text)) return;
    errors.push(text);
  });

  await page.goto("http://127.0.0.1:4173/?symbol=000792.SZ", { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForFunction(() => document.querySelectorAll("#five-answer-grid .answer-card").length === 5, null, { timeout: 90000 });
  await page.locator("#tab-fundamental").click();
  assert.equal(await page.locator("#start-deep-read").isVisible(), true);
  assert.equal(await page.locator("#filing-upload-input").count(), 1);

  await page.locator("#start-deep-read").click();
  await page.waitForFunction(() => /完整年报已深读/.test(document.querySelector("#filing-status-label")?.textContent || ""), null, { timeout: 300000 });
  await page.waitForFunction(() => document.querySelectorAll("#filing-evidence-list .evidence-card").length >= 20, null, { timeout: 30000 });

  const live = await page.evaluate(async () => {
    const state = await ResearchData.getFilingState("000792.SZ");
    return {
      filings: state.filings.map(({ blob, ...item }) => item),
      pages: Object.values(state.pages).reduce((sum, rows) => sum + rows.length, 0),
      evidence: state.evidence.length,
      verified: state.evidence.filter((item) => item.status === "verified").length,
      review: state.evidence.filter((item) => item.status === "review").length,
      pageEvidence: state.evidence.every((item) => item.sourcePage > 0 && item.reportTitle && item.excerpt),
      version: state.analysis?.version,
      coverage: state.analysis?.evidenceCoverage,
      fiveStatuses: state.analysis?.fiveAnswers?.map((item) => item.status),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  });
  assert.equal(live.filings[0].reportType, "annual");
  assert.ok(live.pages >= 150);
  assert.ok(live.evidence >= 30);
  assert.ok(live.verified >= 10);
  assert.ok(live.review >= 10);
  assert.equal(live.pageEvidence, true);
  assert.equal(live.version, "filing-deep-analysis-v2");
  assert.ok(live.coverage >= 60);
  assert.equal(live.fiveStatuses.every((status) => status === "partial"), false);
  assert.equal(live.overflow, 0);

  for (const viewport of [{ width: 430, height: 932 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(overflow, 0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#font-scale-toggle").click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.fontScale), "large");
  for (const viewport of [{ width: 390, height: 844 }, { width: 430, height: 932 }]) {
    await page.setViewportSize(viewport);
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      evidenceFont: Number.parseFloat(getComputedStyle(document.querySelector(".evidence-card p")).fontSize)
    }));
    assert.equal(layout.overflow, 0);
    assert.ok(layout.evidenceFont >= 18);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  const firstReview = page.locator('#filing-evidence-list .evidence-card.review').first();
  await firstReview.click();
  const dialogLayout = await page.evaluate(() => ({
    open: document.querySelector("#evidence-dialog").open,
    excerptFont: Number.parseFloat(getComputedStyle(document.querySelector("#evidence-dialog-excerpt")).fontSize),
    viewportOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  assert.equal(dialogLayout.open, true);
  assert.ok(dialogLayout.excerptFont >= 18);
  assert.equal(dialogLayout.viewportOverflow, 0);
  await page.locator("#render-evidence-page").click();
  await page.waitForFunction(() => document.querySelector("#filing-page-canvas")?.height > 0, null, { timeout: 90000 });
  await page.locator("#evidence-edit-note").fill("浏览器测试：已对照原文页码");
  await page.locator("#confirm-evidence").click();
  await page.waitForFunction(() => document.querySelector("#evidence-dialog")?.open === false);
  const userVerified = await page.evaluate(async () => {
    const state = await ResearchData.getFilingState("000792.SZ");
    return state.evidence.filter((item) => item.verification === "user").length;
  });
  assert.equal(userVerified, 1);

  await page.screenshot({ path: path.join(os.tmpdir(), "filing-v2-salt-lake-390.png"), fullPage: true });
  await page.evaluate(() => navigator.serviceWorker?.ready);
  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForFunction(() => /完整年报已深读/.test(document.querySelector("#filing-status-label")?.textContent || ""), null, { timeout: 30000 });
  const offline = await page.evaluate(() => ({
    version: document.querySelector("#filing-v2-meta")?.textContent,
    evidence: document.querySelectorAll("#filing-evidence-list .evidence-card").length,
    answers: document.querySelectorAll("#five-answer-grid .answer-card").length,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  assert.match(offline.version, /filing-deep-analysis-v2/);
  assert.ok(offline.evidence >= 20);
  assert.equal(offline.answers, 5);
  assert.equal(offline.overflow, 0);

  await browser.close();
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ live, userVerified, offline }, null, 2));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

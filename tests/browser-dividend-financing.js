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
  await page.goto("http://127.0.0.1:4173/?symbol=601766.SH", { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForFunction(() => {
    const code = document.querySelector("#stock-code")?.textContent || "";
    return code.includes("601766.SH") && [...document.querySelectorAll(".snapshot-group>header strong")].some((node) => node.textContent === "分红与股权募资");
  }, null, { timeout: 90000 });

  const readGroup = () => page.evaluate(() => {
    const group = [...document.querySelectorAll(".snapshot-group")].find((node) => node.querySelector("header strong")?.textContent === "分红与股权募资");
    return {
      cards: [...group.querySelectorAll(".capital-total-card")].map((card) => ({ label: card.querySelector("span")?.textContent.trim(), value: card.querySelector("strong")?.textContent.trim(), note: card.querySelector("small")?.textContent.trim() })),
      source: document.querySelector("#overview-snapshot-source")?.textContent,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    };
  });
  const live = await readGroup();
  const values = Object.fromEntries(live.cards.map((card) => [card.label, card.value]));
  assert.equal(live.cards.length, 2);
  assert.notEqual(values["累计已实施现金分红"], "未取得");
  assert.equal(values["累计股权募资（净额优先）"], "270.0亿");
  assert.match(live.source, /分红：东方财富分红送配公开数据/);
  assert.equal(live.overflow, 0);
  const cached = await page.evaluate(async () => {
    const research = await ResearchData.getCachedResearch("601766.SH");
    return { version: research.fundamentals.overviewSnapshotVersion, dividends: research.fundamentals.dividends.length, equityFinancing: research.fundamentals.equityFinancing.length };
  });
  assert.equal(cached.version, 3);
  assert.ok(cached.dividends >= 2);
  assert.equal(cached.equityFinancing, 3);
  const group = page.locator(".snapshot-group", { hasText: "分红与股权募资" });
  await group.screenshot({ path: path.join(os.tmpdir(), "dividend-financing-601766-390.png") });
  await page.locator('[data-capital-detail="dividend"]').click();
  await page.locator("#capital-dialog").waitFor({ state: "visible" });
  const dividendDetail = await page.evaluate(() => ({
    text: document.querySelector("#capital-dividend-detail")?.textContent,
    history: document.querySelectorAll("#capital-dividend-detail .capital-history-item").length,
    overflow: document.querySelector("#capital-dialog").scrollWidth - document.querySelector("#capital-dialog").clientWidth
  }));
  assert.match(dividendDetail.text, /最新分红方案.*派.*预计现金分红.*分红支付率/s);
  assert.ok(dividendDetail.history >= 2);
  assert.equal(dividendDetail.overflow, 0);
  await page.locator("#capital-dialog").screenshot({ path: path.join(os.tmpdir(), "dividend-financing-detail-601766-390.png") });
  await page.locator("#close-capital-dialog").click();
  await page.locator('[data-capital-detail="financing"]').click();
  const financingDetail = await page.evaluate(() => ({
    text: document.querySelector("#capital-financing-detail")?.textContent,
    equityHistory: document.querySelectorAll("#capital-financing-detail .capital-history-item.equity").length,
    debtCollapsed: !document.querySelector("#capital-financing-detail .capital-debt-details")?.open,
    overflow: document.querySelector("#capital-dialog").scrollWidth - document.querySelector("#capital-dialog").clientWidth,
    scrollLeft: document.querySelector("#capital-dialog").scrollLeft
  }));
  assert.match(financingDetail.text, /IPO净募资.*增发＋配股净募资.*2017-01-12.*增发.*2012-03-08.*增发.*2008-08-05.*IPO.*债务融资现金流/s);
  assert.doesNotMatch(financingDetail.text, /吸收合并/);
  assert.equal(financingDetail.equityHistory, 3);
  assert.equal(financingDetail.debtCollapsed, true);
  assert.equal(financingDetail.overflow, 0);
  assert.equal(financingDetail.scrollLeft, 0);
  await page.locator("#capital-dialog").screenshot({ path: path.join(os.tmpdir(), "equity-financing-detail-601766-390.png") });
  await page.locator("#close-capital-dialog").click();

  await page.evaluate(() => navigator.serviceWorker?.ready);
  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForFunction(() => /缓存|离线/.test(document.querySelector("#data-state-text")?.textContent || ""), null, { timeout: 20000 });
  const offline = await readGroup();
  assert.equal(offline.cards.length, 2);
  assert.notEqual(Object.fromEntries(offline.cards.map((card) => [card.label, card.value]))["累计已实施现金分红"], "未取得");
  assert.equal(Object.fromEntries(offline.cards.map((card) => [card.label, card.value]))["累计股权募资（净额优先）"], "270.0亿");
  await page.locator('[data-capital-detail="dividend"]').click();
  assert.ok(await page.locator("#capital-dividend-detail .capital-history-item").count() >= 2);
  assert.equal(offline.overflow, 0);
  assert.deepEqual(errors, []);
  await browser.close();
  console.log(JSON.stringify({ live, cached, dividendDetail, financingDetail, offlineCards: offline.cards.length }, null, 2));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

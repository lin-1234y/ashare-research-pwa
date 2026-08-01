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
  page.on("pageerror", (error) => errors.push(`page:${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (/push2\.eastmoney\.com|net::ERR_(?:FAILED|EMPTY_RESPONSE)/.test(text)) return;
    errors.push(`console:${text}`);
  });

  await page.goto("http://127.0.0.1:4173/?symbol=000792.SZ", { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForFunction(() => {
    const level = document.querySelector("#analysis-level")?.textContent || "";
    return level && !level.includes("等待") && document.querySelectorAll("#five-answer-grid .answer-card").length === 5;
  }, null, { timeout: 90000 });

  const comfortable = await page.evaluate(() => {
    const size = (selector) => Number.parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
    const nav = document.querySelector(".bottom-nav button").getBoundingClientRect();
    return {
      scale: document.documentElement.dataset.fontScale,
      viewport: document.querySelector('meta[name="viewport"]').content,
      body: Number.parseFloat(getComputedStyle(document.body).fontSize),
      answer: size(".answer-card p"),
      answerNote: size(".answer-card > small"),
      answerTitle: size(".answer-card h3"),
      navLabel: size(".bottom-nav button strong"),
      navHeight: nav.height
    };
  });
  assert.equal(comfortable.scale, "comfortable");
  assert.doesNotMatch(comfortable.viewport, /user-scalable\s*=\s*no/i);
  assert.ok(comfortable.body >= 16);
  assert.ok(comfortable.answer >= 16);
  assert.ok(comfortable.answerNote >= 14);
  assert.ok(comfortable.answerTitle >= 17);
  assert.ok(comfortable.navLabel >= 13);
  assert.ok(comfortable.navHeight >= 44);

  await page.locator("#tab-fundamental").click();
  await page.waitForFunction(() => document.querySelectorAll("#quality-grid .quality-item").length >= 6, null, { timeout: 20000 });

  const sizes = [];
  for (const viewport of [{ width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(viewport);
    const views = {};
    for (const target of ["overview", "fundamental", "technical", "information"]) {
      await page.locator(`#tab-${target}`).click();
      const layout = await page.evaluate((view) => ({
        active: !document.querySelector(`#view-${view}`).hidden,
        viewport: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        navGap: window.innerHeight - document.querySelector(".bottom-nav").getBoundingClientRect().bottom
      }), target);
      assert.equal(layout.active, true);
      assert.equal(layout.overflow, 0);
      assert.ok(Math.abs(layout.navGap) < 1);
      views[target] = layout;
    }
    sizes.push({ ...viewport, views });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#tab-fundamental").click();
  const live = await page.evaluate(() => ({
    name: document.querySelector("#stock-name")?.textContent.trim(),
    price: document.querySelector("#latest-price")?.textContent,
    analysisLevel: document.querySelector("#analysis-level")?.textContent,
    confidence: document.querySelector("#analysis-confidence")?.textContent,
    verdict: document.querySelector("#deep-verdict")?.textContent,
    bridgePeriod: document.querySelector("#profit-bridge-period")?.textContent,
    bridgeItems: document.querySelectorAll("#profit-bridge-list .bridge-item").length,
    qualityItems: document.querySelectorAll("#quality-grid .quality-item").length,
    cashItems: document.querySelectorAll("#cash-use-grid .cash-use-item").length,
    gaps: document.querySelectorAll("#evidence-gap-list .gap-item").length,
    checklist: document.querySelectorAll("#analysis-checklist .check-item").length,
    svgCharts: document.querySelectorAll("svg").length
  }));
  assert.match(live.name, /盐湖股份/);
  assert.notEqual(live.price, "--");
  assert.match(live.analysisLevel, /穿透|证据/);
  assert.ok(live.verdict.length > 40);
  await page.screenshot({ path: path.join(os.tmpdir(), "deep-research-fundamental-390.png"), fullPage: true });

  await page.locator("#tab-technical").click();
  await page.waitForFunction(() => document.querySelectorAll("#price-chart svg text").length >= 2);
  const technical = await page.evaluate(() => ({
    chartLabel: Number.parseFloat(document.querySelector("#price-chart svg text").getAttribute("font-size")),
    metrics: document.querySelectorAll("#technical-metrics .metric-tile").length,
    candles: document.querySelectorAll("#price-chart .k-candle").length,
    rises: document.querySelectorAll("#price-chart .k-candle.rise").length,
    falls: document.querySelectorAll("#price-chart .k-candle.fall").length,
    ma5: document.querySelectorAll("#price-chart .ma-line.ma5").length,
    ma10: document.querySelectorAll("#price-chart .ma-line.ma10").length,
    bollUpper: document.querySelectorAll("#price-chart .boll-line.boll-upper").length,
    bollLower: document.querySelectorAll("#price-chart .boll-line.boll-lower").length,
    bollArea: document.querySelectorAll("#price-chart .boll-band").length,
    legend: document.querySelector(".technical-card .chart-legend")?.textContent,
    intro: document.querySelector("#view-technical .intro-block p")?.textContent,
    period: document.querySelector("#technical-period-note")?.textContent,
    focus: document.querySelector("#technical-focus-value")?.textContent,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  assert.ok(technical.chartLabel >= 12);
  assert.ok(technical.metrics >= 6);
  assert.ok(technical.candles >= 80);
  assert.ok(technical.rises > 0 && technical.falls > 0);
  assert.equal(technical.ma5, 1);
  assert.equal(technical.ma10, 1);
  assert.equal(technical.bollUpper, 1);
  assert.equal(technical.bollLower, 1);
  assert.equal(technical.bollArea, 1);
  assert.match(technical.legend, /MA5.*MA10.*BOLL/);
  assert.match(technical.intro, /BOLL\(20,2σ\)/);
  assert.match(technical.period, /10年·月K/);
  const periodDates = technical.period.match(/(\d{4}-\d{2}-\d{2}) 至 (\d{4}-\d{2}-\d{2})/);
  assert.ok(periodDates);
  const periodYears = (new Date(periodDates[2]) - new Date(periodDates[1])) / (365.25 * 86400000);
  assert.ok(periodYears >= 9.8 && periodYears <= 10.05);
  assert.match(technical.focus, /开.*高.*低.*收.*量/);
  assert.equal(technical.overflow, 0);
  await page.locator(".technical-card").screenshot({ path: path.join(os.tmpdir(), "ten-year-kline-390.png") });

  const history = await page.evaluate(async () => {
    const research = await ResearchData.getCachedResearch("000792.SZ");
    return { count: research.bars.bars.length, requestedCount: research.bars.requestedCount, start: research.bars.historyStart };
  });
  assert.equal(history.requestedCount, 2600);
  assert.ok(history.count >= 2000);
  assert.ok(Number(history.start.slice(0, 4)) <= new Date().getFullYear() - 8);

  await page.locator('[data-range="1y"]').click();
  const dailyCandles = await page.locator("#price-chart .k-candle").count();
  assert.ok(dailyCandles >= 220 && dailyCandles <= 260);
  assert.match(await page.locator("#technical-period-note").textContent(), /1年·日K/);
  await page.locator('[data-range="10y"]').click();

  await page.locator("#tab-information").click();
  await page.waitForFunction(() => document.querySelectorAll("#evidence-gap-list .gap-item").length >= 5);
  const information = await page.evaluate(() => ({
    tracking: document.querySelectorAll("#tracking-list li").length,
    gaps: document.querySelectorAll("#evidence-gap-list .gap-item").length,
    checklist: document.querySelectorAll("#analysis-checklist .check-item").length
  }));
  assert.ok(information.tracking >= 5);
  assert.ok(information.gaps >= 5);
  assert.ok(information.checklist >= 10);

  await page.locator("#tab-overview").click();
  await page.screenshot({ path: path.join(os.tmpdir(), "deep-research-overview-390.png"), fullPage: true });

  await page.locator("#font-scale-toggle").click();
  const large = await page.evaluate(() => ({
    scale: document.documentElement.dataset.fontScale,
    stored: localStorage.getItem("ashareResearchPwa.fontScale"),
    pressed: document.querySelector("#font-scale-toggle").getAttribute("aria-pressed"),
    body: Number.parseFloat(getComputedStyle(document.body).fontSize),
    answer: Number.parseFloat(getComputedStyle(document.querySelector(".answer-card p")).fontSize),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  assert.equal(large.scale, "large");
  assert.equal(large.stored, "large");
  assert.equal(large.pressed, "true");
  assert.ok(large.body >= 18);
  assert.ok(large.answer >= 18);
  assert.equal(large.overflow, 0);

  const largeSizes = [];
  for (const viewport of [{ width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1280, height: 900 }]) {
    await page.setViewportSize(viewport);
    for (const target of ["overview", "fundamental", "technical", "information"]) {
      await page.locator(`#tab-${target}`).click();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(overflow, 0);
      largeSizes.push({ ...viewport, target, overflow });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#tab-overview").click();

  await page.evaluate(() => navigator.serviceWorker?.ready);
  await context.setOffline(true);
  await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForFunction(() => {
    const price = document.querySelector("#latest-price")?.textContent;
    const banner = document.querySelector("#data-state-text")?.textContent || "";
    return price !== "--" && /缓存|离线/.test(banner);
  }, null, { timeout: 20000 });
  const offline = await page.evaluate(() => ({
    price: document.querySelector("#latest-price")?.textContent,
    level: document.querySelector("#analysis-level")?.textContent,
    banner: document.querySelector("#data-state-text")?.textContent,
    answers: document.querySelectorAll("#five-answer-grid .answer-card").length,
    fontScale: document.documentElement.dataset.fontScale,
    bodyFont: Number.parseFloat(getComputedStyle(document.body).fontSize),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  assert.equal(offline.answers, 5);
  assert.match(offline.banner, /缓存|离线/);
  assert.equal(offline.fontScale, "large");
  assert.ok(offline.bodyFont >= 18);
  assert.equal(offline.overflow, 0);

  await browser.close();
  console.log(JSON.stringify({ comfortable, live, technical, information, sizes, large, largeSizes, offline, errors }, null, 2));
  if (errors.length) process.exitCode = 1;
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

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
  try {
    await page.waitForFunction(() => {
      const level = document.querySelector("#analysis-level")?.textContent || "";
      return level && !level.includes("等待") && document.querySelectorAll("#five-answer-grid .answer-card").length === 5;
    }, null, { timeout: 90000 });
  } catch (error) {
    const diagnostic = await page.evaluate(() => ({
      level: document.querySelector("#analysis-level")?.textContent,
      answers: document.querySelectorAll("#five-answer-grid .answer-card").length,
      status: document.querySelector("#data-status")?.textContent,
      loading: document.querySelector("#loading-overlay")?.className,
      body: document.body.innerText.slice(0, 800)
    }));
    console.error("initial research load diagnostic", diagnostic, errors);
    throw error;
  }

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

  assert.equal(await page.locator("#five-answer-grid .answer-deep-details").count(), 5);
  await page.locator("#five-answer-grid .answer-deep-details summary").first().click();
  const expandedAnswer = await page.evaluate(() => ({
    open: document.querySelector("#five-answer-grid .answer-deep-details")?.open,
    sections: Array.from(document.querySelectorAll("#five-answer-grid .answer-card:first-child .answer-analysis-section h4")).map((item) => item.textContent.trim()),
    facts: document.querySelectorAll("#five-answer-grid .answer-card:first-child .answer-analysis-section.facts li").length,
    verdict: document.querySelector("#five-answer-grid .answer-card:first-child .answer-verdict")?.textContent.trim(),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  assert.equal(expandedAnswer.open, true);
  assert.ok(expandedAnswer.facts >= 4);
  assert.match(expandedAnswer.sections.join("|"), /披露事实.*规则计算.*分析判断.*另一种解释.*证据缺口.*什么情况会证伪.*下一期跟踪/);
  assert.ok(expandedAnswer.verdict.length >= 30);
  assert.equal(expandedAnswer.overflow, 0);
  await page.locator("#five-answer-grid .answer-card:first-child").screenshot({ path: path.join(os.tmpdir(), "five-question-deep-analysis-390.png") });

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

  await page.locator("#tab-overview").click();
  const overviewSnapshot = await page.evaluate(() => ({
    snapshotFirst: document.querySelector("#view-overview > section:first-child")?.classList.contains("overview-terminal"),
    searchHeight: document.querySelector(".search-panel")?.getBoundingClientRect().height,
    snapshotOffset: document.querySelector(".overview-terminal")?.getBoundingClientRect().top - document.querySelector(".app-main")?.getBoundingClientRect().top,
    primary: document.querySelectorAll("#overview-primary-metrics article").length,
    groups: document.querySelectorAll("#overview-field-groups .snapshot-group").length,
    fields: document.querySelectorAll("#overview-field-groups .snapshot-data-row").length,
    capitalCards: document.querySelectorAll("#overview-field-groups .capital-total-card").length,
    profitBars: document.querySelectorAll("#overview-quarter-profit-chart .quarter-profit-bar").length,
    period: document.querySelector("#overview-snapshot-period")?.textContent,
    text: document.querySelector(".overview-terminal")?.textContent,
    source: document.querySelector("#overview-snapshot-source")?.textContent,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  assert.equal(overviewSnapshot.snapshotFirst, true);
  assert.ok(overviewSnapshot.searchHeight <= 180, JSON.stringify(overviewSnapshot));
  assert.ok(overviewSnapshot.snapshotOffset <= 440, JSON.stringify(overviewSnapshot));
  assert.equal(overviewSnapshot.primary, 4);
  assert.equal(overviewSnapshot.groups, 6);
  assert.ok(overviewSnapshot.fields >= 35);
  assert.equal(overviewSnapshot.capitalCards, 2);
  assert.ok(overviewSnapshot.profitBars >= 6);
  assert.match(overviewSnapshot.period, /^\d{4}-\d{2}-\d{2}/);
  assert.match(overviewSnapshot.text, /营业收入.*非经常损益代理.*货币资金.*分红与股权募资.*累计已实施现金分红.*累计股权募资.*PE TTM.*20日.*股东户数/s);
  assert.match(overviewSnapshot.source, /财务：.*行情：.*股东：/);
  assert.equal(overviewSnapshot.overflow, 0);
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(os.tmpdir(), "overview-top-layout-390.png") });
  await page.locator(".overview-terminal").screenshot({ path: path.join(os.tmpdir(), "overview-financial-market-snapshot-390.png") });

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
    priceBollLayers: document.querySelectorAll("#price-chart .boll-line, #price-chart .boll-band").length,
    launchers: Array.from(document.querySelectorAll("#indicator-launchers [data-indicator]")).map((button) => button.dataset.indicator),
    legend: document.querySelector(".technical-card .chart-legend")?.textContent,
    intro: document.querySelector("#view-technical .intro-block p")?.textContent,
    period: document.querySelector("#technical-period-note")?.textContent,
    focus: document.querySelector("#technical-focus-value")?.textContent,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  assert.ok(technical.chartLabel >= 12);
  assert.equal(technical.metrics, 4);
  assert.ok(technical.candles >= 80);
  assert.ok(technical.rises > 0 && technical.falls > 0);
  assert.equal(technical.ma5, 1);
  assert.equal(technical.ma10, 1);
  assert.equal(technical.priceBollLayers, 0);
  assert.deepEqual(technical.launchers, ["macd", "rsi", "boll", "atr", "margin"]);
  assert.match(technical.legend, /MA5.*MA10.*MA20.*MA60/);
  assert.doesNotMatch(technical.legend, /BOLL/);
  assert.match(technical.intro, /BOLL.*ATR14.*融资融券.*弹窗/);
  assert.match(technical.period, /10年·月K/);
  const periodDates = technical.period.match(/(\d{4}-\d{2}-\d{2}) 至 (\d{4}-\d{2}-\d{2})/);
  assert.ok(periodDates);
  const periodYears = (new Date(periodDates[2]) - new Date(periodDates[1])) / (365.25 * 86400000);
  assert.ok(periodYears >= 9.8 && periodYears <= 10.05);
  assert.match(technical.focus, /开.*高.*低.*收.*量/);
  assert.equal(technical.overflow, 0);
  await page.locator(".technical-card").screenshot({ path: path.join(os.tmpdir(), "ten-year-kline-390.png") });
  await page.screenshot({ path: path.join(os.tmpdir(), "technical-workspace-390.png"), fullPage: true });

  const indicatorChecks = {};
  for (const kind of ["macd", "rsi", "boll", "atr", "margin"]) {
    await page.locator(`[data-indicator="${kind}"]`).click();
    await page.waitForFunction(() => document.querySelector("#indicator-dialog")?.open && document.querySelector("#indicator-dialog-chart svg"));
    indicatorChecks[kind] = await page.evaluate(() => ({
      title: document.querySelector("#indicator-dialog-title")?.textContent,
      value: document.querySelector("#indicator-dialog-value")?.textContent,
      status: document.querySelector("#indicator-dialog-status")?.textContent,
      aria: document.querySelector("#indicator-dialog-chart svg")?.getAttribute("aria-label"),
      bollArea: document.querySelectorAll("#indicator-dialog-chart .boll-band").length,
      overflow: document.querySelector("#indicator-dialog").scrollWidth - document.querySelector("#indicator-dialog").clientWidth
    }));
    assert.notEqual(indicatorChecks[kind].value, "--");
    assert.ok(indicatorChecks[kind].status.length >= 2);
    assert.equal(indicatorChecks[kind].overflow, 0);
    if (kind === "boll") assert.equal(indicatorChecks[kind].bollArea, 1);
    if (kind === "atr") assert.match(indicatorChecks[kind].aria, /ATR14/);
    if (kind === "margin") {
      assert.match(indicatorChecks[kind].title, /融资融券/);
      assert.match(indicatorChecks[kind].aria, /融资余额/);
      assert.ok(await page.locator("#indicator-dialog-chart .margin-balance-line").count());
      assert.ok(await page.locator("#indicator-dialog-chart .margin-net-bar").count() >= 240);
      const hitBox = await page.locator("#indicator-dialog-chart .margin-chart-hit").boundingBox();
      await page.mouse.move(hitBox.x + hitBox.width * .62, hitBox.y + hitBox.height * .5);
      await page.locator("#indicator-dialog-chart .margin-chart-tooltip").waitFor({ state: "visible" });
      const tooltip = await page.locator("#indicator-dialog-chart .margin-chart-tooltip").textContent();
      assert.match(tooltip, /融资余额.*融资买入.*融资偿还.*融资净买入/s);
      const tooltipLayout = await page.evaluate(() => {
        const chart = document.querySelector("#indicator-dialog-chart svg").getBoundingClientRect();
        const tip = document.querySelector("#indicator-dialog-chart .margin-chart-tooltip").getBoundingClientRect();
        return { position: getComputedStyle(document.querySelector("#indicator-dialog-chart .margin-chart-tooltip")).position, overlap: Math.max(0, Math.min(chart.bottom, tip.bottom) - Math.max(chart.top, tip.top)) };
      });
      assert.equal(tooltipLayout.position, "static");
      assert.equal(tooltipLayout.overlap, 0);
      await page.locator("#indicator-dialog").screenshot({ path: path.join(os.tmpdir(), "margin-trading-dialog-390.png") });
    }
    if (kind === "boll") await page.locator("#indicator-dialog").screenshot({ path: path.join(os.tmpdir(), "boll-dialog-390.png") });
    await page.locator("#close-indicator").click();
  }

  const history = await page.evaluate(async () => {
    const research = await ResearchData.getCachedResearch("000792.SZ");
    return { count: research.bars.bars.length, requestedCount: research.bars.requestedCount, start: research.bars.historyStart, marginCount: research.marginTrading?.rows?.length || 0, marginRequestedCount: research.marginTrading?.requestedCount, marginDate: research.marginTrading?.reportDate };
  });
  assert.equal(history.requestedCount, 2600);
  assert.ok(history.count >= 2000);
  assert.ok(Number(history.start.slice(0, 4)) <= new Date().getFullYear() - 8);
  assert.equal(history.marginRequestedCount, 250);
  assert.ok(history.marginCount >= 240);
  assert.match(history.marginDate, /^\d{4}-\d{2}-\d{2}$/);

  await page.locator('[data-range="1y"]').click();
  const dailyCandles = await page.locator("#price-chart .k-candle").count();
  assert.ok(dailyCandles >= 220 && dailyCandles <= 260);
  assert.match(await page.locator("#technical-period-note").textContent(), /1年·日K/);
  await page.locator('[data-range="10y"]').click();

  await page.locator("#tab-information").click();
  await page.waitForFunction(() => document.querySelectorAll("#evidence-gap-list .gap-item").length >= 5);
  const information = await page.evaluate(() => ({
    items: document.querySelectorAll("#information-list .news-item").length,
    interpretationButtons: document.querySelectorAll("#information-list [data-information-index]").length,
    previews: document.querySelectorAll("#information-list .news-interpret-preview").length,
    tracking: document.querySelectorAll("#tracking-list li").length,
    gaps: document.querySelectorAll("#evidence-gap-list .gap-item").length,
    checklist: document.querySelectorAll("#analysis-checklist .check-item").length
  }));
  assert.ok(information.items >= 5);
  assert.equal(information.interpretationButtons, information.items);
  assert.equal(information.previews, information.items);
  assert.ok(information.tracking >= 5);
  assert.ok(information.gaps >= 5);
  assert.ok(information.checklist >= 10);
  await page.locator("#information-list [data-information-index]").first().click();
  await page.waitForFunction(() => document.querySelector("#information-dialog")?.open);
  const interpretationDialog = await page.evaluate(() => ({
    title: document.querySelector("#information-dialog-title")?.textContent,
    meta: document.querySelector("#information-dialog-meta")?.textContent,
    fact: document.querySelector("#interpretation-fact")?.textContent,
    rule: document.querySelector("#interpretation-rule")?.textContent,
    questions: document.querySelectorAll("#interpretation-questions li").length,
    source: document.querySelector("#open-information-source")?.getAttribute("href"),
    overflow: document.querySelector("#information-dialog").scrollWidth - document.querySelector("#information-dialog").clientWidth
  }));
  assert.ok(interpretationDialog.title.length >= 4);
  assert.match(interpretationDialog.meta, /标题|摘要/);
  assert.match(interpretationDialog.fact, /当前未读取原文正文|尚未核对原文全文/);
  assert.ok(interpretationDialog.rule.length >= 20);
  assert.ok(interpretationDialog.questions >= 3);
  assert.match(interpretationDialog.source, /^https:/);
  assert.equal(interpretationDialog.overflow, 0);
  await page.locator("#information-dialog").screenshot({ path: path.join(os.tmpdir(), "information-interpretation-390.png") });
  await page.locator("#close-information-dialog").click();

  const highAttention = page.locator('#information-list [data-information-deep="true"][data-has-pdf="true"]').first();
  assert.ok(await highAttention.count());
  await highAttention.click();
  await page.waitForFunction(() => /正文已读/.test(document.querySelector("#information-deep-status")?.textContent || ""), null, { timeout: 90000 });
  const deepInformation = await page.evaluate(() => ({
    status: document.querySelector("#information-deep-status")?.textContent,
    message: document.querySelector("#information-deep-message")?.textContent,
    summary: document.querySelectorAll("#information-deep-summary>div").length,
    documentCheck: document.querySelector("#information-document-check")?.textContent,
    readerSections: document.querySelectorAll("#information-reader-view .information-reader-grid article").length,
    readerFacts: document.querySelectorAll("#information-reader-facts li").length,
    modules: document.querySelectorAll("#information-deep-modules .information-deep-module").length,
    openPageEvidence: document.querySelectorAll("#information-deep-modules .module-page-evidence[open]").length,
    evidence: document.querySelectorAll("#information-deep-evidence article").length,
    conclusion: document.querySelector("#information-deep-conclusion")?.textContent,
    overflow: document.querySelector("#information-dialog").scrollWidth - document.querySelector("#information-dialog").clientWidth
  }));
  assert.match(deepInformation.status, /正文已读/);
  assert.match(deepInformation.message, /公告PDF全文文字层/);
  assert.equal(deepInformation.summary, 4);
  assert.match(deepInformation.documentCheck, /文档已识别|文档待确认/);
  assert.equal(deepInformation.readerSections, 4);
  assert.ok(deepInformation.readerFacts >= 2);
  assert.equal(deepInformation.modules, 7);
  assert.equal(deepInformation.openPageEvidence, 0);
  assert.ok(deepInformation.evidence >= 1);
  assert.ok(deepInformation.conclusion.length >= 40);
  assert.equal(deepInformation.overflow, 0);
  await page.locator("#information-dialog").screenshot({ path: path.join(os.tmpdir(), "high-attention-deep-analysis-390.png") });
  await page.locator("#close-information-dialog").click();

  const matchedNewsIndex = await page.evaluate(() => {
    const cards = [...document.querySelectorAll("#information-list .news-item")];
    const card = cards.find((item) => item.querySelector(".news-meta b")?.textContent.trim() === "新闻"
      && item.querySelector("h3")?.textContent.includes("第九届董事会第二十次"));
    return card?.querySelector("[data-information-index]")?.dataset.informationIndex ?? null;
  });
  assert.notEqual(matchedNewsIndex, null, "expected the Securities Daily headline used by the reported button issue");
  await page.locator(`[data-information-index="${matchedNewsIndex}"]`).click();
  await page.waitForFunction(() => /正文已读/.test(document.querySelector("#information-deep-status")?.textContent || ""), null, { timeout: 90000 });
  const matchedNewsDeep = await page.evaluate(() => ({
    status: document.querySelector("#information-deep-status")?.textContent,
    message: document.querySelector("#information-deep-message")?.textContent,
    modules: document.querySelectorAll("#information-deep-modules .information-deep-module").length,
    overflow: document.querySelector("#information-dialog").scrollWidth - document.querySelector("#information-dialog").clientWidth
  }));
  assert.match(matchedNewsDeep.message, /匹配官方公告PDF全文文字层/);
  assert.match(matchedNewsDeep.message, /第九届董事会第二十次/);
  assert.equal(matchedNewsDeep.modules, 7);
  assert.equal(matchedNewsDeep.overflow, 0);
  await page.locator("#close-information-dialog").click();

  const quarterlyReportIndex = await page.evaluate(() => {
    const cards = [...document.querySelectorAll("#information-list .news-item")];
    const card = cards.find((item) => item.querySelector(".news-meta b")?.textContent.trim() === "公告"
      && /2026年(?:第一季度|一季度)报告/.test(item.querySelector("h3")?.textContent || ""));
    return card?.querySelector("[data-information-index]")?.dataset.informationIndex ?? null;
  });
  assert.notEqual(quarterlyReportIndex, null, "expected the official 2026 first-quarter report");
  await page.locator(`[data-information-index="${quarterlyReportIndex}"]`).click();
  await page.waitForFunction(() => /正文已读/.test(document.querySelector("#information-deep-status")?.textContent || ""), null, { timeout: 90000 });
  const quarterlyReader = await page.evaluate(() => ({
    verdict: document.querySelector("#information-reader-verdict")?.textContent,
    firstModule: document.querySelector("#information-deep-modules .information-deep-module h4")?.textContent,
    documentCheck: document.querySelector("#information-document-check")?.textContent,
    openPageEvidence: document.querySelectorAll("#information-deep-modules .module-page-evidence[open]").length,
    parserOpen: document.querySelector(".information-parser-details")?.open,
    readerBeforeStats: Boolean(document.querySelector("#information-reader-view")?.compareDocumentPosition(document.querySelector("#information-deep-summary")) & Node.DOCUMENT_POSITION_FOLLOWING),
    overflow: document.querySelector("#information-dialog").scrollWidth - document.querySelector("#information-dialog").clientWidth
  }));
  assert.match(quarterlyReader.verdict, /定期报告正文已完成规则阅读/);
  assert.equal(quarterlyReader.firstModule, "报告期与会计口径");
  assert.match(quarterlyReader.documentCheck, /文档已识别/);
  assert.equal(quarterlyReader.openPageEvidence, 0);
  assert.equal(quarterlyReader.parserOpen, false);
  assert.equal(quarterlyReader.readerBeforeStats, true);
  assert.equal(quarterlyReader.overflow, 0);
  await page.locator("#information-dialog").screenshot({ path: path.join(os.tmpdir(), "quarterly-report-reader-view-390.png") });
  await page.locator("#information-reader-view").screenshot({ path: path.join(os.tmpdir(), "quarterly-report-reader-card-390.png") });
  const quarterlyEvidence = page.locator("#information-deep-modules .information-deep-module").nth(1).locator(".module-page-evidence");
  await quarterlyEvidence.locator(":scope > summary").click();
  const evidenceHeading = await quarterlyEvidence.locator("blockquote > b").first().textContent();
  assert.doesNotMatch(evidenceHeading, /证券代码|证券简称|公告编号/);
  const fullPageTextLength = await quarterlyEvidence.locator(".citation-page-text").first().evaluate((element) => element.textContent.length);
  assert.ok(fullPageTextLength > 430, "expanded page evidence must contain the complete page instead of the old 430-character window");
  assert.match(await quarterlyEvidence.locator(":scope > summary").textContent(), /完整页码证据/);
  await quarterlyEvidence.screenshot({ path: path.join(os.tmpdir(), "quarterly-full-page-evidence-390.png") });
  await page.locator("#close-information-dialog").click();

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
    snapshotFields: document.querySelectorAll("#overview-field-groups .snapshot-data-row").length,
    capitalCards: document.querySelectorAll("#overview-field-groups .capital-total-card").length,
    shareholder: document.querySelector("#overview-field-groups")?.textContent.includes("本期户数"),
    fontScale: document.documentElement.dataset.fontScale,
    bodyFont: Number.parseFloat(getComputedStyle(document.body).fontSize),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
  }));
  assert.equal(offline.answers, 5);
  assert.ok(offline.snapshotFields >= 35);
  assert.equal(offline.capitalCards, 2);
  assert.equal(offline.shareholder, true);
  assert.match(offline.banner, /缓存|离线/);
  assert.equal(offline.fontScale, "large");
  assert.ok(offline.bodyFont >= 18);
  assert.equal(offline.overflow, 0);
  await page.locator("#tab-technical").click();
  await page.locator('[data-indicator="margin"]').click();
  await page.waitForFunction(() => document.querySelector("#indicator-dialog")?.open && document.querySelectorAll("#indicator-dialog-chart .margin-net-bar").length >= 240);
  const offlineMargin = await page.evaluate(() => ({
    title: document.querySelector("#indicator-dialog-title")?.textContent,
    value: document.querySelector("#indicator-dialog-value")?.textContent,
    period: document.querySelector("#indicator-dialog-period")?.textContent,
    bars: document.querySelectorAll("#indicator-dialog-chart .margin-net-bar").length
  }));
  assert.match(offlineMargin.title, /融资融券/);
  assert.notEqual(offlineMargin.value, "--");
  assert.match(offlineMargin.period, /两融日频/);
  assert.ok(offlineMargin.bars >= 240);
  await page.locator("#close-indicator").click();
  await page.locator("#tab-information").click();
  await page.locator('#information-list [data-information-deep="true"][data-has-pdf="true"]').first().click();
  await page.waitForFunction(() => /正文已读/.test(document.querySelector("#information-deep-status")?.textContent || ""));
  const offlineDeepAnalysis = await page.evaluate(() => ({
    status: document.querySelector("#information-deep-status")?.textContent,
    message: document.querySelector("#information-deep-message")?.textContent,
    modules: document.querySelectorAll("#information-deep-modules .information-deep-module").length
  }));
  assert.match(offlineDeepAnalysis.status, /正文已读/);
  assert.match(offlineDeepAnalysis.message, /保存在当前设备/);
  assert.equal(offlineDeepAnalysis.modules, 7);
  await page.locator("#close-information-dialog").click();

  await browser.close();
  console.log(JSON.stringify({ comfortable, live, technical, information, sizes, large, largeSizes, matchedNewsDeep, quarterlyReader, offline, offlineDeepAnalysis, errors }, null, 2));
  if (errors.length) process.exitCode = 1;
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

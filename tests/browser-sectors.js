const assert = require("node:assert/strict");
const { loadPlaywright, browserExecutable } = require("./playwright-runtime.js");
const { chromium } = loadPlaywright();

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  const context = await browser.newContext({ viewport: { width: 430, height: 932 }, serviceWorkers: "allow" });
  const page = await context.newPage();
  const browserErrors = [];
  page.on("pageerror", (error) => browserErrors.push(error.message));
  const cases = [
    { symbol: "601012.SH", expected: "普通公司" },
    { symbol: "600036.SH", expected: "银行", requiredMetric: /不良贷款率|资本充足率/ },
    { symbol: "600030.SH", expected: "券商", requiredMetric: /风险覆盖率|资本杠杆率/ },
    { symbol: "601318.SH", expected: "保险", requiredMetric: /偿付能力|ROE/ },
    { symbol: "920002.BJ", expected: "普通公司" }
  ];
  const results = [];

  for (const item of cases) {
    console.log(`testing ${item.symbol}`);
    await page.goto(`http://127.0.0.1:4173/?symbol=${item.symbol}`, { waitUntil: "domcontentloaded", timeout: 90000 });
    try {
      await page.waitForFunction((symbol) => {
        const code = document.querySelector("#stock-code")?.textContent || "";
        const level = document.querySelector("#analysis-level")?.textContent || "";
        return code.includes(symbol) && level && !level.includes("等待");
      }, item.symbol, { timeout: 90000 });
    } catch (error) {
      const state = await page.evaluate(() => ({ code: document.querySelector("#stock-code")?.textContent, level: document.querySelector("#analysis-level")?.textContent, banner: document.querySelector("#data-state-text")?.textContent, loading: document.querySelector("#loading-detail")?.textContent }));
      throw new Error(`${item.symbol} 加载超时：${JSON.stringify(state)}；${browserErrors.join("；")}；${error.message}`);
    }
    await page.locator("#tab-fundamental").click();
    await page.waitForFunction(() => document.querySelectorAll("#quality-grid .quality-item").length >= 3, null, { timeout: 20000 });
    const result = await page.evaluate(() => ({
      name: document.querySelector("#stock-name")?.textContent.trim(),
      template: document.querySelector("#score-template")?.textContent,
      level: document.querySelector("#analysis-level")?.textContent,
      verdict: document.querySelector("#deep-verdict")?.textContent,
      qualityLabels: [...document.querySelectorAll("#quality-grid .quality-item span")].map((node) => node.textContent),
      cashVerdict: document.querySelector("#cash-use-verdict")?.textContent,
      gaps: [...document.querySelectorAll("#evidence-gap-list .gap-item strong")].map((node) => node.textContent),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    }));
    assert.match(result.template, new RegExp(item.expected));
    assert.equal(result.overflow, 0);
    assert.ok(result.verdict.length > 30);
    if (item.requiredMetric) assert.match(result.qualityLabels.join("、"), item.requiredMetric);
    if (/银行|券商|保险/.test(item.expected)) {
      assert.doesNotMatch(result.qualityLabels.join("、"), /经营现金流\/归母|存货同比/);
      assert.match(result.cashVerdict, /金融企业/);
    }
    results.push({ symbol: item.symbol, ...result });
  }

  await browser.close();
  console.log(JSON.stringify(results, null, 2));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

const test = require("node:test");
const assert = require("node:assert/strict");
const { ResearchCore } = require("../data.js");

function makeBars(count = 320) {
  const start = new Date("2025-01-01T12:00:00Z");
  return Array.from({ length: count }, (_, index) => {
    const close = 15 + index * 0.025 + Math.sin(index / 11) * 0.7;
    const date = new Date(start.getTime() + index * 86400000).toISOString().slice(0, 10);
    return { date, open: close - 0.1, high: close + 0.25, low: close - 0.3, close, volume: 100000 + index };
  });
}

function makeResearchInputs() {
  const quote = { symbol: "000792.SZ", industry: "农化制品", companyType: "industrial", pe: 14, pb: 2.1 };
  const fundamentals = {
    records: [
      { period: "2026-03-31", reportType: "一季报", revenueYoY: 18, profitYoY: 24, roe: 6.5, grossMargin: 62, debtRatio: 20, netProfit: 30e8, operatingCash: 33e8, totalAssets: 580e8 },
      { period: "2025-12-31", reportType: "年报", revenue: 155e8, netProfit: 84e8, operatingCash: 101e8, grossMargin: 58, roe: 21, debtRatio: 18, totalAssets: 560e8 },
      { period: "2024-12-31", reportType: "年报", revenue: 151e8, netProfit: 46e8, operatingCash: 75e8, grossMargin: 55, roe: 13, debtRatio: 19, totalAssets: 510e8 },
      { period: "2023-12-31", reportType: "年报", revenue: 216e8, netProfit: 79e8, operatingCash: 115e8, grossMargin: 66, roe: 24, debtRatio: 21, totalAssets: 480e8 },
      { period: "2022-12-31", reportType: "年报", revenue: 308e8, netProfit: 156e8, operatingCash: 172e8, grossMargin: 79, roe: 48, debtRatio: 24, totalAssets: 450e8 }
    ]
  };
  return { quote, fundamentals, bars: { bars: makeBars() }, information: { items: [] } };
}

test("normalizes Shanghai, Shenzhen and Beijing symbols", () => {
  assert.equal(ResearchCore.normalizeSymbol("600519"), "600519.SH");
  assert.equal(ResearchCore.normalizeSymbol("sz000792"), "000792.SZ");
  assert.equal(ResearchCore.normalizeSymbol("920036"), "920036.BJ");
});

test("classifies financial industries", () => {
  assert.equal(ResearchCore.companyType("国有大型银行"), "bank");
  assert.equal(ResearchCore.companyType("证券Ⅱ"), "broker");
  assert.equal(ResearchCore.companyType("保险Ⅱ"), "insurance");
  assert.equal(ResearchCore.companyType("农化制品"), "industrial");
});

test("calculates technical indicators without changing input length", () => {
  const bars = makeBars(120);
  const enriched = ResearchCore.enrichBars(bars);
  assert.equal(enriched.length, bars.length);
  assert.equal(enriched[3].ma5, null);
  assert.ok(Number.isFinite(enriched.at(-1).ma60));
  assert.ok(Number.isFinite(enriched.at(-1).rsi));
  assert.ok(Number.isFinite(enriched.at(-1).histogram));
});

test("uses inverse risk value in the weighted overall score", () => {
  const scores = ResearchCore.buildScores(...Object.values(makeResearchInputs()));
  assert.ok(scores.completeness >= 70);
  assert.ok(scores.overall != null);
  const expected = scores.dimensions.reduce((sum, item) => sum + (item.inverse ? 100 - item.value : item.value) * item.weight / 100, 0);
  assert.equal(scores.overall, Math.round(expected));
});

test("does not publish an overall score when evidence is incomplete", () => {
  const scores = ResearchCore.buildScores(
    { symbol: "000001.SZ", industry: "未知", companyType: "industrial", pe: null, pb: null },
    { records: [] },
    { bars: makeBars() },
    { items: [] }
  );
  assert.ok(scores.completeness < 70);
  assert.equal(scores.overall, null);
  assert.ok(scores.missing.length > 0);
});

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

function makeDeepInputs() {
  const base = makeResearchInputs();
  base.quote.marketCap = 1320e8;
  const current = {
    ...base.fundamentals.records[0], operatingCost: 20e8, grossProfit: 44e8, deductedNetProfit: 28e8,
    salesExpense: 1e8, managementExpense: 2e8, researchExpense: .8e8, financeExpense: -.2e8, taxAndSurcharge: .5e8,
    creditImpairment: -.1e8, assetImpairment: -.2e8, investmentIncome: 2e8, fairValueChange: 0,
    assetDisposalIncome: .1e8, otherIncome: .4e8, totalProfit: 38e8, incomeTax: 5e8,
    consolidatedNetProfit: 34e8, minorityProfit: 4e8, cash: 250e8, receivables: 8e8, inventory: 35e8,
    totalLiabilities: 90e8, parentEquity: 445e8, totalEquity: 490e8, minorityEquity: 45e8,
    interestDebt: 28e8, netCashProxy: 222e8, capex: 3e8, freeCashFlowProxy: 30e8,
    investmentPayments: 5e8, dividendsPaid: 1e8, endingCash: 190e8
  };
  const previous = {
    period: "2025-03-31", reportType: "一季报", revenue: 33e8, operatingCost: 19e8, grossProfit: 14e8,
    netProfit: 12e8, deductedNetProfit: 11e8, operatingCash: 10e8, revenueYoY: -5, profitYoY: -10,
    salesExpense: .7e8, managementExpense: 1.6e8, researchExpense: .6e8, financeExpense: 0, taxAndSurcharge: .3e8,
    creditImpairment: -.05e8, assetImpairment: -.1e8, investmentIncome: .5e8, fairValueChange: 0,
    assetDisposalIncome: 0, otherIncome: .2e8, totalProfit: 15e8, incomeTax: 2e8,
    consolidatedNetProfit: 13e8, minorityProfit: 1e8, cash: 200e8, receivables: 6e8, inventory: 28e8,
    totalAssets: 500e8, totalLiabilities: 95e8, parentEquity: 370e8, totalEquity: 405e8, minorityEquity: 35e8,
    interestDebt: 30e8, netCashProxy: 170e8, capex: 2e8, freeCashFlowProxy: 8e8,
    investmentPayments: 2e8, dividendsPaid: 0, endingCash: 175e8
  };
  base.fundamentals = {
    ...base.fundamentals,
    records: [current, previous, ...base.fundamentals.records.slice(1)],
    source: "东方财富结构化财务披露", fetchedAt: "2026-07-18T00:00:00Z",
    statementCoverage: { main: true, income: true, balance: true, cashflow: true }
  };
  return base;
}

test("normalizes Shanghai, Shenzhen and Beijing symbols", () => {
  assert.equal(ResearchCore.normalizeSymbol("600519"), "600519.SH");
  assert.equal(ResearchCore.normalizeSymbol("sz000792"), "000792.SZ");
  assert.equal(ResearchCore.normalizeSymbol("920036"), "920036.BJ");
});

test("normalizes individual margin-trading history and derives daily balance changes", () => {
  const rows = ResearchCore.normalizeMarginTradingRows([
    { DATE: "2026-07-30 00:00:00", RZYE: 5_540_165_979, RQYE: 7_159_324, RZRQYE: 5_547_325_303, RZMRE: 184_404_127, RZCHE: 166_130_419, RZJME: 18_273_708, RZJME5D: -86_121_259, RQYL: 256_975, RZYEZB: 3.758, SPJ: 27.86 },
    { DATE: "2026-07-29 00:00:00", RZYE: 5_521_892_271, RQYE: 9_232_676, RZRQYE: 5_531_124_947, RZMRE: 179_951_990, RZCHE: 237_565_073, RZJME: -57_613_083, RQYL: 334_275, RZYEZB: 3.778, SPJ: 27.62 }
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].date, "2026-07-29");
  assert.equal(rows[1].date, "2026-07-30");
  assert.equal(rows[1].financingNetBuy, 18_273_708);
  assert.equal(rows[1].financingBalanceChange, 18_273_708);
  assert.equal(rows[1].securitiesLendingBalance, 7_159_324);
  assert.equal(rows[1].financingBalanceToFloatMarketCapPct, 3.758);
});

test("normalizes shareholder counts and keeps the latest disclosure first", () => {
  const rows = ResearchCore.normalizeShareholderRows([
    { END_DATE: "2026-02-28", HOLDER_NUM: 203583, PRE_HOLDER_NUM: 179852, HOLDER_NUM_RATIO: 13.1986, AVG_HOLD_NUM: 25992 },
    { END_DATE: "2026-03-31", HOLDER_NUM: 196434, PRE_HOLDER_NUM: 203583, HOLDER_NUM_CHANGE: -7149, HOLDER_NUM_RATIO: -3.5116, AVG_HOLD_NUM: 26938 }
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].date, "2026-03-31");
  assert.equal(rows[0].holderCount, 196434);
  assert.equal(rows[0].holderCountChange, -7149);
  assert.equal(rows[0].holderCountChangePct, -3.5116);
});

test("normalizes cash equity fundraising and excludes non-cash share issues", () => {
  const rows = ResearchCore.normalizeEquityFinancingRows({
    ipo: [{ APPLY_DATE: "2008-08-05", LISTING_DATE: "2008-08-18", TOTAL_ISSUE_NUM: 300000, ISSUE_PRICE: 2.18, TOTAL_RAISE_FUNDS: 65.4, NETSUMFINA: 63.69410645 }],
    seo: [
      { ISSUE_DATE: "2017-01-12", ISSUE_LISTING_DATE: "2017-01-17", ISSUE_WAY: "网下定价发行", ISSUE_NUM: 1410105755, ISSUE_PRICE: 8.51, TOTAL_RAISE_FUNDS: 11999999975.05, NET_RAISE_FUNDS: 11934105066.24 },
      { ISSUE_LISTING_DATE: "2015-06-04", ISSUE_WAY: "吸收合并", ISSUE_NUM: 11138692293, TOTAL_RAISE_FUNDS: 62710837609.59, NET_RAISE_FUNDS: 62710837609.59 }
    ],
    allotment: [{ EQUITY_RECORD_DATE: "2023-11-29", LISTING_DATE: "2023-12-25", ISSUE_NUM: 85251672, ISSUE_PRICE: 21.16, TOTAL_RAISE_FUNDS: 1803925379.52, NET_RAISE_FUNDS: 1798339155.6 }]
  });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => row.type), ["配股", "增发", "IPO"]);
  assert.equal(rows.find((row) => row.type === "IPO").netAmount, 6_369_410_645);
  assert.equal(rows.find((row) => row.type === "IPO").issueShares, 3_000_000_000);
  assert.ok(!rows.some((row) => /吸收合并/.test(row.issueWay)));
});

test("normalizes dividend plans and estimates the disclosed cash amount", () => {
  const rows = ResearchCore.normalizeDividendRows([
    { REPORT_DATE: "2025-12-31", PLAN_NOTICE_DATE: "2026-03-28", PRETAX_BONUS_RMB: 1.2, TOTAL_SHARES: 28_698_864_088, ASSIGN_PROGRESS: "股东大会决议通过", IMPL_PLAN_PROFILE: "10派1.20元(含税)", DIVIDENT_RATIO: 0.01948 }
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reportDate, "2025-12-31");
  assert.equal(rows[0].cashPer10, 1.2);
  assert.equal(rows[0].estimatedCashDividend, 3_443_863_690.56);
  assert.equal(Number(rows[0].dividendYieldPct.toFixed(3)), 1.948);
  assert.match(rows[0].plan, /10派1\.20元/);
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
  assert.ok(Number.isFinite(enriched.at(-1).bollUpper));
  assert.ok(Number.isFinite(enriched.at(-1).bollLower));
  assert.equal(enriched.at(-1).bollMiddle, enriched.at(-1).ma20);
  assert.ok(Number.isFinite(enriched.at(-1).atr14));
  assert.ok(Number.isFinite(enriched.at(-1).atrPercent));
});

test("calculates standard 20-day Bollinger bands with two population deviations", () => {
  const values = Array.from({ length: 20 }, (_, index) => index + 1);
  const bands = ResearchCore.bollingerBands(values, 20, 2);
  const deviation = Math.sqrt(33.25);
  assert.equal(bands.middle[18], null);
  assert.equal(bands.middle[19], 10.5);
  assert.ok(Math.abs(bands.upper[19] - (10.5 + 2 * deviation)) < 1e-10);
  assert.ok(Math.abs(bands.lower[19] - (10.5 - 2 * deviation)) < 1e-10);
  assert.ok(bands.width[19] > 200);
});

test("calculates ATR14 with true range and Wilder smoothing", () => {
  const rows = Array.from({ length: 16 }, (_, index) => ({
    high: 11 + index,
    low: 9 + index,
    close: 10 + index
  }));
  const atr = ResearchCore.averageTrueRange(rows, 14);
  assert.equal(atr.values[12], null);
  assert.equal(atr.values[13], 2);
  assert.equal(atr.values[15], 2);
  assert.deepEqual(atr.trueRanges.slice(0, 3), [2, 2, 2]);
});

test("interprets governance announcements without pretending the body was read", () => {
  const result = ResearchCore.interpretInformationItem({
    type: "公告",
    title: "公司董事会授权管理办法",
    date: "2026-08-01",
    source: "公告索引"
  });
  assert.equal(result.eventType, "治理制度");
  assert.equal(result.priority, "low");
  assert.equal(result.evidenceScope, "仅公告标题");
  assert.match(result.fact, /当前未读取原文正文/);
  assert.match(result.financialLink, /不应据标题直接/);
  const overlapping = ResearchCore.interpretInformationItem({ type: "公告", title: "公司关联交易管理办法", date: "2026-08-01", source: "公告索引" });
  assert.equal(overlapping.eventType, "治理制度");
  assert.equal(overlapping.priority, "low");
});

test("raises attention for litigation and keeps media information unverified", () => {
  const risk = ResearchCore.interpretInformationItem({ type: "公告", title: "关于重大诉讼进展的公告", date: "2026-07-31", source: "公告索引" });
  assert.equal(risk.eventType, "风险与监管");
  assert.equal(risk.priority, "high");
  assert.ok(risk.questions.some((question) => /预计负债|减值/.test(question)));
  const news = ResearchCore.interpretInformationItem({ type: "新闻", title: "公司举办投资者交流活动", summary: "市场关注后续经营安排", date: "2026-07-31", source: "公开媒体" });
  assert.equal(news.eventType, "媒体信息");
  assert.equal(news.evidenceScope, "媒体标题＋公开摘要");
  assert.ok(news.questions.some((question) => /正式披露/.test(question)));
});

test("matches a media headline to the corresponding official announcement PDF", () => {
  const news = {
    id: "news-1",
    type: "新闻",
    title: "盐湖股份：第九届董事会第二十次（临时）会议决议公告",
    date: "2026-07-31"
  };
  const official = {
    id: "official-1",
    type: "公告",
    title: "青海盐湖工业股份有限公司第九届董事会第二十次(临时)会议决议公告",
    date: "2026-08-01",
    pdfUrl: "https://pdf.example/official.pdf"
  };
  const unrelated = {
    id: "official-2",
    type: "公告",
    title: "青海盐湖工业股份有限公司关于年度分红的公告",
    date: "2026-08-01",
    pdfUrl: "https://pdf.example/unrelated.pdf"
  };
  assert.equal(ResearchCore.matchOfficialInformationItem(news, [unrelated, official])?.id, official.id);
  assert.equal(ResearchCore.matchOfficialInformationItem({ ...news, title: "盐湖股份举办投资者交流会" }, [unrelated]), null);
  assert.equal(ResearchCore.matchOfficialInformationItem(official, [unrelated]), official);
});

test("aggregates daily bars into auditable monthly candles", () => {
  const rows = [
    { date: "2025-01-02", open: 10, high: 12, low: 9, close: 11, volume: 100, ma20: 10.5 },
    { date: "2025-01-31", open: 11, high: 13, low: 10, close: 12, volume: 150, ma20: 11.5 },
    { date: "2025-02-03", open: 12, high: 12.5, low: 8, close: 9, volume: 200, ma20: 11 }
  ];
  const monthly = ResearchCore.aggregateBars(rows, "month");
  assert.equal(monthly.length, 2);
  assert.deepEqual(
    { start: monthly[0].dateStart, end: monthly[0].dateEnd, open: monthly[0].open, high: monthly[0].high, low: monthly[0].low, close: monthly[0].close, volume: monthly[0].volume, ma20: monthly[0].ma20 },
    { start: "2025-01-02", end: "2025-01-31", open: 10, high: 13, low: 9, close: 12, volume: 250, ma20: 11.5 }
  );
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

test("builds an attributable-profit bridge from comparable periods", () => {
  const inputs = makeDeepInputs();
  const bridge = ResearchCore.buildProfitBridge(inputs.fundamentals.records);
  assert.equal(bridge.available, true);
  assert.equal(bridge.currentPeriod, "2026-03-31");
  assert.equal(bridge.comparePeriod, "2025-03-31");
  assert.equal(bridge.actualChange, 18e8);
  assert.ok(bridge.items.some((item) => item.key === "tax"));
  assert.ok(Number.isFinite(bridge.remainder));
});

test("labels automated deep analysis as screening and preserves evidence gaps", () => {
  const inputs = makeDeepInputs();
  const analysis = ResearchCore.buildDeepAnalysis(...Object.values(inputs));
  assert.equal(analysis.reportScope, "结构化穿透筛查（非完整研报）");
  assert.equal(analysis.version, "deep-analysis-v2");
  assert.ok(analysis.evidenceCompleteness >= 70);
  assert.ok(analysis.evidenceGaps.some((item) => item.title.includes("分部价量本")));
  assert.ok(analysis.checklist.some((item) => item.status === "证据不足"));
  assert.equal(analysis.scenarios.available, true);
  assert.equal(analysis.fiveAnswers.length, 5);
  for (const answer of analysis.fiveAnswers) {
    assert.ok(answer.verdict.length >= 20);
    assert.ok(answer.facts.length >= 4);
    assert.ok(answer.calculations.length >= 2);
    assert.ok(answer.judgments.length >= 2);
    assert.ok(answer.alternatives.length >= 1);
    assert.ok(answer.gaps.length >= 1);
    assert.ok(answer.falsification.length >= 1);
    assert.ok(answer.tracking.length >= 1);
  }
  assert.ok(analysis.fiveAnswers[2].calculations.some((item) => item.label === "经营现金流/归母"));
});

test("uses financial-industry evidence instead of industrial cash and inventory rules", () => {
  const inputs = makeDeepInputs();
  inputs.quote = { ...inputs.quote, symbol: "600036.SH", name: "招商银行", industry: "股份制银行", companyType: "bank", pb: 1.1, pe: 7 };
  inputs.fundamentals.records[0] = {
    ...inputs.fundamentals.records[0], netInterestMargin: 1.9, nonPerformingLoan: .94,
    provisionCoverage: 410, capitalAdequacy: 18
  };
  const analysis = ResearchCore.buildDeepAnalysis(...Object.values(inputs));
  assert.ok(analysis.quality.items.some((item) => item.key === "npl"));
  assert.ok(!analysis.quality.items.some((item) => item.key === "ocf"));
  assert.match(analysis.cashUse.verdict, /金融企业/);
  assert.ok(analysis.evidenceGaps.some((item) => item.title.includes("风险资产")));
});

test("does not call a negative-over-negative cash ratio strong", () => {
  const inputs = makeDeepInputs();
  inputs.quote = { ...inputs.quote, name: "亏损公司", pe: null };
  inputs.fundamentals.records[0] = {
    ...inputs.fundamentals.records[0], netProfit: -10e8, deductedNetProfit: -12e8,
    operatingCash: -20e8, freeCashFlowProxy: -24e8
  };
  const analysis = ResearchCore.buildDeepAnalysis(...Object.values(inputs));
  assert.equal(analysis.quality.items.find((item) => item.key === "ocf").value, null);
  assert.match(analysis.quality.verdict, /归母利润为负/);
  assert.match(analysis.oneLineVerdict, /归母亏损/);
});

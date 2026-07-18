const test = require("node:test");
const assert = require("node:assert/strict");

require("../data.js");
const Filings = require("../filings.js");

test("财报发现排除摘要并优先修订版与最新定期报告", () => {
  const items = [
    { id: "a0", type: "公告", title: "2025年年度报告摘要", date: "2026-03-20", url: "summary" },
    { id: "a1", type: "公告", title: "2025年年度报告", date: "2026-03-21", url: "annual-old", pdfUrl: "https://example.com/old.pdf" },
    { id: "a2", type: "公告", title: "2025年年度报告（修订版）", date: "2026-04-01", url: "annual-revised", pdfUrl: "https://example.com/revised.pdf" },
    { id: "q1", type: "公告", title: "2026年第一季度报告", date: "2026-04-28", url: "quarter", pdfUrl: "https://example.com/q1.pdf" },
    { id: "h1", type: "公告", title: "2025年半年度报告", date: "2025-08-28", url: "half", pdfUrl: "https://example.com/half.pdf" },
    { id: "x", type: "新闻", title: "2026年年度报告解读", date: "2026-04-30", url: "news" }
  ];
  const result = Filings.discoverFilings("000792.SZ", items);
  assert.equal(result.candidates.length, 3);
  assert.equal(result.candidates.find((item) => item.reportType === "annual").id, "a2");
  assert.equal(result.candidates.find((item) => item.id === "h1").reportType, "half");
  assert.deepEqual(result.preferred.map((item) => item.id), ["a2", "q1"]);
});

test("PDF文本按页面坐标还原为阅读顺序", () => {
  const lines = Filings.textContentToLines([
    { str: "成本", transform: [1, 0, 0, 1, 90, 700] },
    { str: "营业", transform: [1, 0, 0, 1, 10, 700] },
    { str: "第二行", transform: [1, 0, 0, 1, 10, 680] }
  ]);
  assert.deepEqual(lines, ["营业 成本", "第二行"]);
});

test("逐页提取保留报告期、页码、单位、口径及待复核原因", () => {
  const filing = { id: "r1", symbol: "000792.SZ", title: "2025年年度报告", period: "2025-12-31" };
  const pages = [
    { pageNumber: 35, section: "经营情况讨论", text: "公司主营业务为氯化钾和碳酸锂的开发、生产和销售，主要产品销量增长。" },
    { pageNumber: 166, section: "财务报表附注", text: "合并财务报表 单位：万元 分产品 营业收入 营业成本 毛利率 钾产品 1,000,000 600,000 40%" }
  ];
  const rows = Filings.extractEvidenceFromPages(filing, pages);
  const business = rows.find((item) => item.topic === "businessModel");
  const segment = rows.find((item) => item.topic === "segments");
  assert.equal(business.status, "verified");
  assert.equal(business.sourcePage, 35);
  assert.equal(segment.status, "review");
  assert.equal(segment.unit, "万元");
  assert.equal(segment.scope, "consolidated");
  assert.equal(segment.period, "2025-12-31");
  assert.ok(segment.numericCandidates.includes("1,000,000"));
});

test("摘要被拒绝，完整年报识别报告期", () => {
  assert.throws(() => Filings.inferDocumentMetadata({ title: "2025年年度报告摘要" }, [{ text: "盐湖股份 2025年年度报告摘要" }]), /报告摘要/);
  assert.deepEqual(
    Filings.inferDocumentMetadata({ title: "盐湖股份定期报告" }, [{ text: "盐湖股份 2025年年度报告" }]),
    { year: "2025", reportType: "annual", period: "2025-12-31" }
  );
});

test("只有用户复核且与合并三表勾稽的数字进入量价本计算", () => {
  const base = {
    symbol: "000792.SZ",
    quote: { companyType: "industrial" },
    fundamentals: { records: [{ period: "2025-12-31", revenue: 10_000_000_000, operatingCost: 6_000_000_000 }] },
    analysis: { fiveAnswers: [], bridge: { items: [] }, cashUse: { items: [] }, assetQuality: { metrics: [] } }
  };
  const filing = { id: "r1", title: "2025年年度报告", reportType: "annual", status: "parsed", period: "2025-12-31", pageCount: 220 };
  const number = (id, label, value, unit, page) => ({
    id, reportId: "r1", reportTitle: filing.title, reportPeriod: filing.period, period: filing.period,
    topic: "unitEconomics", label, value, unit, scope: "consolidated", sourcePage: page,
    excerpt: `${label}${value}${unit}`, status: "verified", verification: "user", calculationEligible: true
  });
  const evidence = [
    number("rev", "营业收入", 100, "亿元", 120),
    number("cost", "营业成本", 60, "亿元", 120),
    number("sales", "产品销量", 2, "万吨", 44)
  ];
  const analysis = Filings.buildDeepAnalysisV2(base, evidence, [filing]);
  assert.equal(analysis.hasAnnual, true);
  assert.equal(analysis.calculations.length, 2);
  assert.equal(analysis.calculations.find((item) => item.label === "平均售价 ASP").value, 500000);
  assert.equal(analysis.calculations.find((item) => item.label === "销售端单位成本").value, 300000);
  assert.ok(analysis.calculations.every((item) => item.citations.length >= 2));

  evidence[0] = number("rev-bad", "营业收入", 50, "亿元", 120);
  const rejected = Filings.buildDeepAnalysisV2(base, evidence, [filing]);
  assert.equal(rejected.calculations.some((item) => item.label === "平均售价 ASP"), false);
  assert.match(rejected.rejectedCalculations[0].reason, /差异/);
});

test("金融企业启用专属证据模块", () => {
  const analysis = Filings.buildDeepAnalysisV2({ quote: { companyType: "bank" }, fundamentals: { records: [] }, analysis: { fiveAnswers: [] } }, [], []);
  assert.ok(analysis.modules.some((item) => item.key === "financialIndustry"));
});

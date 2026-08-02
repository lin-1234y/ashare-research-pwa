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
  assert.equal(analysis.fiveAnswers.length, 5);
  assert.ok(analysis.fiveAnswers[0].facts.some((item) => item.source?.includes("p.")));
  assert.ok(analysis.fiveAnswers[0].calculations.some((item) => item.label === "平均售价 ASP"));
  assert.ok(analysis.fiveAnswers[0].citations.length >= 2);
  assert.notEqual(analysis.fiveAnswers[0].answer, evidence[0].excerpt.slice(0, 220));

  evidence[0] = number("rev-bad", "营业收入", 50, "亿元", 120);
  const rejected = Filings.buildDeepAnalysisV2(base, evidence, [filing]);
  assert.equal(rejected.calculations.some((item) => item.label === "平均售价 ASP"), false);
  assert.match(rejected.rejectedCalculations[0].reason, /差异/);
});

test("金融企业启用专属证据模块", () => {
  const analysis = Filings.buildDeepAnalysisV2({ quote: { companyType: "bank" }, fundamentals: { records: [] }, analysis: { fiveAnswers: [] } }, [], []);
  assert.ok(analysis.modules.some((item) => item.key === "financialIndustry"));
});

test("高关注公告深读保留全文页码证据并区分核查结论", () => {
  const item = { id: "notice-1", type: "公告", title: "控股股东及其他关联方资金占用情况的专项说明", date: "2026-03-31", source: "公告索引" };
  const pages = [
    { pageNumber: 1, section: "专项说明", text: "本专项说明核查控股股东及其他关联方。单位：万元 期末余额 0.00 期间最高余额 0.00。" },
    { pageNumber: 2, section: "核查结论", text: "我们认为，公司不存在控股股东及其他关联方非经营性资金占用，未发现违规担保。" }
  ];
  const analysis = Filings.analyzeInformationDocument(item, pages, { eventType: "关联交易" });
  assert.equal(analysis.pageCount, 2);
  assert.equal(analysis.conclusion.tone, "verified");
  assert.ok(analysis.evidence.some((entry) => entry.pageNumber === 2 && entry.topic === "conclusion"));
  assert.ok(analysis.modules.find((module) => module.key === "amounts").citations.length >= 1);
  assert.match(analysis.policy, /页码证据/);
});

test("高关注公告正文出现违规占用时保持风险结论", () => {
  const analysis = Filings.analyzeInformationDocument(
    { id: "notice-2", type: "公告", title: "资金占用专项说明", date: "2026-03-31", source: "公告索引" },
    [{ pageNumber: 1, section: "核查结论", text: "报告期内存在非经营性资金占用，期末余额500万元，尚未完成整改。" }],
    { eventType: "关联交易" }
  );
  assert.equal(analysis.conclusion.tone, "risk");
  assert.ok(analysis.conclusionEvidence.length >= 1);
});

test("制度文件提及风险术语不等于风险已经发生", () => {
  const analysis = Filings.analyzeInformationDocument(
    { id: "policy-1", type: "公告", title: "关联交易管理办法", date: "2026-08-01", source: "公告索引" },
    [{ pageNumber: 1, section: "管理办法", text: "本制度规定审计机构可以发表保留意见，并要求防范违规担保和资金占用。" }],
    { eventType: "治理制度" }
  );
  assert.notEqual(analysis.conclusion.tone, "risk");
});

test("业绩预告按利润区间、驱动和不确定性专属模块深读", () => {
  const analysis = Filings.analyzeInformationDocument(
    { id: "forecast-1", type: "公告", title: "2026年半年度业绩预告", date: "2026-07-03", source: "公告索引" },
    [
      { pageNumber: 1, section: "业绩预告", text: "报告期2026年1月1日至6月30日，预计归属于上市公司股东的净利润为28亿元至32亿元，同比增长40%至60%。" },
      { pageNumber: 2, section: "业绩变动原因", text: "主要原因是产品价格和销量增长，成本下降。本次业绩预告未经审计，最终数据以半年度报告为准。" }
    ],
    { eventType: "业绩与定期报告" }
  );
  assert.equal(analysis.modules.find((module) => module.key === "amounts").title, "利润区间与同比");
  assert.ok(analysis.modules.find((module) => module.key === "terms").citations.length >= 1);
  assert.equal(analysis.conclusion.tone, "verified");
  assert.equal(analysis.engine, Filings.INFORMATION_ANALYSIS_VERSION);
  assert.match(analysis.readerView.verdict, /业绩预告正文已完成规则阅读/);
  assert.equal(analysis.pageTexts.length, 2);
  assert.match(analysis.pageTexts[1].text, /最终数据以半年度报告为准/);
});

test("定期报告使用实际报表阅读模板而不是业绩预告模板", () => {
  const analysis = Filings.analyzeInformationDocument(
    { id: "quarter-1", type: "公告", title: "盐湖股份：2026年第一季度报告", date: "2026-04-30", source: "公告索引" },
    [
      { pageNumber: 1, section: "2026年第一季度报告", text: "青海盐湖工业股份有限公司2026年第一季度报告，报告期内营业收入同比增长，归属于上市公司股东的净利润同比增长。" },
      { pageNumber: 2, section: "主要会计数据", text: "是否需追溯调整或重述以前年度会计数据：是。经营活动产生的现金流量净额同比下降，应收账款和存货发生变化。" }
    ],
    { eventType: "业绩与定期报告" }
  );
  assert.equal(analysis.profile, "periodic");
  assert.equal(analysis.documentCheck.status, "matched");
  assert.equal(analysis.modules.find((module) => module.key === "scope").title, "报告期与会计口径");
  assert.ok(analysis.readerView.facts.some((item) => /追溯调整/.test(item)));
  assert.ok(analysis.readerView.next.some((item) => /经营现金流/.test(item)));
});

test("错误公司的PDF会被阻止成为当前事项的完成解读", () => {
  const analysis = Filings.analyzeInformationDocument(
    { id: "news-keda", type: "新闻", title: "科达制造：公司持有蓝科锂业43.58%股份", date: "2026-07-31", source: "证券日报" },
    [{ pageNumber: 1, section: "季度报告", text: "青海盐湖工业股份有限公司2026年第一季度报告，营业收入和归属于上市公司股东的净利润如下。" }],
    { eventType: "业绩与定期报告" }
  );
  assert.equal(analysis.documentCheck.status, "mismatch");
  assert.match(analysis.documentCheck.reason, /科达制造.*青海盐湖工业股份有限公司/);
  assert.equal(analysis.conclusion.tone, "risk");
  assert.match(analysis.readerView.verdict, /不能作为这条事项的有效正文证据/);
  assert.equal(analysis.modules.find((module) => module.key === "scope").title, "报告期与会计口径");
});

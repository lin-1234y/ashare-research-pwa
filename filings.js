(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const ENGINE_VERSION = "filing-deep-analysis-v2";
  const MAX_FILE_BYTES = 80 * 1024 * 1024;
  const MIN_TEXT_PER_PAGE = 24;
  let pdfjsPromise = null;

  const TOPICS = [
    { key: "businessModel", label: "商业模式与利润池", pattern: /主营业务|主要业务|主要产品|业务模式|利润来源|分部信息/i, direct: true },
    { key: "segments", label: "分部与主营构成", pattern: /分行业|分产品|分地区|主营业务分|营业收入构成|报告分部/i },
    { key: "unitEconomics", label: "产销量与量价本", pattern: /产销量|生产量|销售量|库存量|平均销售价格|单位成本|单位生产成本|产能利用率/i },
    { key: "inventory", label: "存货与跌价准备", pattern: /存货跌价准备|存货分类|存货构成|库存商品|原材料|库龄/i },
    { key: "receivables", label: "应收质量与客户", pattern: /应收账款.*账龄|坏账准备|前五名客户|客户集中度|应收款项融资/i },
    { key: "cashRestrictions", label: "现金归属与受限资金", pattern: /受限.*(?:资金|货币资金)|所有权或使用权受到限制|冻结资金|保证金|定期存款|理财产品|财务公司/i },
    { key: "projects", label: "在建项目与产能状态", pattern: /在建工程|项目进度|试生产|投料试车|正式投产|达产|产能利用率|建设期/i, direct: true },
    { key: "tax", label: "税项与递延税", pattern: /所得税费用|递延所得税|递延税项|税收优惠|可抵扣亏损/i },
    { key: "nonRecurring", label: "减值与非经常项目", pattern: /非经常性损益|资产减值|信用减值|公允价值变动|投资收益|政府补助/i },
    { key: "capitalAllocation", label: "资本配置与股东回报", pattern: /利润分配|现金分红|股份回购|资本性支出|股权激励|募集资金使用/i, direct: true },
    { key: "relatedParties", label: "关联交易与利益归属", pattern: /关联交易|关联方交易|关联方应收|关联方应付|控股股东及其关联方/i, direct: true },
    { key: "audit", label: "审计与内部控制", pattern: /审计意见|关键审计事项|内部控制审计报告|非标准审计意见|持续经营/i, direct: true },
    { key: "risks", label: "风险、担保与诉讼", pattern: /可能面对的风险|重大风险|重大诉讼|对外担保|或有事项|安全生产风险|环保风险/i, direct: true },
    { key: "narrative", label: "管理层叙事", pattern: /降本增效|提质增效|价格上涨|价格下降|销量增长|产能释放|经营计划|核心竞争力/i, direct: true },
    { key: "bankAssets", label: "银行资产质量与资本", pattern: /净息差|不良贷款率|拨备覆盖率|资本充足率|风险加权资产|贷款五级分类/i },
    { key: "brokerCapital", label: "券商业务与净资本", pattern: /净资本|风险覆盖率|资本杠杆率|经纪业务|投资银行业务|自营业务|信用业务/i },
    { key: "insuranceQuality", label: "保险价值与偿付能力", pattern: /新业务价值|综合偿付能力|核心偿付能力|合同服务边际|综合成本率|投资收益率/i }
  ];

  const escapeText = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const hash = (value) => {
    let result = 2166136261;
    for (const char of String(value || "")) { result ^= char.charCodeAt(0); result = Math.imul(result, 16777619); }
    return (result >>> 0).toString(36);
  };
  const reportYear = (value) => String(value || "").match(/20\d{2}/)?.[0] || "";
  const reportType = (title) => /半年度报告/.test(title) ? "half" : /(?:第一|一)季度报告/.test(title) ? "q1" : /(?:第三|三)季度报告/.test(title) ? "q3" : /年度报告/.test(title) ? "annual" : "periodic";
  const statusLabel = (status) => ({ verified: "财报已证实", partial: "部分证实", review: "待人工复核", notDisclosed: "财报未检索到", external: "需要外部数据" }[status] || status);
  const citation = (evidence) => evidence ? `${evidence.reportTitle} p.${evidence.sourcePage}` : "";
  const officialDisclosureUrl = (symbol) => {
    const market = String(symbol || "").split(".")[1];
    if (market === "SH") return "https://www.sse.com.cn/disclosure/listedinfo/regular/";
    if (market === "BJ") return "https://www.bse.cn/disclosure/announcement.html";
    return "https://www.cninfo.com.cn/new/commonUrl?url=disclosure/list/notice";
  };

  function discoverFilings(symbol, informationItems = []) {
    const candidates = informationItems
      .filter((item) => item.type === "公告" && /年度报告|半年度报告|(?:第一|一)季度报告|(?:第三|三)季度报告/.test(item.title || ""))
      .filter((item) => !/摘要|审计报告|工作报告|问询|回复|意见|说明会|取消/.test(item.title || ""))
      .map((item) => {
        const type = reportType(item.title);
        const year = reportYear(item.title) || reportYear(item.date);
        return {
          id: item.id || `filing-${hash(`${symbol}-${item.title}-${item.date}`)}`,
          symbol,
          title: item.title,
          reportType: type,
          period: type === "annual" ? `${year}-12-31` : type === "half" ? `${year}-06-30` : type === "q1" ? `${year}-03-31` : type === "q3" ? `${year}-09-30` : item.date,
          reportDate: item.date,
          version: /修订|更新|更正/.test(item.title) ? "revised" : "original",
          announcementUrl: item.url || "",
          officialUrl: officialDisclosureUrl(symbol),
          automaticUrl: item.pdfUrl || "",
          source: item.source || "公告索引",
          acquisition: "discovered",
          status: "available"
        };
      })
      .sort((a, b) => `${b.period}-${b.version === "revised" ? 1 : 0}`.localeCompare(`${a.period}-${a.version === "revised" ? 1 : 0}`));

    const unique = [];
    const seen = new Set();
    for (const filing of candidates) {
      const key = `${filing.reportType}-${filing.period}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(filing);
    }
    const latestAnnual = unique.find((item) => item.reportType === "annual");
    const latestPeriodic = unique.find((item) => item.reportType !== "annual" && (!latestAnnual || item.period > latestAnnual.period));
    return { symbol, candidates: unique, preferred: [latestAnnual, latestPeriodic].filter(Boolean) };
  }

  function textContentToLines(items) {
    const rows = [];
    for (const item of items || []) {
      const text = escapeText(item.str);
      if (!text) continue;
      const x = Number(item.transform?.[4] || 0), y = Number(item.transform?.[5] || 0);
      let row = rows.find((entry) => Math.abs(entry.y - y) <= 2.2);
      if (!row) { row = { y, items: [] }; rows.push(row); }
      row.items.push({ x, text });
    }
    return rows.sort((a, b) => b.y - a.y).map((row) => row.items.sort((a, b) => a.x - b.x).map((item) => item.text).join(" ").replace(/\s+/g, " ").trim()).filter(Boolean);
  }

  function pageSection(lines) {
    const headings = lines.slice(0, 14).filter((line) => line.length >= 3 && line.length <= 48);
    return headings.find((line) => /管理层讨论|经营情况讨论|财务报告|财务报表附注|公司治理|重要事项|风险因素|主营业务|审计报告|分部信息/.test(line)) || headings[0] || "财报正文";
  }

  function makeExcerpt(text, pattern, maxLength = 300) {
    const match = pattern.exec(text);
    if (!match) return "";
    const start = Math.max(0, match.index - 70), end = Math.min(text.length, match.index + maxLength);
    return escapeText(text.slice(start, end));
  }

  function numericCandidates(text) {
    return [...String(text || "").matchAll(/-?\d[\d,]*(?:\.\d+)?(?:%|亿元|万元|元|万吨|吨|万股|股|倍)?/g)].map((item) => item[0]).slice(0, 14);
  }

  function inferUnit(text) {
    const source = String(text || "");
    return source.match(/单位[：:]\s*(人民币)?\s*(亿元|万元|元|万吨|吨|万股|股|%)/)?.[2]
      || source.match(/\d(?:\.\d+)?\s*(亿元|万元|元|万吨|吨|万股|股|%)/)?.[1]
      || "";
  }

  function inferScope(text) {
    const source = String(text || "");
    if (/母公司(?:财务报表|口径|数据)/.test(source) && !/合并(?:财务报表|口径|数据)/.test(source)) return "parent";
    if (/合并(?:财务报表|口径|数据)|合并资产负债表|合并利润表|合并现金流量表/.test(source)) return "consolidated";
    return "unspecified";
  }

  function extractEvidenceFromPages(filing, pages) {
    const evidence = [];
    const topicCounts = new Map();
    for (const page of pages) {
      const text = page.text || "";
      if (!text || (/目\s*录/.test(text.slice(0, 180)) && (text.match(/……|\.\.\./g) || []).length > 3)) continue;
      for (const topic of TOPICS) {
        if (!topic.pattern.test(text) || (topicCounts.get(topic.key) || 0) >= 3) continue;
        const excerpt = makeExcerpt(text, topic.pattern);
        if (excerpt.length < 28) continue;
        const numbers = numericCandidates(excerpt);
        const isNarrativeFact = Boolean(topic.direct) && excerpt.length >= 32;
        const unit = inferUnit(text);
        const scope = inferScope(`${page.section} ${text.slice(0, 600)} ${excerpt}`);
        const reviewReasons = [];
        if (!isNarrativeFact && !filing.period) reviewReasons.push("报告期不明");
        if (!isNarrativeFact && !unit) reviewReasons.push("单位不明");
        if (!isNarrativeFact && scope === "unspecified") reviewReasons.push("合并/母公司口径不明");
        if (!isNarrativeFact && numbers.length < 2) reviewReasons.push("表格列可能错位");
        const id = `${filing.id}-${topic.key}-${page.pageNumber}-${hash(excerpt)}`;
        evidence.push({
          id,
          symbol: filing.symbol,
          reportId: filing.id,
          reportTitle: filing.title,
          reportPeriod: filing.period || "",
          topic: topic.key,
          label: topic.label,
          kind: isNarrativeFact ? "filingText" : "tableCandidate",
          value: null,
          unit,
          period: filing.period || "",
          scope,
          sourcePage: page.pageNumber,
          section: page.section,
          excerpt,
          numericCandidates: numbers,
          status: isNarrativeFact ? "verified" : "review",
          confidence: isNarrativeFact ? .86 : numbers.length ? .68 : .55,
          calculationEligible: false,
          reviewReasons,
          verification: "automatic",
          extractedAt: new Date().toISOString()
        });
        topicCounts.set(topic.key, (topicCounts.get(topic.key) || 0) + 1);
      }
    }
    return evidence;
  }

  function unitScale(unit) {
    return ({ 亿元: 1e8, 万元: 1e4, 元: 1, 万吨: 1e4, 吨: 1, 万股: 1e4, 股: 1 }[unit] || null);
  }

  function classifyConfirmedNumber(item) {
    const label = `${item.label || ""} ${item.userNote || ""}`;
    if (/期初.*(?:产成品|库存商品).*(?:成本|金额|账面)|(?:产成品|库存商品).*期初.*(?:成本|金额|账面)/.test(label)) return "openingInventoryCost";
    if (/期末.*(?:产成品|库存商品).*(?:成本|金额|账面)|(?:产成品|库存商品).*期末.*(?:成本|金额|账面)/.test(label)) return "closingInventoryCost";
    if (/营业成本|销售成本|主营业务成本/.test(label)) return "operatingCost";
    if (/营业收入|主营业务收入|销售收入/.test(label)) return "revenue";
    if (/生产量|产量/.test(label)) return "productionVolume";
    if (/销售量|销量/.test(label)) return "salesVolume";
    if (/库存量/.test(label)) return "closingInventoryVolume";
    return "";
  }

  function buildConfirmedCalculations(evidence, research) {
    const eligible = evidence.filter((item) => item.verification === "user" && item.calculationEligible && Number.isFinite(Number(item.value)));
    const groups = new Map();
    const rejected = [];
    for (const item of eligible) {
      const metric = classifyConfirmedNumber(item);
      if (!metric) continue;
      const period = item.period || item.reportPeriod;
      const record = (research?.fundamentals?.records || []).find((entry) => entry.period === period);
      const normalizedValue = Number(item.value) * unitScale(item.unit);
      const structuredValue = metric === "revenue" ? record?.revenue : metric === "operatingCost" ? record?.operatingCost : null;
      const needsTieOut = metric === "revenue" || metric === "operatingCost";
      const tieOutDifference = needsTieOut && Number.isFinite(structuredValue) && structuredValue !== 0 ? Math.abs(normalizedValue - structuredValue) / Math.abs(structuredValue) : null;
      const reconciled = !needsTieOut || (item.scope === "consolidated" && tieOutDifference != null && tieOutDifference <= .02);
      if (!reconciled) {
        rejected.push({ evidenceId: item.id, label: item.label, reason: item.scope !== "consolidated" ? "结构化三表为合并口径，当前证据口径无法勾稽" : tieOutDifference == null ? "结构化三表缺同报告期总量" : `与结构化总量差异 ${(tieOutDifference * 100).toFixed(1)}%，超过2%阈值` });
        continue;
      }
      const key = `${item.period || item.reportPeriod}|${item.scope}`;
      if (!groups.has(key)) groups.set(key, {});
      groups.get(key)[metric] = { ...item, normalizedValue, reconciliation: needsTieOut ? "tiedToStructuredStatements" : "pageEvidenceOnly" };
    }
    const calculations = [];
    const add = (label, value, unit, formula, inputs, period, scope) => calculations.push({
      label, value, unit, formula, period, scope, status: "verified",
      evidenceIds: inputs.map((item) => item.id),
      citations: inputs.map(citation)
    });
    for (const [key, values] of groups) {
      const [period, scope] = key.split("|");
      if (values.revenue && values.salesVolume && values.salesVolume.normalizedValue) add("平均售价 ASP", values.revenue.normalizedValue / values.salesVolume.normalizedValue, "元/吨", "已复核营业收入÷已复核销量", [values.revenue, values.salesVolume], period, scope);
      if (values.operatingCost && values.salesVolume && values.salesVolume.normalizedValue) add("销售端单位成本", values.operatingCost.normalizedValue / values.salesVolume.normalizedValue, "元/吨", "已复核营业成本÷已复核销量", [values.operatingCost, values.salesVolume], period, scope);
      if (values.operatingCost && values.openingInventoryCost && values.closingInventoryCost && values.productionVolume?.normalizedValue) {
        add("库存调整生产成本代理", (values.operatingCost.normalizedValue + values.closingInventoryCost.normalizedValue - values.openingInventoryCost.normalizedValue) / values.productionVolume.normalizedValue, "元/吨", "(营业成本＋期末产成品库存成本－期初产成品库存成本)÷产量", [values.operatingCost, values.closingInventoryCost, values.openingInventoryCost, values.productionVolume], period, scope);
      }
    }
    return { calculations, rejected };
  }

  function inferDocumentMetadata(filing, pages) {
    const opening = pages.slice(0, 8).map((page) => page.text).join(" ");
    if (/年度报告摘要|半年度报告摘要/.test(opening)) throw new Error("检测到报告摘要，请选择年度报告全文或半年度报告全文");
    const year = opening.match(/(20\d{2})\s*年(?:年度|半年度|(?:第一|一)季度|(?:第三|三)季度)报告/)?.[1] || reportYear(filing.title) || reportYear(filing.reportDate);
    const detectedType = /半年度报告/.test(opening) ? "half" : /(?:第一|一)季度报告/.test(opening) ? "q1" : /(?:第三|三)季度报告/.test(opening) ? "q3" : /年度报告/.test(opening) ? "annual" : filing.reportType || "periodic";
    const period = detectedType === "annual" ? `${year}-12-31` : detectedType === "half" ? `${year}-06-30` : detectedType === "q1" ? `${year}-03-31` : detectedType === "q3" ? `${year}-09-30` : filing.period || "";
    return { year, reportType: detectedType, period };
  }

  async function loadPdfJs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import("./vendor/pdfjs/pdf.min.mjs").then((pdfjs) => {
        pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", location.href).href;
        return pdfjs;
      });
    }
    return pdfjsPromise;
  }

  async function storageCheck(bytes) {
    if (!navigator.storage?.estimate) return;
    const estimate = await navigator.storage.estimate();
    if (estimate.quota && estimate.usage != null && estimate.quota - estimate.usage < bytes * 1.5 + 8 * 1024 * 1024) {
      throw new Error("当前设备可用存储空间不足，请先删除旧财报或关闭原文离线保存");
    }
  }

  async function inputBytes(input, filing, signal) {
    if (input instanceof Blob) {
      if (input.size > MAX_FILE_BYTES) throw new Error("财报PDF超过80MB，iPhone端暂不直接解析");
      return { bytes: await input.arrayBuffer(), blob: input, acquisition: "upload", size: input.size };
    }
    const url = String(input || filing.automaticUrl || "");
    if (!/^https:\/\//i.test(url)) throw new Error("没有可自动读取的PDF地址，请选择已下载的财报PDF");
    const response = await fetch(url, { mode: "cors", credentials: "omit", signal });
    if (!response.ok) throw new Error(`PDF读取失败 HTTP ${response.status}`);
    const length = Number(response.headers.get("content-length") || 0);
    if (length > MAX_FILE_BYTES) throw new Error("财报PDF超过80MB，iPhone端暂不直接解析");
    const bytes = await response.arrayBuffer();
    return { bytes, blob: new Blob([bytes], { type: "application/pdf" }), acquisition: "automatic", size: bytes.byteLength };
  }

  async function importFiling(fileOrUrl, filingRef, progressCallback = () => {}, options = {}) {
    const Data = root.ResearchData;
    if (!Data) throw new Error("研究数据库尚未初始化");
    const signal = options.signal;
    const source = await inputBytes(fileOrUrl, filingRef, signal);
    await storageCheck(source.acquisition === "upload" || options.keepBlob ? source.size : Math.min(source.size * .2, 15 * 1024 * 1024));
    if (signal?.aborted) throw new DOMException("已取消财报解析", "AbortError");
    progressCallback({ stage: "loading", current: 0, total: 1, message: `正在加载 ${(source.size / 1024 / 1024).toFixed(1)}MB 财报` });
    const pdfjs = await loadPdfJs();
    const loadingTask = pdfjs.getDocument({
      data: source.bytes,
      cMapUrl: new URL("./vendor/pdfjs/cmaps/", location.href).href,
      cMapPacked: true,
      standardFontDataUrl: new URL("./vendor/pdfjs/standard_fonts/", location.href).href,
      useWorkerFetch: true
    });
    if (signal) signal.addEventListener("abort", () => loadingTask.destroy(), { once: true });
    const pdf = await loadingTask.promise;
    const pages = [];
    let textLength = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      if (signal?.aborted) throw new DOMException("已取消财报解析", "AbortError");
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent({ includeMarkedContent: false, disableNormalization: false });
      const lines = textContentToLines(content.items);
      const text = lines.join("\n");
      textLength += text.length;
      const tableCandidates = lines.filter((line) => (line.match(/-?\d[\d,.]*%?/g) || []).length >= 2 && line.length <= 500).slice(0, 40);
      pages.push({ reportId: filingRef.id, pageNumber, section: pageSection(lines), text, tableCandidates });
      page.cleanup();
      progressCallback({ stage: "extracting", current: pageNumber, total: pdf.numPages, message: `正在解析第 ${pageNumber}/${pdf.numPages} 页` });
    }
    await loadingTask.destroy();
    if (textLength / Math.max(1, pages.length) < MIN_TEXT_PER_PAGE) throw new Error("该PDF几乎没有可复制文字，可能是扫描件；请改用文字版财报");
    const metadata = inferDocumentMetadata(filingRef, pages);
    const contentFingerprint = hash(`${filingRef.symbol}-${metadata.period}-${source.size}-${pages.slice(0, 6).map((page) => page.text.slice(0, 600)).join("|")}`);
    const stableId = source.acquisition === "upload" ? `filing-${contentFingerprint}` : filingRef.id || `filing-${contentFingerprint}`;
    const filing = {
      ...filingRef,
      ...metadata,
      title: filingRef.title || `${metadata.year || ""}年定期报告`,
      id: stableId,
      acquisition: source.acquisition,
      source: source.acquisition === "upload" ? "用户选择的财报原文" : "披露PDF镜像；原文链接保留",
      pageCount: pages.length,
      textLength,
      byteSize: source.size,
      parsedAt: new Date().toISOString(),
      status: "parsed",
      blob: (source.acquisition === "upload" && options.keepBlob !== false) || (source.acquisition === "automatic" && options.keepBlob === true) ? source.blob : null
    };
    pages.forEach((page) => { page.reportId = filing.id; });
    const evidence = extractEvidenceFromPages(filing, pages);
    progressCallback({ stage: "saving", current: pages.length, total: pages.length, message: `正在保存 ${evidence.length} 条逐页证据` });
    const state = await Data.saveFilingBundle(filing.symbol, filing, pages, evidence);
    progressCallback({ stage: "complete", current: pages.length, total: pages.length, message: `完成：${pages.length}页，${evidence.length}条证据` });
    return { filing, pages, evidence, state };
  }

  function evidenceStatus(items, hasAnnual) {
    if (items.some((item) => item.status === "verified")) return "verified";
    if (items.some((item) => item.status === "review")) return "review";
    return hasAnnual ? "notDisclosed" : "partial";
  }

  function buildDeepAnalysisV2(research, evidence = [], filings = []) {
    const hasAnnual = filings.some((item) => item.reportType === "annual" && item.status === "parsed");
    const grouped = new Map(TOPICS.map((topic) => [topic.key, evidence.filter((item) => item.topic === topic.key)]));
    const confirmed = buildConfirmedCalculations(evidence, research);
    const baseAnalysis = research?.analysis || {};
    const moduleDefs = [
      { key: "businessEngine", title: "商业模式与真实利润池", topics: ["businessModel", "segments"], formula: "分部收入、成本、毛利与公司总量勾稽" },
      { key: "grossMargin", title: "毛利与量价本穿透", topics: ["segments", "unitEconomics", "inventory"], formula: "ASP≈收入/销量；销售端单位成本≈成本/销量；库存调整成本需产量与库存数量" },
      { key: "profitDrivers", title: "利润驱动与一次性项目", topics: ["nonRecurring", "tax", "narrative"], formula: "毛利变化－费用变化－减值变化＋非主营变化－税项－少数股东" },
      { key: "cashQuality", title: "现金质量与钱的去向", topics: ["cashRestrictions", "receivables", "capitalAllocation"], formula: "经营现金流－资本开支，并拆分并购、理财、融资、分红与受限资金" },
      { key: "assetQuality", title: "资产质量", topics: ["inventory", "receivables", "projects", "relatedParties"], formula: "应收、存货、减值、在建项目与关联方余额交叉验证" },
      { key: "governance", title: "治理、审计与资本配置", topics: ["audit", "capitalAllocation", "relatedParties", "risks"], formula: "审计意见、内部控制、分红回购、关联交易、担保诉讼" },
      { key: "financialIndustry", title: "金融行业资本与风险资产", topics: ["bankAssets", "brokerCapital", "insuranceQuality"], formula: "按银行、券商或保险专属披露口径，不套用制造业规则", conditional: true }
    ];
    const financial = research?.quote?.companyType && research.quote.companyType !== "industrial";
    const modules = moduleDefs.filter((item) => !item.conditional || financial).map((definition) => {
      const items = definition.topics.flatMap((topic) => grouped.get(topic) || []);
      const moduleCalculations = definition.key === "grossMargin" ? confirmed.calculations : [];
      const status = moduleCalculations.length ? "verified" : evidenceStatus(items, hasAnnual);
      const best = items.find((item) => item.status === "verified") || items[0];
      const verdict = best ? `已在${citation(best)}取得直接证据：${best.excerpt.slice(0, 180)}` : hasAnnual ? "完整年报已经解析，但规则未检索到可靠直接证据；需在证据审核台人工复核或确认公司未披露。" : "尚未导入完整年度报告，当前只能使用结构化三表筛查。";
      const structuredMetrics = definition.key === "profitDrivers"
        ? (baseAnalysis.bridge?.items || []).filter((item) => item.available).map((item) => ({ label: item.label, value: item.value, unit: "元", formula: item.formula, sourceType: "structured" }))
        : definition.key === "cashQuality"
          ? (baseAnalysis.cashUse?.items || []).filter((item) => item.available).map((item) => ({ label: item.label, value: item.value, unit: "元", formula: `${item.category}现金流量表项目`, sourceType: "structured" }))
          : definition.key === "assetQuality"
            ? (baseAnalysis.assetQuality?.metrics || []).filter((item) => item.available).map((item) => ({ label: item.label, value: item.value, unit: item.unit === "currency" ? "元" : item.unit || "", formula: item.formula, sourceType: "structured" }))
            : [];
      return { ...definition, status, statusLabel: statusLabel(status), verdict, evidenceIds: items.map((item) => item.id), citation: citation(best), calculations: moduleCalculations, structuredMetrics: structuredMetrics.slice(0, 8) };
    });
    const module = (key) => modules.find((item) => item.key === key);
    const baseAnswers = research?.analysis?.fiveAnswers || [];
    const answerFrom = (question, moduleKey, fallbackIndex, forcedStatus) => {
      const item = module(moduleKey), evidenceItem = evidence.find((entry) => item?.evidenceIds.includes(entry.id) && entry.status === "verified") || evidence.find((entry) => item?.evidenceIds.includes(entry.id));
      return {
        question,
        status: forcedStatus || item?.status || "partial",
        statusLabel: statusLabel(forcedStatus || item?.status || "partial"),
        answer: evidenceItem ? evidenceItem.excerpt.slice(0, 220) : baseAnswers[fallbackIndex]?.answer || "证据不足",
        evidence: evidenceItem ? citation(evidenceItem) : baseAnswers[fallbackIndex]?.evidence || "结构化三表"
      };
    };
    const fiveAnswers = [
      answerFrom("靠什么赚钱", "businessEngine", 0),
      answerFrom("盈利能否持续", "grossMargin", 1),
      answerFrom("利润是否真实", "cashQuality", 2),
      answerFrom("增长来自哪里", "profitDrivers", 3),
      answerFrom("当前价格是否合理", "profitDrivers", 4, "external")
    ];
    const relevantTopics = TOPICS.filter((topic) => !["bankAssets", "brokerCapital", "insuranceQuality"].includes(topic.key) || financial);
    const coveragePoints = relevantTopics.reduce((sum, topic) => {
      const items = grouped.get(topic.key) || [];
      return sum + (items.some((item) => item.status === "verified") ? 1 : items.length ? .5 : 0);
    }, 0);
    const evidenceCoverage = Math.round(coveragePoints / relevantTopics.length * 100);
    const gaps = relevantTopics.filter((topic) => !(grouped.get(topic.key) || []).length).map((topic) => ({
      topic: topic.key,
      title: topic.label,
      status: hasAnnual ? "notDisclosed" : "partial",
      reason: hasAnnual ? "完整财报已解析，但自动规则未找到直接证据；可能未披露或需人工定位。" : "尚未导入完整年度报告。",
      route: hasAnnual ? "在证据审核台检索原文；确认后标为用户复核。" : "点击深读财报或选择官方PDF。"
    }));
    gaps.push(
      { topic: "industry", title: "行业供需与同行成本曲线", status: "external", reason: "公司财报不能单独证明全行业供需、商品价格和同行成本位置。", route: "监管、行业协会、商品价格和可比公司原始披露。" },
      { topic: "valuation", title: "同行估值与市场隐含预期", status: "external", reason: "财报能够证明盈利与资产，不能单独证明市场定价是否合理。", route: "统一口径的同行估值、历史区间和正常化盈利模型。" }
    );
    const narrativeChecks = (grouped.get("narrative") || []).slice(0, 5).map((item) => {
      const needsUnit = /降本|提质增效|价格|销量|产能/.test(item.excerpt);
      const support = needsUnit ? (grouped.get("unitEconomics") || []).some((entry) => entry.status === "verified") : true;
      return { claim: item.excerpt.slice(0, 160), status: support ? "supported" : "partlySupported", evidenceId: item.id, verdict: support ? "管理层表述与已确认经营证据可以相互核对。" : "已找到管理层表述，但缺少已确认量价本证据，不能直接采信。" };
    });
    const riskMap = [
      { horizon: "近期", risk: (grouped.get("risks") || [])[0]?.excerpt?.slice(0, 180) || "跟踪产品价格、回款、库存和季度毛利变化", source: (grouped.get("risks") || [])[0] ? citation((grouped.get("risks") || [])[0]) : "规则引擎" },
      { horizon: "中期", risk: (grouped.get("projects") || [])[0]?.excerpt?.slice(0, 180) || "跟踪在建项目从投产到利用率、单位成本与现金回收", source: (grouped.get("projects") || [])[0] ? citation((grouped.get("projects") || [])[0]) : "规则引擎" },
      { horizon: "结构性", risk: (grouped.get("audit") || [])[0]?.excerpt?.slice(0, 180) || "跟踪治理、审计、关联交易和资本配置的一致性", source: (grouped.get("audit") || [])[0] ? citation((grouped.get("audit") || [])[0]) : "规则引擎" }
    ];
    return {
      version: ENGINE_VERSION,
      calculatedAt: new Date().toISOString(),
      reportScope: hasAnnual ? "完整财报逐页证据＋结构化三表" : "结构化三表＋已导入定期报告",
      hasAnnual,
      evidenceCoverage,
      filingCount: filings.length,
      pageCount: filings.reduce((sum, item) => sum + Number(item.pageCount || 0), 0),
      evidenceCount: evidence.length,
      verifiedCount: evidence.filter((item) => item.status === "verified").length,
      reviewCount: evidence.filter((item) => item.status === "review").length,
      calculations: confirmed.calculations,
      rejectedCalculations: confirmed.rejected,
      calculationPolicy: "只有用户复核、报告期/单位/口径完整，且收入与成本同结构化合并三表差异不超过2%的数值才进入计算。",
      fiveAnswers,
      modules,
      narrativeChecks,
      riskMap,
      gaps,
      tags: [hasAnnual ? "完整财报已读" : "财报待补", evidenceCoverage >= 60 ? "证据覆盖较高" : "证据待复核", financial ? "金融行业模板" : "量价本待勾稽"],
      source: filings.map((item) => ({ reportId: item.id, title: item.title, period: item.period, source: item.source, pageCount: item.pageCount }))
    };
  }

  async function rebuildAnalysis(research) {
    const Data = root.ResearchData;
    const state = await Data.getFilingState(research.symbol);
    const analysis = buildDeepAnalysisV2(research, state.evidence, state.filings);
    await Data.saveFilingAnalysis(research.symbol, analysis);
    return { ...state, analysis };
  }

  async function verifyEvidence(symbol, evidenceId, correction, research) {
    await root.ResearchData.verifyFilingEvidence(symbol, evidenceId, correction);
    return rebuildAnalysis(research);
  }

  async function deleteFiling(symbol, filingId, research) {
    await root.ResearchData.deleteFiling(symbol, filingId);
    return rebuildAnalysis(research);
  }

  async function renderFilingPage(symbol, filingId, pageNumber, canvas) {
    const state = await root.ResearchData.getFilingState(symbol);
    const filing = state.filings.find((item) => item.id === filingId);
    if (!filing) throw new Error("财报已被删除");
    const source = filing.blob || filing.automaticUrl;
    if (!source) throw new Error("当前只保存了逐页文字；联网打开公告原文或重新选择PDF可查看页面图像");
    const pdfjs = await loadPdfJs();
    const loadingTask = pdfjs.getDocument(filing.blob ? { data: await filing.blob.arrayBuffer() } : { url: source });
    const pdf = await loadingTask.promise;
    const page = await pdf.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const available = Math.min(760, canvas.parentElement?.clientWidth || 360);
    const viewport = page.getViewport({ scale: Math.max(.6, available / base.width) });
    canvas.width = Math.ceil(viewport.width * devicePixelRatio);
    canvas.height = Math.ceil(viewport.height * devicePixelRatio);
    canvas.style.width = `${Math.ceil(viewport.width)}px`;
    canvas.style.height = `${Math.ceil(viewport.height)}px`;
    const context = canvas.getContext("2d");
    await page.render({ canvasContext: context, viewport, transform: [devicePixelRatio, 0, 0, devicePixelRatio, 0, 0] }).promise;
    await loadingTask.destroy();
  }

  root.ResearchFilings = {
    ENGINE_VERSION,
    TOPICS,
    discoverFilings,
    textContentToLines,
    extractEvidenceFromPages,
    inferDocumentMetadata,
    importFiling,
    buildDeepAnalysisV2,
    rebuildAnalysis,
    verifyEvidence,
    deleteFiling,
    renderFilingPage,
    statusLabel
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.ResearchFilings;
})();

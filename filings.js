(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const ENGINE_VERSION = "filing-deep-analysis-v3";
  const INFORMATION_ANALYSIS_VERSION = "information-document-analysis-v3";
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
    const headings = lines.slice(0, 18).filter((line) => line.length >= 3 && line.length <= 56);
    const meaningful = headings.filter((line) => !/证券代码|证券简称|公告编号|股票代码|公司代码|统一社会信用代码/.test(line));
    return meaningful.find((line) => /管理层讨论|经营情况讨论|财务报告|财务报表附注|公司治理|重要事项|风险因素|主营业务|审计报告|分部信息|业绩预告|业绩快报|季度报告|半年度报告|年度报告/.test(line)) || meaningful[0] || "公告正文";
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

  async function readPdfPages(fileOrUrl, documentRef = {}, progressCallback = () => {}, options = {}) {
    const signal = options.signal;
    const source = await inputBytes(fileOrUrl, documentRef, signal);
    if (options.checkStorage) await storageCheck(source.acquisition === "upload" || options.keepBlob ? source.size : Math.min(source.size * .2, 15 * 1024 * 1024));
    if (signal?.aborted) throw new DOMException("已取消PDF解析", "AbortError");
    progressCallback({ stage: "loading", current: 0, total: 1, message: `正在加载 ${(source.size / 1024 / 1024).toFixed(1)}MB PDF` });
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
      if (signal?.aborted) throw new DOMException("已取消PDF解析", "AbortError");
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent({ includeMarkedContent: false, disableNormalization: false });
      const lines = textContentToLines(content.items);
      const text = lines.join("\n");
      textLength += text.length;
      const tableCandidates = lines.filter((line) => (line.match(/-?\d[\d,.]*%?/g) || []).length >= 2 && line.length <= 500).slice(0, 40);
      pages.push({ reportId: documentRef.id || "temporary-document", pageNumber, section: pageSection(lines), text, tableCandidates });
      page.cleanup();
      progressCallback({ stage: "extracting", current: pageNumber, total: pdf.numPages, message: `正在解析第 ${pageNumber}/${pdf.numPages} 页` });
    }
    await loadingTask.destroy();
    if (textLength / Math.max(1, pages.length) < MIN_TEXT_PER_PAGE) throw new Error("该PDF几乎没有可复制文字，可能是扫描件；请改用文字版PDF");
    return { source, pages, textLength, metadata: inferDocumentMetadata(documentRef, pages) };
  }

  async function importFiling(fileOrUrl, filingRef, progressCallback = () => {}, options = {}) {
    const Data = root.ResearchData;
    if (!Data) throw new Error("研究数据库尚未初始化");
    const { source, pages, textLength, metadata } = await readPdfPages(fileOrUrl, filingRef, progressCallback, { ...options, checkStorage: true });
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

  function compactDocumentText(value, limit = 180) {
    const text = String(value || "")
      .replace(/[\uF000-\uF8FF]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return text.length > limit ? `${text.slice(0, limit).replace(/[，、；：\s]+$/g, "")}…` : text;
  }

  function detectInformationDocument(item, fullText) {
    const title = String(item?.title || "");
    const sample = fullText.slice(0, 16000);
    const detectedCompany = sample.match(/([\u3400-\u9fff]{2,32}(?:股份有限公司|有限责任公司))/)?.[1] || "";
    const expectedEntity = title.match(/^([^:：]{2,16})[:：]/)?.[1]?.replace(/股份有限公司|有限公司/g, "").trim() || "";
    const requestedType = /业绩预告/.test(title) ? "forecast"
      : /业绩快报/.test(title) ? "express"
        : /年度报告|半年度报告|季度报告|一季报|三季报/.test(title) ? "periodic" : "unknown";
    const detectedType = /业绩预告/.test(sample) ? "forecast"
      : /业绩快报/.test(sample) ? "express"
        : /(?:第一|第三|一|三)季度报告|半年度报告|年度报告/.test(sample) ? "periodic" : "unknown";
    const entityToken = expectedEntity.replace(/股份$|集团$|控股$/g, "");
    const entityMismatch = Boolean(entityToken && detectedCompany && !detectedCompany.includes(entityToken) && !sample.slice(0, 3000).includes(entityToken));
    const typeMismatch = requestedType !== "unknown" && detectedType !== "unknown" && requestedType !== detectedType;
    const status = entityMismatch || typeMismatch ? "mismatch" : detectedCompany || detectedType !== "unknown" ? "matched" : "review";
    const typeLabels = { forecast: "业绩预告", express: "业绩快报", periodic: "定期报告", unknown: "文档类型待确认" };
    const reasons = [];
    if (entityMismatch) reasons.push(`当前事项主体“${expectedEntity}”与PDF识别主体“${detectedCompany}”不一致`);
    if (typeMismatch) reasons.push(`当前事项需要${typeLabels[requestedType]}，但PDF识别为${typeLabels[detectedType]}`);
    if (!reasons.length && status === "matched") reasons.push(`PDF识别为${detectedCompany || "当前公司"}的${typeLabels[detectedType]}`);
    if (!reasons.length) reasons.push("未能从PDF首页可靠识别公司或报告类型，需要人工确认");
    return { status, expectedEntity, detectedCompany, requestedType, detectedType, label: status === "mismatch" ? "文档不匹配" : status === "matched" ? "文档已识别" : "文档待确认", reason: reasons.join("；") };
  }

  function moduleReaderVerdict(topic, citations, fullText, profile) {
    if (!citations.length) return `${topic.label}未在PDF文字层中可靠定位，暂不据此下结论。`;
    const signals = ["价格", "销量", "成本", "毛利", "费用", "减值", "投资收益", "政府补助", "税", "经营现金流", "应收", "存货"]
      .filter((keyword) => fullText.includes(keyword));
    if (topic.key === "scope") return profile === "periodic"
      ? "已识别报告期和报表口径；如存在追溯调整，所有同比必须使用调整后的上年同期数。"
      : "已识别预测期间和归母利润口径；预告数字未经正式报告确认前只能视为区间信息。";
    if (topic.key === "amounts") return `已定位核心财务数字和同比候选，但PDF表格文字可能错位，必须连同表头、单位和上年同期口径核对。`;
    if (topic.key === "terms") return signals.length
      ? `正文涉及${signals.slice(0, 6).join("、")}等驱动；这些是待验证的因果线索，不能只凭管理层表述认定为可持续改善。`
      : "已定位业绩变化说明，但尚未取得足够的量、价、成本拆分来判断持续性。";
    if (topic.key === "cash") return "已定位经营现金流和营运资金线索；需要把经营现金流与归母净利润、应收和存货变化交叉核对。";
    if (topic.key === "balance") return "已定位资产负债与营运资金线索；重点检查货币资金可用性、应收、存货、在建工程及有息负债。";
    if (topic.key === "accounting") return "已定位扣非、减值、投资收益或税项线索；必须把经营性利润与一次性、非现金项目分开。";
    if (topic.key === "risk") return "已定位风险或不确定性段落；需要区分通用风险措辞与已经发生、可量化的风险事实。";
    return `${topic.guidance}已定位 ${citations.length} 处页码证据，原文默认折叠供复核。`;
  }

  function buildInformationReaderView(profile, documentCheck, modules, fullText) {
    const found = modules.filter((module) => module.status === "found");
    const driverSignals = ["价格", "销量", "成本", "毛利", "费用", "减值", "投资收益", "政府补助", "税"]
      .filter((keyword) => fullText.includes(keyword));
    if (documentCheck.status === "mismatch") return {
      verdict: "当前PDF不能作为这条事项的有效正文证据。",
      facts: [documentCheck.reason],
      judgments: ["解析器已停止把该PDF内容包装成当前事项的完成结论。"],
      risks: ["继续使用错配文档会造成公司主体、报告期或文档类型混淆。"],
      next: ["重新选择与当前事项标题、公司主体和报告类型一致的官方PDF。"]
    };
    const profileLabel = profile === "periodic" ? "定期报告" : profile === "forecast" ? "业绩预告" : "公告正文";
    const facts = [documentCheck.reason, `已覆盖 ${found.length}/${modules.length} 个核查模块。`];
    if (/追溯调整|追溯重述/.test(fullText)) facts.push("报告含追溯调整或重述提示，同比分析必须采用调整后口径。");
    if (/未经审计/.test(fullText)) facts.push("正文明确提示数据未经审计，最终数以正式报告为准。");
    const judgments = [];
    if (driverSignals.length) judgments.push(`正文提到${driverSignals.slice(0, 6).join("、")}；当前只能确认这些驱动被披露，持续性仍需量价本和现金流验证。`);
    if (profile === "periodic") judgments.push("阅读重点应从利润增减继续穿透至经营现金流、营运资金、一次性项目和资产质量。 ");
    if (!judgments.length) judgments.push("正文尚未给出足够的可量化因果拆分，不能把标题方向直接视为盈利趋势。 ");
    const risks = [];
    if (/减值/.test(fullText)) risks.push("存在减值相关披露，需要确认金额、科目及是否具有重复性。");
    if (/经营活动产生的现金流量净额/.test(fullText)) risks.push("利润必须与经营现金流交叉验证，单看净利润同比不足以判断质量。");
    if (!risks.length) risks.push("PDF文字层只能定位线索，表格错位、单位和否定词语境仍需页码复核。");
    const next = profile === "periodic"
      ? ["核对营收、归母净利润、扣非净利润与经营现金流同比。", "比较应收和存货增速是否高于收入。", "拆分减值、投资收益、政府补助和税项对利润的贡献。"]
      : ["核对归母与扣非利润区间及上年同期基数。", "验证价格、销量、成本和一次性项目各自贡献。", "等待正式报告检查预告兑现及经营现金流。"];
    return { verdict: `${profileLabel}正文已完成规则阅读；先看结论，再按需展开页码证据。`, facts, judgments, risks, next };
  }

  function analyzeInformationDocument(item, pages, baseInterpretation = {}) {
    const eventType = baseInterpretation.eventType || "高关注事项";
    const fullText = pages.map((page) => page.text || "").join("\n");
    const documentCheck = detectInformationDocument(item, fullText);
    const profile = documentCheck.detectedType === "periodic" ? "periodic"
      : documentCheck.detectedType === "forecast" || (eventType === "业绩与定期报告" && documentCheck.detectedType === "unknown") ? "forecast" : "generic";
    let topicDefs = [
      { key: "scope", label: "事项范围与核查对象", pattern: /专项说明|专项报告|核查范围|关联方|控股股东|实际控制人|财务公司|交易对方/i, guidance: "确认事项覆盖的主体、关联关系、报告期和核查边界。" },
      { key: "amounts", label: "金额、余额与比例", pattern: /期末余额|最高余额|发生额|存款余额|贷款余额|授信额度|占用余额|交易金额|单位[：:]/i, guidance: "核对期初、期间最高和期末余额，区分发生额与余额，并确认单位。" },
      { key: "terms", label: "定价、利率与期限", pattern: /利率|定价|公允|市场化|期限|结算|协议约定/i, guidance: "核对利率、定价基准、期限及是否与独立第三方条件可比。" },
      { key: "approval", label: "审批程序与合规", pattern: /董事会|股东大会|审议通过|批准|授权|独立董事|审计委员会/i, guidance: "核对董事会、股东大会、独立董事或审计委员会的审批与回避程序。" },
      { key: "accounting", label: "会计与财务影响", pattern: /利息收入|利息支出|会计处理|减值|预计负债|金融资产|现金流|净利润|资产负债/i, guidance: "判断事项进入资产负债表、利润表或现金流量表的具体路径。" },
      { key: "conclusion", label: "审计或核查结论", pattern: /我们认为|会计师认为|核查结论|审核结论|未发现|不存在|无保留意见|保留意见|无法表示意见|否定意见/i, guidance: "以审计机构或核查方的明确结论为准，并检查是否存在保留范围。" },
      { key: "risk", label: "风险与异常事项", pattern: /非经营性资金占用|违规担保|逾期|违约|冻结|损害.*利益|整改|重大风险/i, guidance: "检查违规占用、担保、逾期、冻结和整改事项是否真实存在及是否已解除。" }
    ];
    if (profile === "forecast") topicDefs = [
      { key: "scope", label: "预测期间与口径", pattern: /业绩预告|报告期|预计|归属于上市公司股东/i, guidance: "确认预测覆盖期间、归母/扣非口径以及是否经过审计。" },
      { key: "amounts", label: "利润区间与同比", pattern: /净利润|扣除非经常性损益|同比(?:增长|下降)|上年同期|万元|亿元/i, guidance: "提取归母和扣非利润上下限、上年同期基数与同比变动区间。" },
      { key: "terms", label: "业绩变化驱动", pattern: /主要原因|价格|销量|成本|毛利|费用|减值|投资收益|政府补助/i, guidance: "拆分价格、销量、成本、费用、减值和一次性项目，判断主营驱动还是非经常驱动。" },
      { key: "approval", label: "编制基础与责任声明", pattern: /董事会|保证.*真实|初步测算|未经审计|审计机构/i, guidance: "确认数据由谁测算、是否审计以及公司对真实性和完整性的责任声明。" },
      { key: "accounting", label: "扣非与一次性项目", pattern: /扣非|非经常性损益|公允价值|投资收益|减值|税/i, guidance: "核对扣非差异、投资收益、公允价值、减值和税项对利润区间的贡献。" },
      { key: "conclusion", label: "公司预测结论", pattern: /预计.{0,60}(?:盈利|亏损|净利润)|扭亏为盈|同向上升|同向下降/i, guidance: "以公告中的利润区间和变动方向作为预测结论，不把区间中值当最终业绩。" },
      { key: "risk", label: "预测不确定性", pattern: /不确定|最终.*审计|可能.*差异|风险提示|尚未完成/i, guidance: "检查最终报告可能与预告偏离的原因、审计调整和未决事项。" }
    ];
    if (profile === "periodic") topicDefs = [
      { key: "scope", label: "报告期与会计口径", pattern: /季度报告|半年度报告|年度报告|报告期|追溯调整|追溯重述/i, guidance: "确认报告期、合并口径以及上年同期是否追溯调整。" },
      { key: "amounts", label: "营收与利润结果", pattern: /营业收入|营业总收入|归属于上市公司股东的净利润|扣除非经常性损益|同比/i, guidance: "核对营收、归母和扣非利润及其同比方向。" },
      { key: "terms", label: "利润驱动与持续性", pattern: /价格|销量|产量|成本|毛利|费用|主要原因|业绩变动/i, guidance: "拆分价格、销量、结构、成本和费用驱动。" },
      { key: "cash", label: "现金流与利润质量", pattern: /经营活动产生的现金流量净额|销售商品.*收到的现金|购买商品.*支付的现金|现金流量/i, guidance: "比较经营现金流与净利润并检查营运资金影响。" },
      { key: "balance", label: "资产负债与营运资金", pattern: /货币资金|应收账款|存货|在建工程|短期借款|长期借款|资产负债率/i, guidance: "检查现金可用性、应收存货、资本开支与债务压力。" },
      { key: "accounting", label: "扣非、减值与税项", pattern: /非经常性损益|减值|投资收益|公允价值|政府补助|所得税|递延所得税/i, guidance: "分开经营性利润、一次性项目、非现金损益和税项。" },
      { key: "risk", label: "风险与下一期验证", pattern: /风险|不确定|重大变化|受限|诉讼|担保|关联交易|持续经营/i, guidance: "识别已发生风险、通用风险措辞和下一报告期验证项。" }
    ];
    const evidence = [];
    for (const topic of topicDefs) {
      for (const page of pages) {
        if (evidence.filter((entry) => entry.topic === topic.key).length >= 3 || !topic.pattern.test(page.text || "")) continue;
        const excerpt = makeExcerpt(page.text || "", topic.pattern, 430);
        if (excerpt.length < 24) continue;
        evidence.push({
          id: `${item.id || hash(item.title)}-${topic.key}-${page.pageNumber}-${hash(excerpt)}`,
          topic: topic.key,
          label: topic.label,
          pageNumber: page.pageNumber,
          section: page.section,
          excerpt,
          numericCandidates: numericCandidates(excerpt),
          confidence: .82
        });
      }
    }
    const hasAffirmativeRisk = (pattern) => [...fullText.matchAll(new RegExp(pattern.source, "g"))].some((match) => !/(?:不存在|未发现|未发生|不涉及|[不未无])\s*$/.test(fullText.slice(Math.max(0, match.index - 10), match.index)));
    const adverseOpinion = /(?:出具|发表|形成|审计意见为).{0,6}保留意见|非无保留意见|无法表示意见|否定意见/.test(fullText);
    const explicitOccupation = hasAffirmativeRisk(/存在.{0,16}非经营性资金占用/);
    const explicitGuarantee = hasAffirmativeRisk(/存在.{0,16}违规担保|存在.{0,16}逾期未偿还|尚未完成整改/);
    const policyDocument = baseInterpretation.eventType === "治理制度" || /管理办法|管理规定|议事规则|工作细则|公司章程/.test(item.title || "");
    const adverse = !policyDocument && (adverseOpinion || explicitOccupation || explicitGuarantee);
    const reassuring = /不存在.{0,35}(?:非经营性资金占用|违规担保)|未发现.{0,45}(?:资金占用|重大异常|违规)|无保留意见/.test(fullText);
    const conclusionEvidence = evidence.filter((entry) => entry.topic === "conclusion" || entry.topic === "risk");
    let conclusion = adverse
      ? { tone: "risk", label: "正文出现重大风险表述", text: "PDF文字层检索到保留/否定意见、违规占用、违规担保或逾期等关键词，必须逐页核对事实、金额和整改状态。" }
      : reassuring
        ? { tone: "verified", label: "正文含否定性核查结论", text: "PDF文字层检索到“不存在”“未发现”或“无保留意见”等表述；该结论需与对应页表格、核查范围和报告期共同阅读。" }
        : conclusionEvidence.length
          ? { tone: "verified", label: "正文关键结论已定位", text: `已定位 ${conclusionEvidence.length} 处结论或风险段落；应结合对应页的金额、口径和限制条件形成最终判断。` }
          : { tone: "review", label: "正文已读取，结论待复核", text: "已完成全文文字检索，但没有识别出足够明确的审计或核查结论，不能自动判定风险已消除。" };
    if (documentCheck.status === "mismatch") conclusion = { tone: "risk", label: "文档与当前事项不匹配", text: `${documentCheck.reason}。该PDF不能作为当前事项的完成解读，必须更换正确的官方原文。` };
    else if (profile === "periodic") conclusion = { tone: "verified", label: "定期报告阅读版已生成", text: "已按报告口径、营收利润、驱动、现金流、资产负债、一次性项目和风险七个维度整理；表格候选数值仍须结合表头与结构化三表勾稽。" };
    else if (profile === "forecast") conclusion = { tone: "verified", label: "业绩预告阅读版已生成", text: "已按预测口径、利润区间、变化驱动、编制基础、一次性项目和不确定性整理；预告不等于最终审计结果。" };
    const modules = topicDefs.map((topic) => {
      const citations = evidence.filter((entry) => entry.topic === topic.key);
      return { key: topic.key, title: topic.label, status: citations.length ? "found" : "missing", verdict: moduleReaderVerdict(topic, citations, fullText, profile), citations };
    });
    const readerView = buildInformationReaderView(profile, documentCheck, modules, fullText);
    const numericCount = new Set(evidence.flatMap((entry) => entry.numericCandidates)).size;
    return {
      engine: INFORMATION_ANALYSIS_VERSION,
      itemId: item.id || hash(`${item.title}-${item.date}`),
      title: item.title,
      type: item.type,
      source: item.source,
      reportDate: item.date,
      analyzedAt: new Date().toISOString(),
      pageCount: pages.length,
      textLength: fullText.length,
      evidenceScope: "公告PDF全文文字层",
      baseEventType: eventType,
      profile,
      documentCheck,
      readerView,
      conclusion,
      summary: [
        { label: "PDF页数", value: `${pages.length}页` },
        { label: "正文字符", value: fullText.length.toLocaleString("zh-CN") },
        { label: "页码证据", value: `${evidence.length}条` },
        { label: "数值候选", value: `${numericCount}项` }
      ],
      modules,
      evidence,
      pageTexts: pages.map((page) => ({ pageNumber: page.pageNumber, section: page.section, text: String(page.text || "") })),
      conclusionEvidence,
      gaps: modules.filter((module) => module.status === "missing").map((module) => `${module.title}：PDF文字层未定位到明确证据，需人工阅读原页或附件。`),
      policy: "所有自动结论均来自PDF文字层关键词与页码证据；表格错位、单位不明或否定词语境仍需人工复核。"
    };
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
    const asList = (value) => Array.isArray(value) ? value.filter(Boolean) : value ? [value] : [];
    const uniqueText = (items) => {
      const seen = new Set();
      return items.filter((item) => {
        const text = typeof item === "string" ? item : JSON.stringify(item);
        if (!text || seen.has(text)) return false;
        seen.add(text);
        return true;
      });
    };
    const formatMetric = (entry) => {
      if (entry?.value == null) return "待复核";
      if (typeof entry.value !== "number") return String(entry.value);
      if (entry.unit === "元") return `${(entry.value / 1e8).toFixed(Math.abs(entry.value) >= 1e10 ? 1 : 2)}亿元`;
      return `${Number(entry.value).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}${entry.unit || ""}`;
    };
    const answerFrom = (question, moduleKeys, fallbackIndex, forcedStatus) => {
      const base = baseAnswers[fallbackIndex] || {};
      const selectedModules = asList(moduleKeys).map(module).filter(Boolean);
      const evidenceIds = new Set(selectedModules.flatMap((item) => item.evidenceIds || []));
      const selectedEvidence = evidence
        .filter((entry) => evidenceIds.has(entry.id))
        .sort((a, b) => Number(b.status === "verified") - Number(a.status === "verified") || Number(b.confidence || 0) - Number(a.confidence || 0));
      const verified = selectedEvidence.filter((item) => item.status === "verified");
      const bestStatus = forcedStatus || (verified.length >= 2 ? "partial" : selectedModules.find((item) => item.status === "review")?.status || selectedModules[0]?.status || base.status || "partial");
      const evidenceFacts = selectedEvidence.slice(0, 4).map((item) => ({
        label: item.label || TOPICS.find((topic) => topic.key === item.topic)?.label || "财报原文",
        value: item.excerpt?.replace(/\s+/g, " ").trim().slice(0, 180) || "已定位原文证据",
        source: citation(item)
      }));
      const calculationItems = selectedModules.flatMap((item) => [...(item.calculations || []), ...(item.structuredMetrics || [])]).slice(0, 8).map((item) => ({
        label: item.label || "规则计算",
        value: formatMetric(item),
        formula: item.formula || "详见计算模块"
      }));
      const moduleJudgments = selectedModules.filter((item) => item.verdict).map((item) => `${item.title}：${item.verdict}`);
      const noDirectEvidence = selectedEvidence.length === 0
        ? hasAnnual ? "完整财报已解析，但自动规则未定位到该问题的可靠直接证据；需在证据审核台人工检索确认。" : "尚未导入完整年度报告，当前结论只使用结构化三表。"
        : "";
      const citations = selectedEvidence.slice(0, 6).map((item) => ({
        label: item.label || TOPICS.find((topic) => topic.key === item.topic)?.label || "原文证据",
        citation: citation(item),
        excerpt: item.excerpt?.replace(/\s+/g, " ").trim() || "",
        status: item.status
      }));
      const verdict = base.verdict || base.answer || (selectedEvidence.length ? `已找到${selectedEvidence.length}条相关财报证据，需结合计算和反证综合判断。` : "证据不足");
      return {
        ...base,
        question,
        status: bestStatus,
        statusLabel: statusLabel(bestStatus),
        confidence: verified.length ? `原文证据${verified.length}条 · ${base.confidence || "仍需交叉验证"}` : base.confidence || "结构化证据",
        verdict,
        answer: verdict,
        facts: uniqueText([...asList(base.facts), ...evidenceFacts]).slice(0, 8),
        calculations: uniqueText([...asList(base.calculations), ...calculationItems]).slice(0, 10),
        judgments: uniqueText([...asList(base.judgments), ...moduleJudgments]).slice(0, 7),
        alternatives: asList(base.alternatives),
        risks: asList(base.risks),
        gaps: uniqueText([...asList(base.gaps), noDirectEvidence]).filter(Boolean),
        falsification: asList(base.falsification),
        tracking: asList(base.tracking),
        citations: uniqueText([...asList(base.citations), ...citations]).slice(0, 8),
        evidence: citations.length ? `${citations.length}条财报原文证据＋结构化三表` : base.evidence || "结构化三表"
      };
    };
    const fiveAnswers = [
      answerFrom("靠什么赚钱", ["businessEngine", "grossMargin"], 0),
      answerFrom("盈利能否持续", ["grossMargin", "profitDrivers", "cashQuality", "assetQuality"], 1),
      answerFrom("利润是否真实", ["cashQuality", "profitDrivers", "assetQuality", "governance"], 2),
      answerFrom("增长来自哪里", ["profitDrivers", "businessEngine", "grossMargin", "assetQuality"], 3),
      answerFrom("当前价格是否合理", ["profitDrivers", "businessEngine", "cashQuality"], 4, "external")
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
    INFORMATION_ANALYSIS_VERSION,
    TOPICS,
    discoverFilings,
    textContentToLines,
    extractEvidenceFromPages,
    inferDocumentMetadata,
    readPdfPages,
    importFiling,
    analyzeInformationDocument,
    buildDeepAnalysisV2,
    rebuildAnalysis,
    verifyEvidence,
    deleteFiling,
    renderFilingPage,
    statusLabel
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.ResearchFilings;
})();

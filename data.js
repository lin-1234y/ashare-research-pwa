(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const DB_NAME = "ashare-research-prod-v1";
  const DB_VERSION = 3;
  const STORES = ["stocks", "watchlist", "recent", "quotes", "bars", "fundamentals", "information", "scores", "analyses", "filings", "filingPages", "evidence", "meta"];
  const MINIMUM_USABLE_BARS = 5;
  const memory = Object.fromEntries(STORES.map((name) => [name, new Map()]));

  const nowISO = () => new Date().toISOString();
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const finite = (value) => Number.isFinite(Number(value)) ? Number(value) : null;
  const percent = (value) => finite(value) == null ? null : Number(value);
  const dateOnly = (value) => value ? String(value).slice(0, 10) : "";
  const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const standardDeviation = (values) => {
    if (values.length < 2) return null;
    const average = mean(values);
    return Math.sqrt(mean(values.map((value) => (value - average) ** 2)));
  };
  const firstFinite = (...values) => {
    for (const value of values) {
      const parsed = finite(value);
      if (parsed != null) return parsed;
    }
    return null;
  };
  const sumAvailable = (...values) => {
    const parsed = values.map(finite).filter((value) => value != null);
    return parsed.length ? parsed.reduce((sum, value) => sum + value, 0) : null;
  };
  const safeRatio = (numerator, denominator, scale = 1) => {
    const top = finite(numerator), bottom = finite(denominator);
    return top != null && bottom != null && bottom !== 0 ? top / bottom * scale : null;
  };
  const changeRate = (current, previous) => {
    const currentValue = finite(current), previousValue = finite(previous);
    return currentValue != null && previousValue != null && previousValue !== 0 ? (currentValue / previousValue - 1) * 100 : null;
  };
  const median = (values) => {
    const sorted = values.map(finite).filter((value) => value != null).sort((a, b) => a - b);
    if (!sorted.length) return null;
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };

  function marketFromCode(code) {
    if (/^(4|8|9)/.test(code)) return "BJ";
    if (/^(5|6)/.test(code)) return "SH";
    return "SZ";
  }

  function normalizeSymbol(input) {
    const text = String(input || "").trim().toUpperCase();
    const code = (text.match(/\d{6}/) || [""])[0];
    if (!code) return "";
    const suffix = text.match(/\.(SH|SZ|BJ)$/)?.[1] || text.match(/^(SH|SZ|BJ)/)?.[1] || marketFromCode(code);
    return `${code}.${suffix}`;
  }

  function stockApiSymbol(symbol) {
    const normalized = normalizeSymbol(symbol);
    const [code, market] = normalized.split(".");
    return `${market}${code}`;
  }

  function eastmoneySecid(symbol) {
    const normalized = normalizeSymbol(symbol);
    const [code, market] = normalized.split(".");
    return `${market === "SH" ? 1 : 0}.${code}`;
  }

  function companyType(industry = "") {
    if (/银行/.test(industry)) return "bank";
    if (/证券|券商/.test(industry)) return "broker";
    if (/保险/.test(industry)) return "insurance";
    return "industrial";
  }

  function openDB() {
    if (!root.indexedDB) return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      const request = root.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        STORES.forEach((name) => {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "symbol" });
        });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function dbAction(storeName, mode, action) {
    const db = await openDB().catch(() => null);
    if (!db) return action(null, memory[storeName]);
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const store = transaction.objectStore(storeName);
      const request = action(store, null);
      if (request && "onsuccess" in request) {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      } else {
        transaction.oncomplete = () => resolve(request);
        transaction.onerror = () => reject(transaction.error);
      }
    }).finally(() => db.close());
  }

  async function dbGet(store, symbol) {
    return dbAction(store, "readonly", (objectStore, map) => map ? map.get(symbol) : objectStore.get(symbol));
  }

  async function dbPut(store, value) {
    return dbAction(store, "readwrite", (objectStore, map) => {
      if (map) { map.set(value.symbol, value); return value; }
      return objectStore.put(value);
    });
  }

  async function dbDelete(store, symbol) {
    return dbAction(store, "readwrite", (objectStore, map) => {
      if (map) { map.delete(symbol); return true; }
      return objectStore.delete(symbol);
    });
  }

  async function dbAll(store) {
    return dbAction(store, "readonly", (objectStore, map) => map ? [...map.values()] : objectStore.getAll());
  }

  async function getFilingState(symbol) {
    const normalized = normalizeSymbol(symbol);
    const [filings, pages, evidence] = await Promise.all([
      dbGet("filings", normalized), dbGet("filingPages", normalized), dbGet("evidence", normalized)
    ]);
    return {
      symbol: normalized,
      filings: filings?.items || [],
      pages: pages?.reports || {},
      evidence: evidence?.items || [],
      analysis: filings?.analysis || null,
      updatedAt: filings?.updatedAt || evidence?.updatedAt || ""
    };
  }

  async function saveFilingBundle(symbol, filing, pages, evidence) {
    const normalized = normalizeSymbol(symbol);
    const current = await getFilingState(normalized);
    const previousEvidence = new Map(current.evidence.filter((item) => item.reportId === filing.id && item.verification === "user").map((item) => [item.id, item]));
    const mergedEvidence = evidence.map((item) => previousEvidence.has(item.id) ? { ...item, ...previousEvidence.get(item.id), sourcePage: item.sourcePage, excerpt: item.excerpt } : item);
    const filings = [...current.filings.filter((item) => item.id !== filing.id), filing].sort((a, b) => String(b.reportDate || b.period || "").localeCompare(String(a.reportDate || a.period || "")));
    const evidenceItems = [...current.evidence.filter((item) => item.reportId !== filing.id), ...mergedEvidence];
    const reports = { ...current.pages, [filing.id]: pages };
    const updatedAt = nowISO();
    await Promise.all([
      dbPut("filings", { symbol: normalized, items: filings, analysis: current.analysis, updatedAt }),
      dbPut("filingPages", { symbol: normalized, reports, updatedAt }),
      dbPut("evidence", { symbol: normalized, items: evidenceItems, updatedAt })
    ]);
    return getFilingState(normalized);
  }

  async function saveFilingAnalysis(symbol, analysis) {
    const normalized = normalizeSymbol(symbol);
    const current = await dbGet("filings", normalized) || { symbol: normalized, items: [] };
    await dbPut("filings", { ...current, symbol: normalized, analysis, updatedAt: nowISO() });
    return analysis;
  }

  async function verifyFilingEvidence(symbol, evidenceId, correction = {}) {
    const normalized = normalizeSymbol(symbol);
    const current = await dbGet("evidence", normalized) || { symbol: normalized, items: [] };
    const updatedAt = nowISO();
    let updated = null;
    const items = current.items.map((item) => {
      if (item.id !== evidenceId) return item;
      updated = {
        ...item,
        ...(correction.label ? { label: String(correction.label) } : {}),
        ...(correction.value !== undefined ? { value: finite(correction.value) } : {}),
        ...(correction.unit ? { unit: String(correction.unit) } : {}),
        ...(correction.note ? { userNote: String(correction.note) } : {}),
        status: "verified",
        verification: "user",
        verifiedAt: updatedAt
      };
      updated.calculationEligible = updated.kind === "tableCandidate"
        && Number.isFinite(Number(updated.value))
        && Boolean(updated.unit)
        && Boolean(updated.period || updated.reportPeriod)
        && updated.scope !== "unspecified";
      updated.reviewReasons = updated.calculationEligible ? [] : [
        !Number.isFinite(Number(updated.value)) ? "缺少已复核数值" : "",
        !updated.unit ? "单位不明" : "",
        !(updated.period || updated.reportPeriod) ? "报告期不明" : "",
        updated.scope === "unspecified" ? "合并/母公司口径不明" : ""
      ].filter(Boolean);
      return updated;
    });
    if (!updated) throw new Error("证据不存在或已被删除");
    await dbPut("evidence", { symbol: normalized, items, updatedAt });
    return updated;
  }

  async function deleteFiling(symbol, filingId) {
    const normalized = normalizeSymbol(symbol);
    const current = await getFilingState(normalized);
    const reports = { ...current.pages };
    delete reports[filingId];
    const updatedAt = nowISO();
    await Promise.all([
      dbPut("filings", { symbol: normalized, items: current.filings.filter((item) => item.id !== filingId), analysis: null, updatedAt }),
      dbPut("filingPages", { symbol: normalized, reports, updatedAt }),
      dbPut("evidence", { symbol: normalized, items: current.evidence.filter((item) => item.reportId !== filingId), updatedAt })
    ]);
    return getFilingState(normalized);
  }

  async function fetchJSON(url, timeout = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchText(url, timeout = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } finally {
      clearTimeout(timer);
    }
  }

  function fetchJSONP(url, callbackParam = "cb", timeout = 12000, fixedCallback = "") {
    if (typeof document === "undefined") return Promise.reject(new Error("JSONP需要浏览器环境"));
    return new Promise((resolve, reject) => {
      const callback = fixedCallback || `__research_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const previousCallback = root[callback];
      const script = document.createElement("script");
      const timer = setTimeout(() => finish(new Error("请求超时")), timeout);
      const finish = (error, data) => {
        clearTimeout(timer);
        script.remove();
        if (previousCallback === undefined) {
          try { delete root[callback]; } catch (_) { root[callback] = undefined; }
        } else {
          root[callback] = previousCallback;
        }
        if (error) reject(error); else resolve(data);
      };
      root[callback] = (data) => finish(null, data);
      if (callbackParam) {
        const requestURL = new URL(url);
        requestURL.searchParams.set(callbackParam, callback);
        script.src = requestURL.toString();
      } else {
        script.src = url.replace("{callback}", callback);
      }
      script.onerror = () => finish(new Error("脚本请求失败"));
      document.head.appendChild(script);
    });
  }

  async function searchStocks(query) {
    const keyword = String(query || "").trim();
    if (!keyword) return [];
    const cached = (await dbAll("stocks")).filter((item) => item.name?.includes(keyword) || item.symbol?.includes(keyword));
    try {
      const client = root.StockApi?.stocks?.auto;
      if (!client) throw new Error("行情客户端未加载");
      const rows = await client.searchStocks(keyword);
      const normalized = rows.map((row) => {
        const symbol = normalizeSymbol(row.code || row.symbol || row.stockCode);
        return {
          symbol,
          code: symbol.slice(0, 6),
          market: symbol.slice(-2),
          name: row.name || row.stockName || symbol,
          industry: row.industry || "",
          companyType: companyType(row.industry),
          source: row.source || "自动行情源",
          fetchedAt: nowISO()
        };
      }).filter((item) => item.symbol);
      await Promise.all(normalized.map((item) => dbPut("stocks", item)));
      return normalized.length ? normalized.slice(0, 12) : cached.slice(0, 12);
    } catch (error) {
      if (cached.length) return cached.slice(0, 12).map((item) => ({ ...item, cached: true }));
      throw error;
    }
  }

  async function fetchEastmoneyMeta(symbol) {
    const fields = "f43,f44,f45,f46,f47,f48,f57,f58,f60,f84,f85,f116,f117,f127,f162,f167,f170,f171,f173,f292";
    const url = `https://push2.eastmoney.com/api/qt/stock/get?secid=${eastmoneySecid(symbol)}&fields=${fields}`;
    let payload;
    try {
      payload = await fetchJSON(url, 7000);
    } catch (_) {
      payload = await fetchJSONP(url, "cb", 9000);
    }
    const row = payload?.data;
    if (!row?.f57) throw new Error("东方财富元数据为空");
    return {
      name: row.f58,
      industry: row.f127 || "未分类",
      price: finite(row.f43) == null ? null : row.f43 / 100,
      previousClose: finite(row.f60) == null ? null : row.f60 / 100,
      high: finite(row.f44) == null ? null : row.f44 / 100,
      low: finite(row.f45) == null ? null : row.f45 / 100,
      changePct: finite(row.f170) == null ? null : row.f170 / 100,
      pe: finite(row.f162) == null ? null : row.f162 / 100,
      pb: finite(row.f167) == null ? null : row.f167 / 100,
      roe: finite(row.f173),
      volume: finite(row.f47),
      amount: finite(row.f48),
      marketCap: finite(row.f116),
      floatMarketCap: finite(row.f117),
      source: "东方财富"
    };
  }

  async function fetchTencentDirectQuote(symbol) {
    const normalized = normalizeSymbol(symbol);
    const [code, market] = normalized.split(".");
    const providerCode = `${market.toLowerCase()}${code}`;
    const text = await fetchText(`https://qt.gtimg.cn/q=${providerCode}`, 9000);
    const encoded = text.match(/="([^"]+)"/)?.[1];
    if (!encoded) throw new Error("腾讯直连行情为空");
    const cells = encoded.split("~");
    const current = finite(cells[3]);
    if (!(current > 0)) throw new Error("腾讯直连价格为空");
    return {
      symbol: normalized, name: cells[1] || normalized, price: current, previousClose: finite(cells[4]),
      changePct: finite(cells[32]), high: finite(cells[33]), low: finite(cells[34]), volume: finite(cells[36]),
      source: "腾讯", tradeDate: cells[30] ? `${cells[30].slice(0,4)}-${cells[30].slice(4,6)}-${cells[30].slice(6,8)}` : new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }),
      fetchedAt: nowISO(), errors: []
    };
  }

  async function fetchQuote(symbol) {
    const normalized = normalizeSymbol(symbol);
    const errors = [];
    let quote = null;
    for (const provider of ["tencent", "eastmoney", "sina"]) {
      try {
        const client = root.StockApi?.stocks?.[provider];
        if (!client) throw new Error("客户端未加载");
        const row = await client.getStock(stockApiSymbol(normalized));
        if (!(Number(row?.now) > 0)) throw new Error("价格为空");
        quote = {
          symbol: normalized,
          name: row.name || normalized,
          price: finite(row.now),
          previousClose: finite(row.yesterday),
          changePct: finite(row.percent) == null ? null : row.percent * 100,
          high: finite(row.high),
          low: finite(row.low),
          source: provider === "tencent" ? "腾讯" : provider === "eastmoney" ? "东方财富" : "新浪",
          tradeDate: new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }),
          fetchedAt: nowISO(),
          errors: []
        };
        break;
      } catch (error) {
        errors.push(`${provider}:${error.message || error}`);
      }
    }
    if (!quote) {
      try {
        quote = await fetchTencentDirectQuote(normalized);
      } catch (error) {
        errors.push(`tencent-direct:${error.message || error}`);
      }
    }
    let meta = null;
    try {
      meta = await fetchEastmoneyMeta(normalized);
    } catch (error) {
      errors.push(`metadata:${error.message || error}`);
    }
    if (!quote && meta?.price > 0) {
      quote = {
        symbol: normalized, name: meta.name || normalized, price: meta.price, previousClose: meta.previousClose,
        changePct: meta.changePct, high: meta.high, low: meta.low, source: "东方财富",
        tradeDate: new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }), fetchedAt: nowISO(), errors: []
      };
    }
    if (!quote) throw new Error(errors.join("；") || "行情不可用");
    if (meta) {
      const originalSource = quote.source;
      Object.assign(quote, meta, { quoteSource: originalSource, source: originalSource === "东方财富" ? "东方财富" : `${originalSource} / 东方财富` });
      quote.companyType = companyType(meta.industry);
    } else {
      quote.industry = "未分类";
      quote.companyType = "industrial";
    }
    quote.errors = errors;
    return quote;
  }

  async function fetchBars(symbol, count = 2600) {
    const normalized = normalizeSymbol(symbol);
    const errors = [];
    const [normalizedCode, normalizedMarket] = normalized.split(".");
    if (normalizedMarket === "BJ") {
      try {
        const url = `https://www.bse.cn/companyEchartsController/getKLine/list/${normalizedCode}.do?begin=0&end=-1&type=dayKline&xxfcbj=2`;
        const payload = await fetchJSONP(url, "callback", 15000);
        const parsed = (payload?.data || []).map((row) => {
          const compactDate = String(row.jsrq || "");
          return {
            date: /^\d{8}$/.test(compactDate) ? `${compactDate.slice(0, 4)}-${compactDate.slice(4, 6)}-${compactDate.slice(6, 8)}` : dateOnly(compactDate),
            open: finite(row.jrkp), close: finite(row.jrsp), high: finite(row.drzd), low: finite(row.drzx), volume: finite(row.cjl), source: "bse-official"
          };
        }).filter((row) => row.date && row.close != null).sort((a, b) => a.date.localeCompare(b.date)).slice(-count);
        if (parsed.length >= MINIMUM_USABLE_BARS) {
          return { symbol: normalized, bars: parsed, source: "北京证券交易所", adjustment: "raw", requestedCount: count, historyStart: parsed[0].date, reportDate: parsed.at(-1).date, fetchedAt: nowISO(), errors };
        }
        errors.push(`bse-official:仅${parsed.length}条K线`);
      } catch (error) {
        errors.push(`bse-official:${error.message || error}`);
      }
    }
    if (count > 600) {
      try {
        const [code, market] = normalized.split("."), providerCode = `${market.toLowerCase()}${code}`;
        const collected = new Map();
        let endDate = "";
        for (let segment = 0; segment < Math.ceil(count / 640); segment += 1) {
          const payload = await fetchJSON(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${providerCode},day,,${endDate},640,qfq`, 15000);
          const sourceRows = payload?.data?.[providerCode]?.qfqday || payload?.data?.[providerCode]?.day || [];
          const batch = sourceRows.map((row) => ({
            date: dateOnly(row[0]), open: finite(row[1]), close: finite(row[2]), high: finite(row[3]), low: finite(row[4]), volume: finite(row[5]), source: "tencent-segmented"
          })).filter((row) => row.date && row.close != null);
          batch.forEach((row) => collected.set(row.date, row));
          if (!batch.length || batch.length < 640) break;
          const previous = new Date(`${batch[0].date}T00:00:00Z`);
          previous.setUTCDate(previous.getUTCDate() - 1);
          endDate = previous.toISOString().slice(0, 10);
        }
        const parsed = [...collected.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-count);
        if (parsed.length >= MINIMUM_USABLE_BARS) return { symbol: normalized, bars: parsed, source: "腾讯", adjustment: "qfq", requestedCount: count, historyStart: parsed[0].date, reportDate: parsed.at(-1).date, fetchedAt: nowISO(), errors };
        errors.push(`tencent-segmented:仅${parsed.length}条K线`);
      } catch (error) {
        errors.push(`tencent-segmented:${error.message || error}`);
      }
    }
    for (const provider of ["tencent", "eastmoney", "sina"]) {
      try {
        const rows = await root.StockApi?.stocks?.[provider]?.getKlines(stockApiSymbol(normalized), {
          period: "day", adjust: "qfq", count
        });
        const bars = (rows || []).map((row) => ({
          date: dateOnly(row.date), open: finite(row.open), high: finite(row.high), low: finite(row.low),
          close: finite(row.close), volume: finite(row.volume), source: row.source || provider
        })).filter((row) => row.date && row.close != null).sort((a, b) => a.date.localeCompare(b.date));
        if (bars.length < MINIMUM_USABLE_BARS) throw new Error(`仅${bars.length}条K线`);
        return { symbol: normalized, bars, source: provider === "tencent" ? "腾讯" : provider === "eastmoney" ? "东方财富" : "新浪", adjustment: provider === "sina" ? "raw" : "qfq", requestedCount: count, historyStart: bars[0].date, reportDate: bars.at(-1).date, fetchedAt: nowISO(), errors };
      } catch (error) {
        errors.push(`${provider}:${error.message || error}`);
      }
    }
    try {
      const [code, market] = normalized.split(".");
      const providerCode = `${market.toLowerCase()}${code}`;
      const payload = await fetchJSON(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${providerCode},day,,,${count},qfq`, 12000);
      const container = payload?.data?.[providerCode];
      const sourceRows = container?.qfqday || container?.day || [];
      const parsed = sourceRows.map((row) => ({
        date: dateOnly(row[0]), open: finite(row[1]), close: finite(row[2]), high: finite(row[3]), low: finite(row[4]), volume: finite(row[5]), source: "tencent-direct"
      })).filter((row) => row.date && row.close != null);
      if (parsed.length >= MINIMUM_USABLE_BARS) return { symbol: normalized, bars: parsed, source: "腾讯", adjustment: "qfq", requestedCount: count, historyStart: parsed[0].date, reportDate: parsed.at(-1).date, fetchedAt: nowISO(), errors };
      errors.push(`tencent-direct:仅${parsed.length}条K线`);
    } catch (error) {
      errors.push(`tencent-direct:${error.message || error}`);
    }
    try {
      const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57&ut=7eea3edcaed734bea9cbfc24409ed989&klt=101&fqt=1&secid=${eastmoneySecid(normalized)}&beg=19700101&end=20500101&lmt=${count}`;
      const payload = await fetchJSONP(url, "cb", 12000);
      const parsed = (payload?.data?.klines || []).map((line) => {
        const [date, open, close, high, low, volume] = String(line).split(",");
        return { date, open: finite(open), close: finite(close), high: finite(high), low: finite(low), volume: finite(volume), source: "eastmoney-jsonp" };
      }).filter((row) => row.date && row.close != null);
      if (parsed.length >= MINIMUM_USABLE_BARS) return { symbol: normalized, bars: parsed, source: "东方财富", adjustment: "qfq", requestedCount: count, historyStart: parsed[0].date, reportDate: parsed.at(-1).date, fetchedAt: nowISO(), errors };
      errors.push(`eastmoney-jsonp:仅${parsed.length}条K线`);
    } catch (error) {
      errors.push(`eastmoney-jsonp:${error.message || error}`);
    }
    try {
      const [code, market] = normalized.split(".");
      const providerCode = `${market.toLowerCase()}${code}`;
      const url = `https://quotes.sina.cn/cn/api/jsonp_v2.php/{callback}/CN_MarketData.getKLineData?symbol=${providerCode}&scale=240&ma=no&datalen=${count}`;
      const payload = await fetchJSONP(url, null, 12000);
      const parsed = (payload || []).map((row) => ({
        date: dateOnly(row.day), open: finite(row.open), close: finite(row.close), high: finite(row.high), low: finite(row.low), volume: finite(row.volume), source: "sina-raw"
      })).filter((row) => row.date && row.close != null);
      if (parsed.length >= MINIMUM_USABLE_BARS) return { symbol: normalized, bars: parsed, source: "新浪", adjustment: "raw", requestedCount: count, historyStart: parsed[0].date, reportDate: parsed.at(-1).date, fetchedAt: nowISO(), errors };
      errors.push(`sina-jsonp:仅${parsed.length}条K线`);
    } catch (error) {
      errors.push(`sina-jsonp:${error.message || error}`);
    }
    throw new Error(errors.join("；") || "K线不可用");
  }

  async function fetchFinancialRows(symbol, reportName) {
    const params = new URLSearchParams({
      reportName, columns: "ALL", filter: `(SECUCODE="${symbol}")`,
      pageNumber: "1", pageSize: "40", sortTypes: "-1", sortColumns: "REPORT_DATE"
    });
    const payload = await fetchJSON(`https://datacenter.eastmoney.com/securities/api/data/v1/get?${params}`);
    const rows = payload?.result?.data || [];
    if (!rows.length) throw new Error(`${reportName}数据为空`);
    return rows;
  }

  function statementKey(row) {
    return `${dateOnly(row.REPORT_DATE)}|${row.REPORT_TYPE || row.REPORT_DATE_NAME || "报告"}`;
  }

  function baseFinancialRecord(row) {
    return {
      period: dateOnly(row.REPORT_DATE), reportType: row.REPORT_TYPE || row.REPORT_DATE_NAME || "报告",
      noticeDate: dateOnly(row.NOTICE_DATE), currency: row.CURRENCY || "CNY",
      revenue: finite(row.TOTALOPERATEREVE), netProfit: finite(row.PARENTNETPROFIT), deductedNetProfit: finite(row.KCFJCXSYJLR),
      operatingCash: finite(row.NETCASH_OPERATE_PK), investingCash: finite(row.NETCASH_INVEST_PK), financingCash: finite(row.NETCASH_FINANCE_PK),
      operatingProfit: finite(row.OPERATE_PROFIT_PK), grossProfit: finite(row.MLR),
      grossMargin: percent(row.XSMLL), netMargin: percent(row.XSJLL), roe: percent(row.ROEJQ), roic: percent(row.ROIC),
      taxRate: percent(row.TAXRATE), debtRatio: percent(row.ZCFZL), interestDebtRatio: percent(row.INTEREST_DEBT_RATIO),
      revenueYoY: percent(row.TOTALOPERATEREVETZ), profitYoY: percent(row.PARENTNETPROFITTZ), deductedProfitYoY: percent(row.KCFJCXSYJLRTZ),
      assetYoY: percent(row.TA_YOYRATIO_PK), equityYoY: percent(row.EQUITY_YOYRATIO_PK), inventoryTurnDays: finite(row.CHZZTS), receivableTurnDays: finite(row.YSZKZZTS),
      eps: finite(row.EPSJB), deductedEps: finite(row.EPSKCJB), bps: finite(row.BPS), totalAssets: finite(row.TOTAL_ASSETS_PK), liability: finite(row.LIABILITY),
      totalEquity: finite(row.TOTAL_EQUITY_PK), totalShare: finite(row.TOTAL_SHARE), researchExpense: finite(row.RDEXPEND),
      ocfToProfit: finite(row.NCO_NETPROFIT), interestCoverage: finite(row.INTSTCOVRATE),
      netInterestMargin: finite(row.NET_INTEREST_MARGIN), nonPerformingLoan: finite(row.NON_PERFORMING_LOAN ?? row.NONPERLOAN),
      provisionCoverage: finite(row.LOAN_PROVISION_RATIO ?? row.BLDKBBL), capitalAdequacy: finite(row.NEWCAPITALADER ?? row.FIRST_ADEQUACY_RATIO),
      riskCoverage: finite(row.RISK_COVERAGE), capitalLeverage: finite(row.CAPITAL_LEVERAGE_RATIO),
      solvency: finite(row.SOLVENCY_AR), newBusinessValue: finite(row.NBV_LIFE),
      source: "东方财富结构化披露", evidenceType: "结构化披露"
    };
  }

  function incomeFields(row) {
    const revenue = finite(row.TOTAL_OPERATE_INCOME);
    const operatingCost = finite(row.OPERATE_COST);
    return {
      revenue, operatingCost, totalOperatingCost: finite(row.TOTAL_OPERATE_COST),
      grossProfit: revenue != null && operatingCost != null ? revenue - operatingCost : null,
      salesExpense: finite(row.SALE_EXPENSE), managementExpense: finite(row.MANAGE_EXPENSE),
      researchExpense: firstFinite(row.ME_RESEARCH_EXPENSE, row.RESEARCH_EXPENSE), financeExpense: finite(row.FINANCE_EXPENSE),
      taxAndSurcharge: finite(row.OPERATE_TAX_ADD), creditImpairment: firstFinite(row.CREDIT_IMPAIRMENT_INCOME, row.CREDIT_IMPAIRMENT_LOSS),
      assetImpairment: firstFinite(row.ASSET_IMPAIRMENT_INCOME, row.ASSET_IMPAIRMENT_LOSS),
      investmentIncome: finite(row.INVEST_INCOME), fairValueChange: finite(row.FAIRVALUE_CHANGE_INCOME),
      assetDisposalIncome: finite(row.ASSET_DISPOSAL_INCOME), otherIncome: finite(row.OTHER_INCOME),
      nonbusinessIncome: finite(row.NONBUSINESS_INCOME), nonbusinessExpense: finite(row.NONBUSINESS_EXPENSE),
      operatingProfit: finite(row.OPERATE_PROFIT), totalProfit: finite(row.TOTAL_PROFIT), incomeTax: finite(row.INCOME_TAX),
      consolidatedNetProfit: finite(row.NETPROFIT), netProfit: finite(row.PARENT_NETPROFIT),
      minorityProfit: finite(row.MINORITY_INTEREST), deductedNetProfit: finite(row.DEDUCT_PARENT_NETPROFIT),
      opinionType: row.OPINION_TYPE || null
    };
  }

  function balanceFields(row) {
    const interestDebt = sumAvailable(row.SHORT_LOAN, row.LONG_LOAN, row.BOND_PAYABLE, row.SHORT_BOND_PAYABLE, row.NONCURRENT_LIAB_1YEAR, row.LEASE_LIAB);
    const cash = finite(row.MONETARYFUNDS);
    const receivables = sumAvailable(row.ACCOUNTS_RECE, row.NOTE_RECE, row.FINANCE_RECE);
    return {
      cash, receivables, accountsReceivable: finite(row.ACCOUNTS_RECE), notesReceivable: finite(row.NOTE_RECE),
      inventory: finite(row.INVENTORY), prepayments: finite(row.PREPAYMENT), otherReceivables: finite(row.OTHER_RECE),
      contractAssets: finite(row.CONTRACT_ASSET), contractLiabilities: finite(row.CONTRACT_LIAB),
      totalAssets: finite(row.TOTAL_ASSETS), totalLiabilities: finite(row.TOTAL_LIABILITIES), totalEquity: finite(row.TOTAL_EQUITY),
      parentEquity: finite(row.TOTAL_PARENT_EQUITY), minorityEquity: finite(row.MINORITY_EQUITY),
      currentAssets: finite(row.TOTAL_CURRENT_ASSETS), currentLiabilities: finite(row.TOTAL_CURRENT_LIAB),
      fixedAssets: finite(row.FIXED_ASSET), constructionInProgress: finite(row.CIP), goodwill: finite(row.GOODWILL),
      intangibleAssets: finite(row.INTANGIBLE_ASSET), developmentExpense: finite(row.DEVELOP_EXPENSE),
      deferredTaxAsset: finite(row.DEFER_TAX_ASSET), deferredTaxLiability: finite(row.DEFER_TAX_LIAB),
      longEquityInvestment: finite(row.LONG_EQUITY_INVEST), otherCurrentAssets: finite(row.OTHER_CURRENT_ASSET),
      otherNoncurrentAssets: finite(row.OTHER_NONCURRENT_ASSET), capitalReserve: finite(row.CAPITAL_RESERVE),
      unassignedProfit: finite(row.UNASSIGN_RPOFIT), interestDebt,
      netCashProxy: cash != null && interestDebt != null ? cash - interestDebt : null,
      debtRatio: safeRatio(row.TOTAL_LIABILITIES, row.TOTAL_ASSETS, 100), balanceOpinion: row.OPINION_TYPE || row.OSOPINION_TYPE || null
    };
  }

  function cashflowFields(row) {
    const operatingCash = finite(row.NETCASH_OPERATE), capex = finite(row.CONSTRUCT_LONG_ASSET);
    return {
      operatingCash, investingCash: finite(row.NETCASH_INVEST), financingCash: finite(row.NETCASH_FINANCE),
      cashFromSales: finite(row.SALES_SERVICES), taxPaid: finite(row.PAY_ALL_TAX), staffPaid: finite(row.PAY_STAFF_CASH),
      capex, freeCashFlowProxy: operatingCash != null && capex != null ? operatingCash - capex : null,
      investmentPayments: finite(row.INVEST_PAY_CASH), acquisitionPayments: firstFinite(row.OBTAIN_SUBSIDIARY_OTHER, row.BUY_SUBSIDIARY_EQUITY),
      cashManagementAdd: finite(row.ADD_PLEDGE_TIMEDEPOSITS), cashManagementReduce: finite(row.REDUCE_PLEDGE_TIMEDEPOSITS),
      borrowings: sumAvailable(row.RECEIVE_LOAN_CASH, row.ISSUE_BOND), debtRepayment: finite(row.PAY_DEBT_CASH),
      dividendsPaid: finite(row.ASSIGN_DIVIDEND_PORFIT), subsidiaryDividends: finite(row.SUBSIDIARY_PAY_DIVIDEND),
      beginningCash: firstFinite(row.BEGIN_CCE, row.BEGIN_CASH), endingCash: firstFinite(row.END_CCE, row.END_CASH), cashIncrease: finite(row.CCE_ADD),
      deferredTaxCashBridge: finite(row.DEFER_TAX), inventoryCashBridge: finite(row.INVENTORY_REDUCE),
      receivableCashBridge: finite(row.OPERATE_RECE_REDUCE), payableCashBridge: finite(row.OPERATE_PAYABLE_ADD),
      cashflowOpinion: row.OPINION_TYPE || row.OSOPINION_TYPE || null
    };
  }

  async function fetchFundamentals(symbol) {
    const normalized = normalizeSymbol(symbol);
    const reports = [
      ["main", "RPT_F10_FINANCE_MAINFINADATA"], ["income", "RPT_F10_FINANCE_GINCOME"],
      ["balance", "RPT_F10_FINANCE_GBALANCE"], ["cashflow", "RPT_F10_FINANCE_GCASHFLOW"]
    ];
    const results = await Promise.allSettled(reports.map(([, reportName]) => fetchFinancialRows(normalized, reportName)));
    const successful = Object.fromEntries(results.flatMap((result, index) => result.status === "fulfilled" ? [[reports[index][0], result.value]] : []));
    const errors = results.flatMap((result, index) => result.status === "rejected" ? [`${reports[index][0]}:${result.reason?.message || result.reason}`] : []);
    if (!Object.keys(successful).length) throw new Error(errors.join("；") || "财务数据为空");

    const records = new Map();
    (successful.main || []).forEach((row) => records.set(statementKey(row), baseFinancialRecord(row)));
    [["income", incomeFields], ["balance", balanceFields], ["cashflow", cashflowFields]].forEach(([name, mapper]) => {
      (successful[name] || []).forEach((row) => {
        const key = statementKey(row);
        const existing = records.get(key) || {
          period: dateOnly(row.REPORT_DATE), reportType: row.REPORT_TYPE || row.REPORT_DATE_NAME || "报告",
          noticeDate: dateOnly(row.NOTICE_DATE), currency: row.CURRENCY || "CNY", source: "东方财富结构化披露", evidenceType: "结构化披露"
        };
        records.set(key, { ...existing, ...mapper(row) });
      });
    });
    const normalizedRecords = [...records.values()]
      .filter((row) => row.period && [row.revenue, row.netProfit, row.totalAssets, row.operatingCash].some((value) => value != null))
      .sort((a, b) => b.period.localeCompare(a.period));
    if (!normalizedRecords.length) throw new Error("财务记录无法标准化");
    const firstRow = successful.main?.[0] || successful.income?.[0] || successful.balance?.[0] || successful.cashflow?.[0] || {};
    return {
      symbol: normalized, name: firstRow.SECURITY_NAME_ABBR || "", records: normalizedRecords,
      orgType: firstRow.ORG_TYPE || "通用", source: "东方财富结构化财务披露",
      statementCoverage: Object.fromEntries(reports.map(([name]) => [name, Boolean(successful[name]?.length)])),
      reportDate: normalizedRecords[0].period, fetchedAt: nowISO(), errors
    };
  }

  function stripTags(value) {
    return String(value || "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").trim();
  }

  async function fetchAnnouncements(symbol) {
    const code = normalizeSymbol(symbol).slice(0, 6);
    const payload = await fetchJSON(`https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=100&page_index=1&ann_type=A&client_source=web&stock_list=${code}`);
    return (payload?.data?.list || []).map((row) => ({
      id: row.art_code, type: "公告", title: stripTags(row.title_ch || row.title), date: dateOnly(row.notice_date),
      source: "东方财富公告索引", category: row.columns?.map((item) => item.column_name).join("、") || "公告",
      url: `https://data.eastmoney.com/notices/detail/${code}/${row.art_code}.html`,
      pdfUrl: row.art_code ? `https://pdf.dfcfw.com/pdf/H2_${row.art_code}_1.pdf` : ""
    }));
  }

  async function fetchNews(name) {
    const params = {
      uid: "", keyword: name, type: ["cmsArticleWebOld"], client: "web", clientType: "web",
      param: { cmsArticleWebOld: { searchScope: "default", sort: "time", pageIndex: 1, pageSize: 12 } }
    };
    const url = `https://search-api-web.eastmoney.com/search/jsonp?param=${encodeURIComponent(JSON.stringify(params))}`;
    const payload = await fetchJSONP(url, "cb");
    return (payload?.result?.cmsArticleWebOld || []).map((row) => ({
      id: row.code, type: "新闻", title: stripTags(row.title), date: dateOnly(row.date), source: row.mediaName || "公开媒体",
      summary: stripTags(row.content).slice(0, 120), url: String(row.url || "").replace(/^http:/, "https:")
    }));
  }

  async function fetchReports(symbol) {
    const code = normalizeSymbol(symbol).slice(0, 6);
    const end = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
    const startDate = new Date(); startDate.setFullYear(startDate.getFullYear() - 2);
    const start = startDate.toISOString().slice(0, 10);
    const url = `https://reportapi.eastmoney.com/report/list?pageSize=10&beginTime=${start}&endTime=${end}&pageNo=1&fields=&qType=0&orgCode=&code=${code}&rcode=&p=1&pageNum=1`;
    const payload = await fetchJSONP(url, "cb", 12000, "datatable");
    return (payload?.data || []).map((row) => ({
      id: row.infoCode, type: "研报", title: stripTags(row.title), date: dateOnly(row.publishDate), source: row.orgSName || row.orgName || "证券研究机构",
      category: row.emRatingName || row.sRatingName || "机构观点", industry: row.indvInduName || row.industryName || "",
      url: `https://data.eastmoney.com/report/zw_stock.jshtml?infocode=${encodeURIComponent(row.infoCode)}`
    }));
  }

  async function fetchInformation(symbol, name) {
    const tasks = await Promise.allSettled([fetchAnnouncements(symbol), fetchNews(name), fetchReports(symbol)]);
    const labels = ["公告", "新闻", "研报"];
    const errors = tasks.flatMap((task, index) => task.status === "rejected" ? [`${labels[index]}:${task.reason?.message || task.reason}`] : []);
    const items = tasks.flatMap((task) => task.status === "fulfilled" ? task.value : []).sort((a, b) => b.date.localeCompare(a.date));
    if (!items.length) throw new Error(errors.join("；") || "资讯为空");
    return { symbol: normalizeSymbol(symbol), items, source: "东方财富公告索引/公开媒体", reportDate: items[0]?.date || "", fetchedAt: nowISO(), errors };
  }

  function movingAverage(values, period) {
    let sum = 0;
    return values.map((value, index) => {
      sum += value;
      if (index >= period) sum -= values[index - period];
      return index >= period - 1 ? sum / period : null;
    });
  }

  function bollingerBands(values, period = 20, multiplier = 2) {
    const middle = movingAverage(values, period);
    const upper = Array(values.length).fill(null);
    const lower = Array(values.length).fill(null);
    const width = Array(values.length).fill(null);
    for (let index = period - 1; index < values.length; index += 1) {
      const average = middle[index];
      const window = values.slice(index - period + 1, index + 1);
      const variance = window.reduce((sum, value) => sum + (value - average) ** 2, 0) / period;
      const deviation = Math.sqrt(variance);
      upper[index] = average + multiplier * deviation;
      lower[index] = average - multiplier * deviation;
      width[index] = average !== 0 ? (upper[index] - lower[index]) / average * 100 : null;
    }
    return { middle, upper, lower, width, period, multiplier };
  }

  function ema(values, period) {
    const alpha = 2 / (period + 1);
    let current = values[0];
    return values.map((value, index) => current = index ? value * alpha + current * (1 - alpha) : value);
  }

  function macd(values) {
    const fast = ema(values, 12), slow = ema(values, 26);
    const dif = values.map((_, index) => fast[index] - slow[index]);
    const dea = ema(dif, 9);
    return { dif, dea, histogram: dif.map((value, index) => (value - dea[index]) * 2) };
  }

  function rsi(values, period = 14) {
    const result = Array(values.length).fill(null);
    if (values.length <= period) return result;
    let gains = 0, losses = 0;
    for (let index = 1; index <= period; index += 1) {
      const change = values[index] - values[index - 1]; gains += Math.max(change, 0); losses += Math.max(-change, 0);
    }
    let averageGain = gains / period, averageLoss = losses / period;
    result[period] = averageLoss === 0 ? 100 : 100 - 100 / (1 + averageGain / averageLoss);
    for (let index = period + 1; index < values.length; index += 1) {
      const change = values[index] - values[index - 1];
      averageGain = (averageGain * (period - 1) + Math.max(change, 0)) / period;
      averageLoss = (averageLoss * (period - 1) + Math.max(-change, 0)) / period;
      result[index] = averageLoss === 0 ? 100 : 100 - 100 / (1 + averageGain / averageLoss);
    }
    return result;
  }

  function enrichBars(rows) {
    const bars = rows.map((row) => ({ ...row }));
    const closes = bars.map((row) => row.close);
    const averages = Object.fromEntries([5, 10, 20, 60].map((period) => [period, movingAverage(closes, period)]));
    const bollinger = bollingerBands(closes, 20, 2);
    const momentum = macd(closes), rsiValues = rsi(closes);
    bars.forEach((row, index) => Object.assign(row, {
      ma5: averages[5][index], ma10: averages[10][index], ma20: averages[20][index], ma60: averages[60][index],
      bollMiddle: bollinger.middle[index], bollUpper: bollinger.upper[index], bollLower: bollinger.lower[index], bollWidth: bollinger.width[index],
      dif: momentum.dif[index], dea: momentum.dea[index], histogram: momentum.histogram[index], rsi: rsiValues[index]
    }));
    return bars;
  }

  function aggregateBars(rows, interval = "day") {
    if (interval === "day") return (rows || []).map((row) => ({ ...row, dateStart: row.date, dateEnd: row.date, interval: "day" }));
    const groups = [];
    const keyFor = (date) => {
      if (interval === "month") return String(date).slice(0, 7);
      const monday = new Date(`${date}T00:00:00Z`);
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
      return monday.toISOString().slice(0, 10);
    };
    for (const row of rows || []) {
      const key = keyFor(row.date);
      let group = groups.at(-1);
      if (!group || group.key !== key) {
        group = { key, rows: [] };
        groups.push(group);
      }
      group.rows.push(row);
    }
    return groups.map((group) => {
      const first = group.rows[0], last = group.rows.at(-1);
      return {
        ...last,
        date: last.date,
        dateStart: first.date,
        dateEnd: last.date,
        open: first.open,
        high: Math.max(...group.rows.map((row) => row.high ?? row.close)),
        low: Math.min(...group.rows.map((row) => row.low ?? row.close)),
        close: last.close,
        volume: group.rows.reduce((sum, row) => sum + (Number(row.volume) || 0), 0),
        interval
      };
    });
  }

  function cagr(start, end, years) {
    return start > 0 && end > 0 && years > 0 ? ((end / start) ** (1 / years) - 1) * 100 : null;
  }

  function maxDrawdown(values) {
    let peak = values[0], worst = 0;
    values.forEach((value) => { peak = Math.max(peak, value); worst = Math.max(worst, (peak - value) / peak * 100); });
    return worst;
  }

  function annualizedVolatility(values) {
    const returns = values.slice(1).map((value, index) => Math.log(value / values[index])).filter(Number.isFinite);
    const deviation = standardDeviation(returns);
    return deviation == null ? null : deviation * Math.sqrt(250) * 100;
  }

  function makeRule(label, rawValue, points, maxPoints, format, threshold) {
    const available = rawValue != null && Number.isFinite(Number(rawValue));
    const awarded = available ? clamp(points(Number(rawValue)), 0, maxPoints) : 0;
    return { label, rawValue: available ? Number(rawValue) : null, value: available ? format(Number(rawValue)) : "缺失", points: awarded, maxPoints, available, threshold,
      tone: !available ? "missing" : awarded >= maxPoints * .7 ? "positive" : awarded < maxPoints * .35 ? "negative" : "neutral" };
  }

  function dimension(key, label, subtitle, weight, rules, inverse = false) {
    const max = rules.reduce((sum, rule) => sum + rule.maxPoints, 0);
    const availableMax = rules.filter((rule) => rule.available).reduce((sum, rule) => sum + rule.maxPoints, 0);
    const earned = rules.reduce((sum, rule) => sum + rule.points, 0);
    const completeness = max ? availableMax / max * 100 : 0;
    const value = completeness >= 60 && availableMax ? Math.round(earned / availableMax * 100) : null;
    return { key, label, subtitle, weight, value, completeness: Math.round(completeness), inverse, rules,
      positives: rules.filter((rule) => rule.available && rule.tone === "positive").map((rule) => `${rule.label}：${rule.value}`),
      deductions: rules.filter((rule) => !rule.available || rule.tone === "negative").map((rule) => rule.available ? `${rule.label}：${rule.value}` : `${rule.label}：数据缺失`) };
  }

  function technicalMetrics(bars) {
    const enriched = enrichBars(bars);
    const latest = enriched.at(-1), closes = enriched.map((row) => row.close), recent = closes.slice(-120);
    const low = Math.min(...recent), high = Math.max(...recent);
    return {
      bars: enriched, latest, volatility: annualizedVolatility(closes.slice(-250)), drawdown: maxDrawdown(closes.slice(-250)),
      rangePosition: high > low ? (latest.close - low) / (high - low) * 100 : 50,
      support: Math.min(...enriched.slice(-20).map((row) => row.low)), resistance: Math.max(...enriched.slice(-20).map((row) => row.high))
    };
  }

  function latestAnnual(records) {
    return records.filter((row) => /年报/.test(row.reportType)).sort((a, b) => b.period.localeCompare(a.period));
  }

  function comparablePrevious(records, current) {
    if (!current?.period) return null;
    const year = Number(current.period.slice(0, 4));
    const suffix = current.period.slice(4);
    return records.find((row) => row !== current && row.period === `${year - 1}${suffix}` && row.reportType === current.reportType)
      || records.find((row) => row !== current && row.period === `${year - 1}${suffix}`)
      || records.find((row) => row !== current && row.reportType === current.reportType)
      || null;
  }

  function rowDelta(current, previous, key) {
    const currentValue = finite(current?.[key]), previousValue = finite(previous?.[key]);
    return currentValue != null && previousValue != null ? currentValue - previousValue : null;
  }

  function operatingExpenseTotal(row) {
    return sumAvailable(row?.salesExpense, row?.managementExpense, row?.researchExpense, row?.financeExpense, row?.taxAndSurcharge);
  }

  function impairmentImpact(row) {
    return sumAvailable(row?.creditImpairment, row?.assetImpairment);
  }

  function nonOperatingImpact(row) {
    const nonbusiness = row?.nonbusinessIncome != null || row?.nonbusinessExpense != null
      ? (finite(row?.nonbusinessIncome) || 0) - (finite(row?.nonbusinessExpense) || 0) : null;
    return sumAvailable(row?.investmentIncome, row?.fairValueChange, row?.assetDisposalIncome, row?.otherIncome, nonbusiness);
  }

  function buildProfitBridge(records) {
    const current = records[0] || null;
    const previous = comparablePrevious(records, current);
    if (!current || !previous || current.netProfit == null || previous.netProfit == null) {
      return { available: false, currentPeriod: current?.period || "", comparePeriod: previous?.period || "", items: [], coverage: 0, gap: "缺少同口径上年同期归母利润，无法建立利润桥。" };
    }
    const actualChange = current.netProfit - previous.netProfit;
    const grossProfitChange = rowDelta(current, previous, "grossProfit");
    const currentExpenses = operatingExpenseTotal(current), previousExpenses = operatingExpenseTotal(previous);
    const expenseContribution = currentExpenses != null && previousExpenses != null ? -(currentExpenses - previousExpenses) : null;
    const currentImpairment = impairmentImpact(current), previousImpairment = impairmentImpact(previous);
    const impairmentContribution = currentImpairment != null && previousImpairment != null ? currentImpairment - previousImpairment : null;
    const currentNonOperating = nonOperatingImpact(current), previousNonOperating = nonOperatingImpact(previous);
    const nonOperatingContribution = currentNonOperating != null && previousNonOperating != null ? currentNonOperating - previousNonOperating : null;
    const taxContribution = current.incomeTax != null && previous.incomeTax != null ? -(current.incomeTax - previous.incomeTax) : null;
    const minorityContribution = current.minorityProfit != null && previous.minorityProfit != null ? -(current.minorityProfit - previous.minorityProfit) : null;
    const items = [
      { key: "gross", label: "毛利变化", value: grossProfitChange, nature: "主营经营", formula: "本期毛利－上年同期毛利", note: "仍需分部价、量、单位成本与库存解释" },
      { key: "expense", label: "期间费用与税金", value: expenseContribution, nature: "经营/费用", formula: "－(本期费用税金－上年同期)", note: "销售、管理、研发、财务费用及税金合计" },
      { key: "impairment", label: "减值变化", value: impairmentContribution, nature: "非现金/资产质量", formula: "本期减值影响－上年同期", note: "需结合减值附注判断可重复性" },
      { key: "nonOperating", label: "投资及其他收益", value: nonOperatingContribution, nature: "非主营/可能一次性", formula: "投资、公允价值、处置、其他及营业外净额同比变化", note: "不自动视为可持续利润" },
      { key: "tax", label: "所得税变化", value: taxContribution, nature: "税项", formula: "－(本期所得税－上年同期)", note: "递延税与优惠政策需查财报附注" },
      { key: "minority", label: "少数股东归属", value: minorityContribution, nature: "利益归属", formula: "－(本期少数股东损益－上年同期)", note: "合并利润不全部属于普通股股东" }
    ].map((item) => ({ ...item, available: item.value != null }));
    const explained = items.filter((item) => item.available).reduce((sum, item) => sum + item.value, 0);
    const remainder = actualChange - explained;
    items.push({ key: "remainder", label: "未分配/口径差", value: remainder, nature: "待核对", formula: "归母变化－已解释项目", note: "包含收入成本表内其他项目、并表与口径差", available: true });
    const mainItems = items.filter((item) => item.key !== "remainder");
    const coverage = Math.round(mainItems.filter((item) => item.available).length / mainItems.length * 100);
    const dominant = [...mainItems].filter((item) => item.available).sort((a, b) => Math.abs(b.value) - Math.abs(a.value))[0];
    const direction = actualChange >= 0 ? "增加" : "减少";
    return {
      available: true, currentPeriod: current.period, comparePeriod: previous.period, actualChange, explained, remainder, coverage, items,
      verdict: dominant ? `归母利润同比${direction}，当前最大可观察贡献来自“${dominant.label}”；${dominant.note}。` : `归母利润同比${direction}，但桥接字段不足。`
    };
  }

  function buildProfitQuality(records) {
    const current = records[0] || {};
    const previous = comparablePrevious(records, current) || {};
    const profitable = finite(current.netProfit) != null && finite(current.netProfit) > 0;
    const ocfRatio = profitable ? safeRatio(current.operatingCash, current.netProfit) : null;
    const recurringRatio = profitable ? safeRatio(current.deductedNetProfit, current.netProfit) : null;
    const fcfRatio = profitable ? safeRatio(current.freeCashFlowProxy, current.netProfit) : null;
    const effectiveTaxRate = safeRatio(current.incomeTax, current.totalProfit, 100);
    const minorityShare = safeRatio(current.minorityProfit, current.consolidatedNetProfit, 100);
    const receivableGrowth = changeRate(current.receivables, previous.receivables);
    const inventoryGrowth = changeRate(current.inventory, previous.inventory);
    const nonOperatingShare = safeRatio(nonOperatingImpact(current), Math.abs(current.totalProfit || 0), 100);
    const items = [
      { key: "ocf", label: "经营现金流/归母", value: ocfRatio, unit: "x", formula: profitable ? "经营现金流÷归母净利润" : "归母非正，比例N/M", tone: ocfRatio == null ? "missing" : ocfRatio >= 1 ? "positive" : ocfRatio >= .7 ? "neutral" : "negative" },
      { key: "recurring", label: "扣非/归母", value: recurringRatio, unit: "x", formula: profitable ? "扣非归母÷归母净利润" : "归母非正，比例N/M", tone: recurringRatio == null ? "missing" : recurringRatio >= .85 ? "positive" : recurringRatio >= .6 ? "neutral" : "negative" },
      { key: "fcf", label: "FCF代理/归母", value: fcfRatio, unit: "x", formula: profitable ? "(经营现金流－购建长期资产现金)÷归母" : "归母非正，比例N/M", tone: fcfRatio == null ? "missing" : fcfRatio >= .8 ? "positive" : fcfRatio >= .3 ? "neutral" : "negative" },
      { key: "tax", label: "实际税率代理", value: effectiveTaxRate, unit: "%", formula: "所得税费用÷利润总额", tone: effectiveTaxRate == null ? "missing" : effectiveTaxRate < 0 || effectiveTaxRate > 35 ? "negative" : "neutral" },
      { key: "minority", label: "少数股东利润占比", value: minorityShare, unit: "%", formula: "少数股东损益÷合并净利润", tone: minorityShare == null ? "missing" : minorityShare > 25 ? "negative" : "neutral" },
      { key: "receivableGrowth", label: "应收同比", value: receivableGrowth, unit: "%", formula: "应收票据及账款同比", tone: receivableGrowth == null ? "missing" : current.revenueYoY != null && receivableGrowth > current.revenueYoY + 15 ? "negative" : "neutral" },
      { key: "inventoryGrowth", label: "存货同比", value: inventoryGrowth, unit: "%", formula: "存货同比", tone: inventoryGrowth == null ? "missing" : current.revenueYoY != null && inventoryGrowth > current.revenueYoY + 15 ? "negative" : "neutral" },
      { key: "nonOperating", label: "非主营影响/利润总额", value: nonOperatingShare, unit: "%", formula: "投资及其他收益净额÷|利润总额|", tone: nonOperatingShare == null ? "missing" : Math.abs(nonOperatingShare) > 20 ? "negative" : "neutral" }
    ];
    const negatives = items.filter((item) => item.tone === "negative");
    const positives = items.filter((item) => item.tone === "positive");
    const verdict = !profitable ? "归母利润为负，OCF/归母、扣非/归母和FCF/归母均不适用；应优先拆解亏损来源、现金消耗和资产减值。" : negatives.length
      ? `利润质量存在${negatives.length}项需穿透：${negatives.slice(0, 3).map((item) => item.label).join("、")}。`
      : positives.length >= 2 ? "现金兑现与扣非匹配未触发明显异常，但仍需财报附注验证。" : "结构化数据未触发明显异常，证据仍不足以替代财报深读。";
    return { period: current.period || "", comparePeriod: previous.period || "", items, verdict };
  }

  function buildFinancialQuality(type, records) {
    const current = records[0] || {};
    const annual = latestAnnual(records)[0] || current;
    const metric = (key, label, value, unit, formula, tone) => ({ key, label, value: finite(value), unit, formula, tone: finite(value) == null ? "missing" : tone(finite(value)) });
    let items;
    if (type === "bank") {
      items = [
        metric("roe", "ROE", annual.roe, "%", `${annual.period || "最新年报"}加权净资产收益率`, (v) => v >= 10 ? "positive" : v >= 6 ? "neutral" : "negative"),
        metric("nim", "净息差", current.netInterestMargin, "%", "银行核心利差指标", (v) => v >= 1.8 ? "positive" : v >= 1.3 ? "neutral" : "negative"),
        metric("npl", "不良贷款率", current.nonPerformingLoan, "%", "不良贷款÷贷款总额", (v) => v <= 1.5 ? "positive" : v <= 2 ? "neutral" : "negative"),
        metric("provision", "拨备覆盖率", current.provisionCoverage, "%", "贷款损失准备÷不良贷款", (v) => v >= 150 ? "positive" : v >= 100 ? "neutral" : "negative"),
        metric("capital", "资本充足率", current.capitalAdequacy, "%", "监管资本充足率", (v) => v >= 11 ? "positive" : v >= 9 ? "neutral" : "negative"),
        metric("growth", "归母利润同比", current.profitYoY, "%", "最新披露归母同比", (v) => v >= 0 ? "neutral" : "negative"),
        metric("tax", "税率代理", current.taxRate, "%", "主要财务指标披露税率", (v) => v >= 0 && v <= 35 ? "neutral" : "negative")
      ];
    } else if (type === "broker") {
      items = [
        metric("roe", "ROE", annual.roe, "%", `${annual.period || "最新年报"}加权净资产收益率`, (v) => v >= 8 ? "positive" : v >= 5 ? "neutral" : "negative"),
        metric("margin", "净利润率", annual.netMargin, "%", `${annual.period || "最新年报"}合并净利润÷营业收入`, (v) => v >= 20 ? "positive" : v >= 10 ? "neutral" : "negative"),
        metric("risk", "风险覆盖率", current.riskCoverage, "%", "证券公司监管指标", (v) => v >= 120 ? "positive" : v >= 100 ? "neutral" : "negative"),
        metric("leverage", "资本杠杆率", current.capitalLeverage, "%", "证券公司监管指标", (v) => v >= 12 ? "positive" : v >= 8 ? "neutral" : "negative"),
        metric("growth", "归母利润同比", current.profitYoY, "%", "最新披露归母同比", (v) => v >= 0 ? "neutral" : "negative"),
        metric("tax", "税率代理", current.taxRate, "%", "主要财务指标披露税率", (v) => v >= 0 && v <= 35 ? "neutral" : "negative")
      ];
    } else {
      items = [
        metric("roe", "ROE", annual.roe, "%", `${annual.period || "最新年报"}加权净资产收益率`, (v) => v >= 10 ? "positive" : v >= 6 ? "neutral" : "negative"),
        metric("margin", "净利润率", annual.netMargin, "%", `${annual.period || "最新年报"}合并净利润÷营业收入`, (v) => v >= 8 ? "positive" : v > 0 ? "neutral" : "negative"),
        metric("solvency", "综合偿付能力", current.solvency, "%", "保险公司监管偿付能力", (v) => v >= 150 ? "positive" : v >= 100 ? "neutral" : "negative"),
        metric("growth", "归母利润同比", current.profitYoY, "%", "最新披露归母同比", (v) => v >= 0 ? "neutral" : "negative"),
        metric("tax", "税率代理", current.taxRate, "%", "主要财务指标披露税率", (v) => v >= 0 && v <= 35 ? "neutral" : "negative")
      ];
    }
    const negatives = items.filter((item) => item.tone === "negative");
    return { period: current.period || "", comparePeriod: "", items, verdict: negatives.length ? `行业资本与盈利质量触发${negatives.length}项提示：${negatives.map((item) => item.label).join("、")}。` : "按金融行业专用指标筛查，未使用普通公司的负债率、存货和OCF/净利润规则。" };
  }

  function buildFinancialAssetQuality(type, records) {
    const current = records[0] || {};
    const quality = buildFinancialQuality(type, records);
    const metrics = quality.items.map((item) => ({ ...item, available: item.value != null }));
    const flags = metrics.filter((item) => item.tone === "negative").map((item) => `${item.label}触发行业阈值提示`);
    return {
      period: current.period || "", metrics, flags,
      verdict: flags.length ? `金融行业资产与资本质量触发${flags.length}项提示。` : "按金融行业监管资本与资产质量指标筛查，未套用普通公司的净现金和存货规则。",
      limitation: type === "bank" ? "仍缺贷款行业分布、逾期迁徙率、拨备计提和资本内生补充明细。" : type === "broker" ? "仍缺自营敞口、信用业务担保比例、流动性覆盖和净资本压力测试。" : "仍缺新业务价值、投资资产久期、负债成本、综合成本率和偿付能力季度明细。"
    };
  }

  function buildCashUse(records) {
    const current = latestAnnual(records)[0] || records[0] || {};
    const items = [
      { key: "ocf", label: "经营现金净流入", value: current.operatingCash, direction: "in", category: "经营" },
      { key: "capex", label: "购建长期资产", value: current.capex, direction: "out", category: "生产/维持性投入" },
      { key: "investment", label: "投资支付现金", value: current.investmentPayments, direction: "out", category: "投资/现金管理待拆" },
      { key: "acquisition", label: "并购及子公司付款", value: current.acquisitionPayments, direction: "out", category: "并购" },
      { key: "dividend", label: "分红及利息支付", value: current.dividendsPaid, direction: "out", category: "股东与债权人回报" },
      { key: "borrow", label: "借款与发债流入", value: current.borrowings, direction: "in", category: "融资" },
      { key: "repay", label: "偿还债务", value: current.debtRepayment, direction: "out", category: "融资" },
      { key: "endCash", label: "期末现金等价物", value: current.endingCash, direction: "balance", category: "现金阶梯第一层" }
    ].map((item) => ({ ...item, available: item.value != null }));
    const fcf = current.freeCashFlowProxy;
    const investmentNeedsSplit = current.investmentPayments != null && current.capex != null && current.investmentPayments > current.capex * 1.2;
    const verdict = fcf == null ? "自由现金流代理缺少经营现金流或资本开支字段。"
      : `${current.period || "最新期"}经营现金流减购建长期资产后的FCF代理为${fcf >= 0 ? "正" : "负"}；${investmentNeedsSplit ? "投资支付现金明显高于资本开支，不能把全部投资流出都称为扩产。" : "投资流出仍需区分扩产、并购和现金管理。"}`;
    return { period: current.period || "", items, freeCashFlowProxy: fcf, investmentNeedsSplit, verdict, limitation: "未取得受限资金、定存/理财明细和母公司现金归属，现金阶梯仅为结构化筛查。" };
  }

  function buildAssetQuality(records) {
    const current = records[0] || {};
    const previous = comparablePrevious(records, current) || {};
    const assetBase = current.totalAssets;
    const equityBase = current.parentEquity || current.totalEquity;
    const metrics = [
      { key: "netCash", label: "货币资金－有息债务代理", value: current.netCashProxy, unit: "currency", formula: "货币资金－短贷－长贷－债券－一年内到期债务－租赁负债" },
      { key: "receivable", label: "应收/营收", value: safeRatio(current.receivables, current.revenue, 100), unit: "%", formula: "应收票据及账款÷当期营收" },
      { key: "inventory", label: "存货/总资产", value: safeRatio(current.inventory, assetBase, 100), unit: "%", formula: "存货÷总资产" },
      { key: "cip", label: "在建工程/总资产", value: safeRatio(current.constructionInProgress, assetBase, 100), unit: "%", formula: "在建工程÷总资产" },
      { key: "goodwill", label: "商誉/归母权益", value: safeRatio(current.goodwill, equityBase, 100), unit: "%", formula: "商誉÷归母权益" },
      { key: "deferredTax", label: "递延税资产/归母权益", value: safeRatio(current.deferredTaxAsset, equityBase, 100), unit: "%", formula: "递延所得税资产÷归母权益" },
      { key: "minorityEquity", label: "少数股东权益/总权益", value: safeRatio(current.minorityEquity, current.totalEquity, 100), unit: "%", formula: "少数股东权益÷总权益" }
    ].map((item) => ({ ...item, available: item.value != null }));
    const receivableGrowth = changeRate(current.receivables, previous.receivables);
    const inventoryGrowth = changeRate(current.inventory, previous.inventory);
    const flags = [];
    if (receivableGrowth != null && current.revenueYoY != null && receivableGrowth > current.revenueYoY + 15) flags.push(`应收增速${receivableGrowth.toFixed(1)}%高于营收增速${current.revenueYoY.toFixed(1)}%`);
    if (inventoryGrowth != null && current.revenueYoY != null && inventoryGrowth > current.revenueYoY + 15) flags.push(`存货增速${inventoryGrowth.toFixed(1)}%高于营收增速${current.revenueYoY.toFixed(1)}%`);
    if (safeRatio(current.goodwill, equityBase, 100) > 20) flags.push("商誉占归母权益比例较高");
    if (safeRatio(current.deferredTaxAsset, equityBase, 100) > 10) flags.push("递延税资产占归母权益比例较高");
    if (current.netCashProxy != null && current.netCashProxy < 0) flags.push("有息债务代理高于货币资金");
    return {
      period: current.period || "", metrics, flags,
      verdict: flags.length ? `资产质量触发${flags.length}项穿透提示：${flags.slice(0, 2).join("；")}。` : "结构化资产项目未触发高优先级异常，但受限资金、账龄、存货构成和减值测试仍未覆盖。",
      limitation: "有息债务为代理口径；未取得受限资金、账龄、存货品类、商誉测试和矿权评估附注。"
    };
  }

  function buildHistoricalScenarios(quote, records) {
    const annual = latestAnnual(records).slice(0, 5);
    const observations = annual.map((row) => ({ period: row.period, profit: firstFinite(row.deductedNetProfit, row.netProfit), basis: row.deductedNetProfit != null ? "扣非归母" : "归母" })).filter((row) => row.profit != null);
    if (observations.length < 3 || quote.marketCap == null) return { available: false, title: "历史盈利压力测试", scenarios: [], gap: "至少需要三年盈利和当前市值。" };
    const profits = observations.map((row) => row.profit).sort((a, b) => a - b);
    const values = [{ key: "bear", label: "历史低位", profit: profits[0] }, { key: "base", label: "历史中位", profit: median(profits) }, { key: "bull", label: "历史高位", profit: profits.at(-1) }];
    const scenarios = values.map((item) => ({ ...item, impliedPE: item.profit > 0 ? quote.marketCap / item.profit : null }));
    return { available: true, title: "历史盈利分布压力测试", scenarios, observations, note: "仅把最近年度扣非/归母历史分布映射到当前市值，不是未来预测或目标价。" };
  }

  function buildCycles(records, technical, type = "industrial") {
    const current = records[0] || {};
    const previous = comparablePrevious(records, current) || {};
    if (type !== "industrial") {
      const position = technical?.rangePosition;
      const profitStage = current.profitYoY == null ? "证据不足" : current.profitYoY > 20 ? "早期上行/中段" : current.profitYoY < -20 ? "早期下行" : "筑底/中段";
      return [
        { name: "资产质量周期", stage: type === "bank" && current.nonPerformingLoan != null ? "中段/待确认" : "证据不足", evidence: type === "bank" && current.nonPerformingLoan != null ? `不良贷款率${current.nonPerformingLoan.toFixed(2)}%，仍需迁徙率与拨备趋势` : "缺少行业资产质量连续明细" },
        { name: "利率/市场周期", stage: "证据不足", evidence: "缺少利率、权益市场、保费或成交量等行业领先指标" },
        { name: "资本补充周期", stage: "证据不足", evidence: "需连续资本充足率、净资本或偿付能力数据" },
        { name: "业务扩张周期", stage: "证据不足", evidence: "需贷款、投行、自营、保费或新业务价值分部数据" },
        { name: "企业利润周期", stage: profitStage, evidence: current.profitYoY == null ? "缺少归母利润同比" : `归母利润同比${current.profitYoY.toFixed(1)}%` },
        { name: "股价/估值周期", stage: position == null ? "证据不足" : position >= 80 ? "高位" : position >= 55 ? "中段" : position >= 25 ? "筑底" : "底部区间", evidence: position == null ? "缺少行情历史" : `股价位于近120日区间${position.toFixed(1)}%，未含历史PB/PE分位` }
      ];
    }
    const inventoryGrowth = changeRate(current.inventory, previous.inventory);
    const capexGrowth = changeRate(current.capex, previous.capex);
    const cipGrowth = changeRate(current.constructionInProgress, previous.constructionInProgress);
    const marginChange = rowDelta(current, previous, "grossMargin");
    const cycles = [];
    let inventoryStage = "证据不足", inventoryEvidence = "缺少同口径存货或营收增速";
    if (inventoryGrowth != null && current.revenueYoY != null) {
      if (inventoryGrowth > current.revenueYoY + 15) { inventoryStage = "早期下行"; inventoryEvidence = "存货增速显著快于营收，存在累库信号"; }
      else if (inventoryGrowth < current.revenueYoY - 15) { inventoryStage = "筑底/去库"; inventoryEvidence = "存货增速显著低于营收，存在去库信号"; }
      else { inventoryStage = "中段/待确认"; inventoryEvidence = "存货与营收增速未明显背离"; }
    }
    cycles.push({ name: "库存周期", stage: inventoryStage, evidence: inventoryEvidence });
    cycles.push({ name: "产品价格周期", stage: "证据不足", evidence: "结构化三表不披露产品ASP、现货价格和分部销量" });
    let capexStage = "证据不足", capexEvidence = "缺少同口径资本开支与在建工程";
    const capexSignal = firstFinite(capexGrowth, cipGrowth);
    if (capexSignal != null) {
      capexStage = capexSignal > 20 ? "扩张/高位" : capexSignal < -20 ? "早期下行" : "中段";
      capexEvidence = `资本开支/在建工程可观察增速约${capexSignal.toFixed(1)}%`;
    }
    cycles.push({ name: "资本开支周期", stage: capexStage, evidence: capexEvidence });
    cycles.push({ name: "有效产能周期", stage: "证据不足", evidence: "缺少分资产正式投产、运行率、产量和销量" });
    let profitStage = "证据不足", profitEvidence = "缺少利润同比或毛利率变化";
    if (current.profitYoY != null) {
      profitStage = current.profitYoY > 20 && (marginChange == null || marginChange >= 0) ? "早期上行/中段" : current.profitYoY < -20 ? "早期下行" : "筑底/中段";
      profitEvidence = `归母同比${current.profitYoY.toFixed(1)}%${marginChange == null ? "" : `，毛利率变化${marginChange.toFixed(1)}个百分点`}`;
    }
    cycles.push({ name: "企业利润周期", stage: profitStage, evidence: profitEvidence });
    const position = technical?.rangePosition;
    cycles.push({ name: "股价/估值周期", stage: position == null ? "证据不足" : position >= 80 ? "高位" : position >= 55 ? "中段" : position >= 25 ? "筑底" : "底部区间", evidence: position == null ? "缺少行情历史" : `股价位于近120日区间${position.toFixed(1)}%，未含历史估值分位` });
    return cycles;
  }

  function buildDeepAnalysis(quote, fundamentals, bars, information) {
    const records = fundamentals?.records || [];
    const current = records[0] || {};
    const annual = latestAnnual(records);
    const type = quote.companyType || companyType(quote.industry);
    const technical = (bars?.bars || bars || []).length ? technicalMetrics(bars?.bars || bars) : null;
    const bridge = buildProfitBridge(records);
    const quality = type === "industrial" ? buildProfitQuality(records) : buildFinancialQuality(type, records);
    const cashUse = buildCashUse(records);
    if (type !== "industrial") {
      cashUse.verdict = "金融企业现金流量表受客户资金、存贷款、自营投资或保险负债影响，不使用普通公司的OCF/净利润与FCF规则判断质量。";
      cashUse.limitation = "仅展示原始现金流项目；需结合监管资本、资产负债久期、流动性和业务分部分析。";
    }
    const assetQuality = type === "industrial" ? buildAssetQuality(records) : buildFinancialAssetQuality(type, records);
    const scenarios = buildHistoricalScenarios(quote, records);
    const cycles = buildCycles(records, technical, type);
    const coverageFields = type === "industrial"
      ? ["revenue", "operatingCost", "netProfit", "deductedNetProfit", "operatingCash", "grossProfit", "salesExpense", "managementExpense", "researchExpense", "financeExpense", "totalProfit", "incomeTax", "minorityProfit", "cash", "receivables", "inventory", "totalAssets", "totalLiabilities", "parentEquity", "minorityEquity", "interestDebt", "capex", "investmentPayments", "dividendsPaid"]
      : type === "bank" ? ["revenue", "netProfit", "deductedNetProfit", "roe", "netInterestMargin", "nonPerformingLoan", "provisionCoverage", "capitalAdequacy", "totalAssets", "totalEquity", "incomeTax", "minorityProfit"]
        : type === "broker" ? ["revenue", "netProfit", "deductedNetProfit", "roe", "netMargin", "riskCoverage", "capitalLeverage", "totalAssets", "totalEquity", "incomeTax", "minorityProfit"]
          : ["revenue", "netProfit", "deductedNetProfit", "roe", "netMargin", "solvency", "totalAssets", "totalEquity", "incomeTax", "minorityProfit"];
    const fieldCoverage = Math.round(coverageFields.filter((key) => current[key] != null).length / coverageFields.length * 100);
    const statementCount = Object.values(fundamentals?.statementCoverage || {}).filter(Boolean).length;
    const evidenceCompleteness = Math.round(fieldCoverage * .75 + statementCount / 4 * 25);
    const level = evidenceCompleteness >= 80 ? "结构化穿透·中等证据" : evidenceCompleteness >= 60 ? "穿透筛查·有限证据" : "证据不足";
    const ocfItem = quality.items.find((item) => item.key === "ocf");
    const recurringItem = quality.items.find((item) => item.key === "recurring");
    const cashQuality = type !== "industrial" ? "按金融行业资本与资产质量判断" : current.netProfit <= 0 ? "归母亏损，现金比率不适用" : ocfItem?.value == null ? "现金兑现待验证" : ocfItem.value >= 1 ? "现金兑现较强" : ocfItem.value >= .7 ? "现金兑现一般" : "利润与现金存在缺口";
    const recurringQuality = type !== "industrial" ? (quality.items.filter((item) => item.tone === "negative").length ? "行业指标存在提示" : "行业核心指标未见明显异常") : current.netProfit <= 0 ? "归母亏损，扣非比率不适用" : recurringItem?.value == null ? "扣非口径缺失" : recurringItem.value >= .85 ? "扣非匹配较好" : "非经常影响需穿透";
    const trend = current.profitYoY == null ? "利润趋势证据不足" : current.profitYoY > 20 ? "利润处于明显上行期" : current.profitYoY >= 0 ? "利润温和增长" : "利润同比承压";
    const valuationText = quote.pe > 0 ? `当前PE ${quote.pe.toFixed(1)}倍、PB ${quote.pb == null ? "缺失" : `${quote.pb.toFixed(1)}倍`}` : `当前PE不适用、PB ${quote.pb == null ? "缺失" : `${quote.pb.toFixed(1)}倍`}`;
    const isFinancial = type !== "industrial";
    const qualityHeadline = !isFinancial && current.netProfit <= 0 ? "归母亏损，现金与扣非比率N/M" : `${cashQuality}＋${recurringQuality}`;
    const oneLineVerdict = `${quote.name || quote.symbol}当前呈现“${qualityHeadline}＋${trend}”；${valuationText}，但这仍是结构化穿透筛查，${isFinancial ? "业务分部、监管资本和风险资产" : "分部价量本、现金归属和项目经济性"}必须回到原始财报验证。`;
    const fiveAnswers = [
      { question: "靠什么赚钱", status: "部分覆盖", answer: `最新披露期营收${current.revenue == null ? "缺失" : "已取得"}、毛利率${current.grossMargin == null ? "缺失" : `${current.grossMargin.toFixed(1)}%`}；结构化数据能看总量，不能证明具体分部利润池。`, evidence: "利润表/主要财务指标" },
      { question: "盈利能否持续", status: annual.length >= 3 ? "部分覆盖" : "证据不足", answer: `${trend}；近年毛利、扣非、现金流和资产负债可追踪，但产品价格、有效产能与单位成本缺失。`, evidence: "多年财务序列＋六周期规则" },
      { question: "利润是否真实", status: isFinancial ? (quality.items.some((item) => item.value != null) ? "部分覆盖" : "证据不足") : (ocfItem?.value != null ? "部分覆盖" : "证据不足"), answer: `${cashQuality}，${recurringQuality}。所得税、减值、投资收益与少数股东已纳入利润桥。`, evidence: isFinancial ? "利润桥＋行业资本/资产质量指标" : "利润桥＋现金流量表" },
      { question: "增长来自哪里", status: "部分覆盖", answer: `${current.revenueYoY == null ? "营收同比缺失" : `营收同比${current.revenueYoY.toFixed(1)}%`}，${current.profitYoY == null ? "利润同比缺失" : `归母同比${current.profitYoY.toFixed(1)}%`}；无法仅凭三表把增长归因到价格、销量、产能或并购。`, evidence: "同比数据＋资本开支/在建工程" },
      { question: "当前价格是否合理", status: scenarios.available ? "部分覆盖" : "证据不足", answer: `${valuationText}；仅提供历史盈利压力测试，不生成目标价，同行、正常化盈利和SOTP仍缺。`, evidence: "市场数据＋历史年度盈利" }
    ];
    const businessReality = isFinancial ? [
      { metric: "盈利与资本", reality: quality.verdict, implication: "盈利增长必须与监管资本和风险资产扩张匹配", alternative: "会计估值、准备金或市场行情可造成单期波动", next: "核对监管指标、风险加权资产和资本内生补充" },
      { metric: "资产质量", reality: assetQuality.verdict, implication: "决定未来信用成本、赔付或自营损益压力", alternative: "期末指标可能受处置、重分类或市场价格影响", next: assetQuality.limitation },
      { metric: "利润归属", reality: current.minorityProfit == null ? "证据不足" : "少数股东损益已纳入桥接", implication: "合并利润不必然全部属于普通股股东", alternative: "并表范围变化会改变同比", next: "核对子公司权益比例、资本补充与分红归属" },
      { metric: "估值与周期", reality: valuationText, implication: "金融股需把PB与可持续ROE、资本质量联动", alternative: "低PB可能反映资产质量或盈利下修", next: "跟踪ROE、监管资本、资产质量与历史PB区间" }
    ] : [
      { metric: "利润与现金", reality: cashQuality, implication: ocfItem?.value >= 1 ? "当前利润有现金支持" : "需检查应收、存货与营运资本", alternative: "单期营运资本释放或支付节奏也会抬高OCF", next: "核对现金流附注和连续报告期" },
      { metric: "应收与收入", reality: quality.items.find((item) => item.key === "receivableGrowth")?.tone === "negative" ? "回款可能弱于收入确认" : "未见显著背离或数据不足", implication: "影响收入质量和坏账风险", alternative: "票据结算、期末时点或并表变化可能造成偏差", next: "核对账龄、票据、前五客户和期后回款" },
      { metric: "存货与收入", reality: quality.items.find((item) => item.key === "inventoryGrowth")?.tone === "negative" ? "产销或价格可能承压" : "未见显著背离或数据不足", implication: "影响成本递延、跌价和现金占用", alternative: "备货、扩产或并表也会增加存货", next: "核对分产品数量、单位成本、库龄和期后销售" },
      { metric: "现金与债务", reality: current.netCashProxy == null ? "证据不足" : current.netCashProxy >= 0 ? "货币资金高于有息债务代理" : "有息债务代理高于货币资金", implication: "决定流动性缓冲与资本配置空间", alternative: "货币资金可能受限或归属少数股东", next: "核对受限资金、定存、财务公司与母公司可分配现金" }
    ];
    const hardGaps = isFinancial ? [
      { title: "业务分部与风险资产", reason: "结构化三表不足以拆分贷款/自营/投行/保险业务的真实利润池与风险敞口", route: "公司年报分部表、监管指标、风险管理和投资组合附注" },
      { title: "资产质量迁徙", reason: "缺少逾期迁徙、重组资产、信用成本、赔付或自营压力测试", route: "资产质量、准备金、担保品、赔付与市场风险附注" },
      { title: "资本内生补充与分红", reason: "合并权益不等于可自由分配资本", route: "核心资本/净资本/偿付能力、风险加权资产和分红约束" },
      { title: "管理层可信度与治理", reason: "结构化接口没有五年承诺、关联交易细节和资本配置解释", route: "交易所问询、公告、投资者交流、年度董事会报告" },
      { title: "行业周期与同业口径", reason: "缺少利率、成交、保费、信用和同业风险调整收益指标", route: "监管与行业一手数据＋3—5家同类金融机构披露" },
      { title: "交叉估值与隐含预期", reason: "没有正常化ROE、资产质量压力测试和历史PB/PE统一口径", route: "冻结股价与股本后建立PB-ROE、股息和资本充足率模型" }
    ] : [
      { title: "分部价量本与权益产销", reason: "免费结构化三表不含产品ASP、销量、单位成本、产能利用率和经济权益", route: "公司年报分部表、产销量表、项目公告与投资者交流原文" },
      { title: "库存调整生产成本", reason: "缺少分产品期初/期末库存成本和产量", route: "财报存货附注＋分产品产量、销量和库存数量" },
      { title: "现金归属与可支配性", reason: "货币资金不等于普通股股东可分配现金", route: "受限资金、定存理财、财务公司、母公司报表和少数股东附注" },
      { title: "管理层可信度与治理", reason: "结构化接口没有五年承诺、关联交易细节和资本配置解释", route: "交易所问询、公告、投资者交流、年度董事会报告" },
      { title: "行业周期与同行成本曲线", reason: "缺少产品价格、供需、有效产能和同口径成本", route: "行业一手数据＋3—5家可比公司原始披露" },
      { title: "交叉估值与隐含预期", reason: "没有分部正常化利润、可靠EBITDA、受限现金和同行统一口径", route: "冻结股价与股本后建立PE/PB/EV-EBITDA/FCF或SOTP模型" }
    ];
    const tracking = isFinancial ? [
      "下一报告期核对ROE变化来自净利率、资产周转还是杠杆/资本消耗",
      "跟踪不良与拨备、净资本与风险覆盖或偿付能力等行业核心指标",
      "拆分收入和利润：利息、手续费、自营、承保、投资及一次性项目",
      "核对风险资产、信用成本、赔付、担保品和流动性压力变化",
      "跟踪资本内生补充、再融资、分红约束和普通股股东回报",
      "若利润增长显著快于收入，检查减值、估值变动、税项和并表贡献",
      "比较当前PB/PE与可持续ROE、资产质量及历史同业区间",
      "阅读最新重大公告原文，验证监管、诉讼和治理事项是否改变结论"
    ] : [
      "下一报告期核对毛利变化能否由价格、销量、单位成本和产品结构解释",
      "跟踪经营现金流/归母、扣非/归母及FCF代理是否连续两期恶化",
      "核对应收和存货增速是否持续快于营收，并检查账龄、库龄和减值",
      "拆分投资支付现金：资本开支、并购、理财、定存及其他投资各是多少",
      "核对有息债务、受限资金、少数股东现金归属和普通股分红条件",
      "逐项目记录审批、建设、调试、量产、稳定销售和现金回收状态",
      "若利润增长显著快于营收，检查税项、减值、投资收益和并表贡献",
      "阅读最新重大公告原文，验证风险关键词是否改变利润、现金流或估值前提"
    ];
    const falsification = isFinancial ? [
      { thesis: "盈利与监管资本匹配", soft: "ROE上升但资本指标下降", hard: "核心资本/净资本/偿付能力跌破监管安全边际", frequency: "每季" },
      { thesis: "资产质量可控", soft: "不良、信用成本或赔付率上升", hard: "连续两期恶化并显著侵蚀拨备、净资本或偿付能力", frequency: "每季" },
      { thesis: "利润增长可持续", soft: "扣非增速落后或投资收益占比上升", hard: "核心业务收入下降且扣非利润连续转弱", frequency: "每季" },
      { thesis: "低估值不是价值陷阱", soft: "PB下降伴随ROE下修", hard: "资产质量恶化、再融资稀释或分红能力结构性下降", frequency: "半年/年度" }
    ] : [
      { thesis: "利润具有现金支持", soft: "OCF/归母连续下降", hard: "连续两期低于0.7且应收/存货同步恶化", frequency: "每季" },
      { thesis: "主营改善可持续", soft: "毛利率下降或扣非增速落后", hard: "毛利率连续两期下降超过5个百分点且扣非转负", frequency: "每季" },
      { thesis: "资产负债表提供安全垫", soft: "净现金代理收缩", hard: "有息债务超过货币资金且利息保障明显恶化", frequency: "每季" },
      { thesis: "增长没有依赖资产堆积", soft: "应收/存货/CIP快于营收", hard: "相关资产连续两期高增并伴随减值或OCF恶化", frequency: "每季" }
    ];
    const lenses = [
      { name: "质量视角", stance: quality.items.filter((item) => item.tone === "negative").length ? "谨慎验证" : "中性偏正", basis: quality.verdict },
      { name: "价值视角", stance: scenarios.available ? "需结合正常化盈利" : "证据不足", basis: `${valuationText}；单一低PE不等于便宜。` },
      { name: "周期视角", stance: cycles.find((item) => item.name === "企业利润周期")?.stage || "证据不足", basis: cycles.find((item) => item.name === "企业利润周期")?.evidence || "" },
      { name: "风险经理", stance: assetQuality.flags.length ? "存在红旗" : "未触发高优先级红旗", basis: assetQuality.verdict },
      { name: "最强反方", stance: "结论待证伪", basis: hardGaps[0].reason + "，总量改善可能掩盖分部与归属问题。" }
    ];
    const checklist = [
      ["五个核心问题", "部分覆盖", "已按结构化数据回答，不能替代完整研报"],
      ["商业模式、分部与利润池", "证据不足", "缺少分部价量本和客户成本结构"],
      ["五年三表与财务质量", annual.length >= 5 ? "已覆盖" : annual.length >= 3 ? "部分覆盖" : "证据不足", `可用年报${annual.length}期`],
      ["利润桥、税项与少数股东", bridge.available ? "部分覆盖" : "证据不足", bridge.available ? `桥接字段覆盖${bridge.coverage}%` : bridge.gap],
      ["现金桥与资金用途", cashUse.items.filter((item) => item.available).length >= 5 ? "部分覆盖" : "证据不足", cashUse.limitation],
      [isFinancial ? "行业资本与资产质量" : "资产质量与现金阶梯", isFinancial ? (assetQuality.metrics.some((item) => item.available) ? "部分覆盖" : "证据不足") : (current.cash != null && current.interestDebt != null ? "部分覆盖" : "证据不足"), assetQuality.limitation],
      [isFinancial ? "业务分部与风险调整收益" : "库存调整成本与单位经济", isFinancial ? "证据不足" : "证据不足", isFinancial ? "缺少业务分部、风险资产和资本占用" : "缺少分产品库存成本、产量和销量"],
      ["行业、同行与六周期", "部分覆盖", "财务/股价周期可观察，产品与产能周期缺口较大"],
      ["治理、管理层与利益归属", "证据不足", "需原始公告与五年承诺样本"],
      ["三年三情景模型", scenarios.available ? "部分覆盖" : "证据不足", "当前仅历史盈利压力测试，不是预测"],
      ["交叉估值与安全边际", quote.pe != null || quote.pb != null ? "部分覆盖" : "证据不足", "缺少正常化盈利、同行和SOTP/DCF"],
      ["反证、证伪与跟踪", "已覆盖", "由固定规则生成，需随原始披露更新"],
      ["来源与公式版本", "已覆盖", `东方财富结构化披露；公式 deep-analysis-v1；${fundamentals?.fetchedAt || ""}`]
    ].map(([module, status, note]) => ({ module, status, note }));
    return {
      symbol: quote.symbol, version: "deep-analysis-v1", calculatedAt: nowISO(), reportDate: current.period || fundamentals?.reportDate || "",
      level, evidenceCompleteness, reportScope: "结构化穿透筛查（非完整研报）", oneLineVerdict, fiveAnswers,
      bridge, quality, cashUse, assetQuality, scenarios, cycles, businessReality, falsification, lenses, tracking,
      evidenceGaps: hardGaps, checklist,
      source: { label: fundamentals?.source || "结构化财务披露", fetchedAt: fundamentals?.fetchedAt || "", statementCoverage: fundamentals?.statementCoverage || {}, informationDate: information?.reportDate || "" }
    };
  }

  function buildScores(quote, fundamentals, bars, information) {
    const type = quote.companyType || companyType(quote.industry);
    const records = fundamentals?.records || [];
    const annual = latestAnnual(records).slice(0, 5);
    const current = records[0] || annual[0] || {};
    const latestYear = annual[0] || current;
    const oldest = annual[Math.min(annual.length - 1, 3)] || {};
    const tech = technicalMetrics(bars?.bars || bars || []);
    const closes = tech.bars.map((row) => row.close);
    const fPct = (value) => `${value.toFixed(1)}%`, fX = (value) => `${value.toFixed(2)}x`, fNum = (value) => value.toFixed(2);
    const cashRatio = latestYear.netProfit > 0 && latestYear.operatingCash != null ? latestYear.operatingCash / latestYear.netProfit : null;
    const accrual = latestYear.totalAssets > 0 && latestYear.netProfit != null && latestYear.operatingCash != null ? (latestYear.netProfit - latestYear.operatingCash) / latestYear.totalAssets * 100 : null;
    const marginStd = standardDeviation(annual.map((row) => row.grossMargin).filter((value) => value != null));
    const revenueCagr = cagr(oldest.revenue, latestYear.revenue, Math.max(1, annual.indexOf(oldest)));
    const profitCagr = cagr(oldest.netProfit, latestYear.netProfit, Math.max(1, annual.indexOf(oldest)));
    const riskWords = /风险提示|立案|处罚|退市|诉讼|减持|预亏|问询|担保/;
    const riskNotices = (information?.items || []).filter((item) => item.type === "公告" && riskWords.test(item.title)).length;

    let qualityRules;
    if (type === "bank") {
      qualityRules = [
        makeRule("净资产收益率（年报）", latestYear.roe, (v) => v >= 15 ? 24 : v >= 10 ? 18 : v >= 7 ? 12 : v > 0 ? 6 : 0, 24, fPct, "年报≥10%较好"),
        makeRule("净息差", current.netInterestMargin, (v) => v >= 2.2 ? 22 : v >= 1.8 ? 16 : v >= 1.4 ? 9 : 3, 22, fPct, "≥1.8%较好"),
        makeRule("不良贷款率", current.nonPerformingLoan, (v) => v <= 1 ? 20 : v <= 1.5 ? 14 : v <= 2 ? 8 : 2, 20, fPct, "≤1.5%较好"),
        makeRule("拨备覆盖率", current.provisionCoverage, (v) => v >= 250 ? 18 : v >= 150 ? 13 : v >= 100 ? 7 : 2, 18, fPct, "≥150%较好"),
        makeRule("资本充足率", current.capitalAdequacy, (v) => v >= 14 ? 16 : v >= 11 ? 11 : v >= 9 ? 6 : 1, 16, fPct, "≥11%较好")
      ];
    } else if (type === "broker") {
      qualityRules = [
        makeRule("净资产收益率（年报）", latestYear.roe, (v) => v >= 12 ? 30 : v >= 8 ? 22 : v >= 5 ? 13 : v > 0 ? 6 : 0, 30, fPct, "年报≥8%较好"),
        makeRule("净利润率（年报）", latestYear.netMargin, (v) => v >= 35 ? 25 : v >= 20 ? 18 : v >= 10 ? 10 : v > 0 ? 5 : 0, 25, fPct, "年报≥20%较好"),
        makeRule("风险覆盖率", current.riskCoverage, (v) => v >= 200 ? 25 : v >= 120 ? 18 : v >= 100 ? 10 : 2, 25, fPct, "≥120%较好"),
        makeRule("资本杠杆率", current.capitalLeverage, (v) => v >= 20 ? 20 : v >= 12 ? 14 : v >= 8 ? 8 : 2, 20, fPct, "≥12%较好")
      ];
    } else if (type === "insurance") {
      qualityRules = [
        makeRule("净资产收益率（年报）", latestYear.roe, (v) => v >= 15 ? 35 : v >= 10 ? 25 : v >= 6 ? 15 : v > 0 ? 7 : 0, 35, fPct, "年报≥10%较好"),
        makeRule("综合偿付能力", current.solvency, (v) => v >= 200 ? 35 : v >= 150 ? 25 : v >= 100 ? 12 : 2, 35, fPct, "≥150%较好"),
        makeRule("净利润率（年报）", latestYear.netMargin, (v) => v >= 15 ? 30 : v >= 8 ? 20 : v > 0 ? 10 : 0, 30, fPct, "年报≥8%较好")
      ];
    } else {
      qualityRules = [
        makeRule("经营现金流/净利润", cashRatio, (v) => v >= 1.1 ? 20 : v >= .8 ? 15 : v >= .5 ? 8 : v >= 0 ? 3 : 0, 20, fX, "≥0.8x较好"),
        makeRule("净资产收益率", latestYear.roe, (v) => v >= 15 ? 20 : v >= 10 ? 15 : v >= 6 ? 10 : v > 0 ? 5 : 0, 20, fPct, "≥10%较好"),
        makeRule("毛利率稳定度", marginStd, (v) => v <= 3 ? 20 : v <= 7 ? 14 : v <= 12 ? 8 : 3, 20, (v) => `σ ${v.toFixed(1)}`, "波动≤7较好"),
        makeRule("资产负债率", latestYear.debtRatio, (v) => v <= 35 ? 20 : v <= 50 ? 14 : v <= 65 ? 8 : 2, 20, fPct, "≤50%较好"),
        makeRule("应计利润/总资产", accrual, (v) => v <= 0 ? 20 : v <= 5 ? 15 : v <= 10 ? 8 : 2, 20, fPct, "≤5%较好")
      ];
    }

    const quality = dimension("quality", "盈利质量", type === "industrial" ? "现金兑现与资产质量" : "行业资本与盈利质量", 25, qualityRules);
    const growth = dimension("growth", "成长", "收入、利润与稳定性", 20, [
      makeRule("三年营收复合增速", revenueCagr, (v) => v >= 20 ? 25 : v >= 10 ? 19 : v >= 3 ? 12 : v >= 0 ? 7 : 1, 25, fPct, "≥10%较好"),
      makeRule("三年利润复合增速", profitCagr, (v) => v >= 25 ? 25 : v >= 12 ? 19 : v >= 3 ? 11 : v >= 0 ? 6 : 0, 25, fPct, "≥12%较好"),
      makeRule("最新营收同比", current.revenueYoY, (v) => v >= 20 ? 25 : v >= 10 ? 19 : v >= 0 ? 11 : v >= -10 ? 5 : 0, 25, fPct, "≥10%较好"),
      makeRule("最新利润同比", current.profitYoY, (v) => v >= 25 ? 25 : v >= 10 ? 18 : v >= 0 ? 11 : v >= -20 ? 4 : 0, 25, fPct, "≥10%较好")
    ]);

    const valuationRules = type === "bank" || type === "broker" || type === "insurance" ? [
      makeRule("市净率", quote.pb, (v) => v <= .7 ? 45 : v <= 1 ? 35 : v <= 1.5 ? 22 : v <= 2.5 ? 10 : 3, 45, fX, "金融股PB≤1.5x较合理"),
      makeRule("市盈率", quote.pe > 0 ? quote.pe : null, (v) => v <= 10 ? 35 : v <= 18 ? 27 : v <= 30 ? 15 : 5, 35, fX, "PE≤18x较合理"),
      makeRule("PB/ROE匹配", quote.pb != null && latestYear.roe > 0 ? quote.pb / latestYear.roe * 100 : null, (v) => v <= 8 ? 20 : v <= 15 ? 14 : v <= 25 ? 8 : 2, 20, fNum, "使用最新年报ROE")
    ] : [
      makeRule("市盈率", quote.pe > 0 ? quote.pe : null, (v) => v <= 15 ? 35 : v <= 25 ? 27 : v <= 40 ? 15 : v <= 70 ? 7 : 2, 35, fX, "PE≤25x较合理"),
      makeRule("市净率", quote.pb, (v) => v <= 1.5 ? 25 : v <= 3 ? 18 : v <= 5 ? 9 : 3, 25, fX, "PB≤3x较合理"),
      makeRule("盈利收益率", quote.pe > 0 ? 100 / quote.pe : null, (v) => v >= 8 ? 25 : v >= 5 ? 19 : v >= 3 ? 10 : 3, 25, fPct, "≥5%较好"),
      makeRule("PB/ROE匹配", quote.pb != null && latestYear.roe > 0 ? quote.pb / latestYear.roe * 100 : null, (v) => v <= 12 ? 15 : v <= 20 ? 10 : v <= 35 ? 5 : 1, 15, fNum, "越低越有利")
    ];
    const valuation = dimension("valuation", "估值", "当前价格与基本面匹配", 20, valuationRules);

    const latest = tech.latest;
    const technical = dimension("technical", "技术", "趋势、动量与位置", 20, [
      makeRule("均线排列", latest?.ma60 != null ? latest.close : null, () => latest.close > latest.ma5 && latest.ma5 > latest.ma10 && latest.ma10 > latest.ma20 && latest.ma20 > latest.ma60 ? 25 : latest.close > latest.ma20 ? 17 : latest.close > latest.ma60 ? 10 : 3, 25, (v) => latest.close > latest.ma20 ? "价格在MA20上" : "价格在MA20下", "多头排列最佳"),
      makeRule("MACD动量", latest?.histogram, (v) => v > 0 && latest.dif > latest.dea ? 20 : v > 0 ? 14 : latest.dif > latest.dea ? 9 : 3, 20, fNum, "DIF>DEA且柱体为正"),
      makeRule("RSI14", latest?.rsi, (v) => v >= 45 && v <= 65 ? 20 : v >= 35 && v <= 75 ? 14 : v < 30 ? 8 : 5, 20, fPct, "45–65较健康"),
      makeRule("120日价格位置", tech.rangePosition, (v) => v >= 55 && v <= 85 ? 20 : v >= 35 && v <= 95 ? 14 : 7, 20, fPct, "55–85%趋势较强"),
      makeRule("年化波动率", tech.volatility, (v) => v <= 25 ? 15 : v <= 40 ? 10 : v <= 60 ? 5 : 2, 15, fPct, "≤40%较稳")
    ]);

    const risk = dimension("risk", "风险", "分数越高风险越大", 15, [
      makeRule("近一年最大回撤", tech.drawdown, (v) => v >= 45 ? 25 : v >= 30 ? 18 : v >= 18 ? 10 : 4, 25, fPct, "越高风险越大"),
      makeRule("年化波动率", tech.volatility, (v) => v >= 60 ? 20 : v >= 40 ? 14 : v >= 25 ? 8 : 3, 20, fPct, "越高风险越大"),
      makeRule(type === "industrial" ? "资产负债率" : "资本约束代理", type === "industrial" ? latestYear.debtRatio : (type === "bank" ? current.capitalAdequacy : type === "insurance" ? current.solvency : current.riskCoverage),
        (v) => type === "industrial" ? (v >= 75 ? 20 : v >= 60 ? 14 : v >= 45 ? 8 : 3) : (v <= 100 ? 20 : v <= 130 ? 12 : v <= 180 ? 7 : 3), 20, fPct, "按行业反向判断"),
      makeRule("最新利润同比", current.profitYoY, (v) => v <= -50 ? 15 : v < 0 ? 9 : 2, 15, fPct, "下降越多风险越高"),
      makeRule("现金流缺口", type === "industrial" ? cashRatio : null, (v) => v < 0 ? 10 : v < .5 ? 8 : v < .8 ? 5 : 1, 10, fX, "普通公司适用"),
      makeRule("重大风险公告数", riskNotices, (v) => v >= 5 ? 10 : v >= 2 ? 7 : v >= 1 ? 4 : 1, 10, (v) => `${v}条`, "近20条公告关键词")
    ], true);

    const dimensions = [quality, growth, valuation, technical, risk];
    const totalMax = dimensions.reduce((sum, item) => sum + item.weight, 0);
    const availableWeight = dimensions.filter((item) => item.value != null).reduce((sum, item) => sum + item.weight, 0);
    const completeness = dimensions.reduce((sum, item) => sum + item.completeness * item.weight / totalMax, 0);
    const overall = completeness >= 70 && availableWeight === totalMax ? dimensions.reduce((sum, item) => sum + (item.inverse ? 100 - item.value : item.value) * item.weight / 100, 0) : null;
    return {
      symbol: quote.symbol, template: type, dimensions, overall: overall == null ? null : Math.round(overall), rawOverall: overall,
      completeness: Math.round(completeness), calculatedAt: nowISO(), technical: tech,
      missing: dimensions.flatMap((item) => item.rules.filter((rule) => !rule.available).map((rule) => `${item.label}·${rule.label}`))
    };
  }

  function buildRiskSignals(research) {
    const { quote, fundamentals, scores, information, analysis } = research;
    const latest = fundamentals?.records?.[0] || {};
    const signals = [];
    if (latest.profitYoY != null && latest.profitYoY < 0) signals.push({ tone: "warning", title: "利润同比下降", text: `最新披露归母利润同比 ${latest.profitYoY.toFixed(1)}%。`, source: "财务规则" });
    if (latest.debtRatio != null && quote.companyType === "industrial" && latest.debtRatio > 65) signals.push({ tone: "warning", title: "杠杆水平偏高", text: `资产负债率 ${latest.debtRatio.toFixed(1)}%，需跟踪偿债与现金流。`, source: "财务规则" });
    if (scores?.technical?.drawdown > 30) signals.push({ tone: "warning", title: "历史回撤较大", text: `近一年最大回撤约 ${scores.technical.drawdown.toFixed(1)}%。`, source: "技术规则" });
    const riskItem = (information?.items || []).find((item) => /风险提示|立案|处罚|退市|诉讼|预亏|问询/.test(item.title));
    if (riskItem) signals.push({ tone: "warning", title: "公告风险关键词", text: riskItem.title, source: riskItem.source });
    const qualityFlag = analysis?.quality?.items?.find((item) => item.tone === "negative");
    if (qualityFlag) signals.push({ tone: "warning", title: `利润质量：${qualityFlag.label}`, text: qualityFlag.formula, source: "穿透规则" });
    const assetFlag = analysis?.assetQuality?.flags?.[0];
    if (assetFlag) signals.push({ tone: "warning", title: "资产质量穿透提示", text: assetFlag, source: "三表勾稽" });
    if (!signals.length) signals.push({ tone: "neutral", title: "未触发高优先级规则", text: "这不代表没有风险，仍需阅读最新财报和公告原文。", source: "规则引擎" });
    return signals.slice(0, 6);
  }

  async function getCachedResearch(symbol) {
    const normalized = normalizeSymbol(symbol);
    const [quote, bars, fundamentals, information, scores, analysis, stock] = await Promise.all([
      dbGet("quotes", normalized), dbGet("bars", normalized), dbGet("fundamentals", normalized),
      dbGet("information", normalized), dbGet("scores", normalized), dbGet("analyses", normalized), dbGet("stocks", normalized)
    ]);
    if (!quote && !bars && !fundamentals) return null;
    let resolvedScores = scores;
    if (quote && fundamentals && bars && !scores?.technical?.bars?.some((row) => row.bollUpper != null)) {
      resolvedScores = buildScores(quote, fundamentals, bars, information);
      await dbPut("scores", resolvedScores);
    }
    const resolvedAnalysis = analysis || (quote && fundamentals && bars ? buildDeepAnalysis(quote, fundamentals, bars, information) : null);
    const research = { symbol: normalized, stock, quote, bars, fundamentals, information, scores: resolvedScores, analysis: resolvedAnalysis, cached: true };
    research.signals = buildRiskSignals(research);
    return research;
  }

  async function refreshResearch(symbol) {
    const normalized = normalizeSymbol(symbol);
    if (!normalized) throw new Error("证券代码无效");
    const cached = await getCachedResearch(normalized);
    const quoteResult = await Promise.allSettled([fetchQuote(normalized), fetchBars(normalized), fetchFundamentals(normalized)]);
    const quote = quoteResult[0].status === "fulfilled" ? quoteResult[0].value : cached?.quote;
    const bars = quoteResult[1].status === "fulfilled" ? quoteResult[1].value : cached?.bars;
    const fundamentals = quoteResult[2].status === "fulfilled" ? quoteResult[2].value : cached?.fundamentals;
    if (!quote || !bars || !fundamentals) {
      const failures = quoteResult.filter((item) => item.status === "rejected").map((item) => item.reason?.message || item.reason);
      throw new Error(`必要数据不足：${failures.join("；")}`);
    }
    if (fundamentals.name) quote.name = fundamentals.name;
    quote.tradeDate = bars.reportDate || quote.tradeDate;
    const inferredType = companyType(fundamentals.orgType || "");
    if (inferredType !== "industrial") {
      quote.companyType = inferredType;
      if (!quote.industry || quote.industry === "未分类") quote.industry = fundamentals.orgType;
    }
    const annualRecord = fundamentals.records?.find((row) => /年报/.test(row.reportType));
    const latestRecord = fundamentals.records?.[0];
    if (quote.pe == null && quote.price > 0 && annualRecord?.eps > 0) {
      quote.pe = quote.price / annualRecord.eps;
      quote.peSource = "最新年报EPS推算";
    }
    if (quote.pb == null && quote.price > 0 && latestRecord?.bps > 0) {
      quote.pb = quote.price / latestRecord.bps;
      quote.pbSource = "最新披露每股净资产推算";
    }
    if (quote.marketCap == null && quote.price > 0 && latestRecord?.totalShare > 0) {
      quote.marketCap = quote.price * latestRecord.totalShare;
    }
    const infoResult = await Promise.allSettled([fetchInformation(normalized, quote.name)]);
    const information = infoResult[0].status === "fulfilled" ? infoResult[0].value : cached?.information || { symbol: normalized, items: [], source: "暂无", fetchedAt: nowISO(), errors: [infoResult[0].reason?.message || "资讯不可用"] };
    if (!quote.industry || quote.industry === "未分类") {
      quote.industry = information.items?.find((item) => item.industry)?.industry || (fundamentals.orgType !== "通用" ? fundamentals.orgType : "未分类");
    }
    const scores = buildScores(quote, fundamentals, bars, information);
    const analysis = buildDeepAnalysis(quote, fundamentals, bars, information);
    const stock = { symbol: normalized, code: normalized.slice(0, 6), market: normalized.slice(-2), name: quote.name, industry: quote.industry, companyType: quote.companyType, fetchedAt: nowISO() };
    const errors = [
      ...quoteResult.flatMap((item, index) => item.status === "rejected" ? [["行情", "K线", "财务"][index] + ":" + (item.reason?.message || item.reason)] : []),
      ...(fundamentals.errors || []).map((error) => `财务明细:${error}`),
      ...(information.errors || [])
    ];
    const stale = quoteResult.some((item) => item.status === "rejected") || Boolean(fundamentals.errors?.length);
    await Promise.all([
      dbPut("stocks", stock), dbPut("quotes", { ...quote, isStale: quoteResult[0].status === "rejected" }),
      dbPut("bars", { ...bars, isStale: quoteResult[1].status === "rejected" }),
      dbPut("fundamentals", { ...fundamentals, isStale: quoteResult[2].status === "rejected" || Boolean(fundamentals.errors?.length) }),
      dbPut("information", information), dbPut("scores", scores), dbPut("analyses", analysis),
      dbPut("recent", { symbol: normalized, name: quote.name, lastViewed: nowISO() })
    ]);
    const research = { symbol: normalized, stock, quote, bars, fundamentals, information, scores, analysis, errors, stale, cached: false };
    research.signals = buildRiskSignals(research);
    return research;
  }

  function shouldRefresh(research) {
    if (!research?.quote?.fetchedAt) return true;
    if (Number(research?.bars?.requestedCount || 0) < 2600) return true;
    const china = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }));
    const fetched = new Date(research.quote.fetchedAt);
    const today = china.toLocaleDateString("sv-SE");
    const fetchedDay = new Date(fetched.toLocaleString("en-US", { timeZone: "Asia/Shanghai" })).toLocaleDateString("sv-SE");
    if (fetchedDay !== today) return true;
    return china.getHours() >= 16 && research.bars?.reportDate !== today;
  }

  async function setWatchlist(stock, enabled) {
    const symbol = normalizeSymbol(stock.symbol);
    if (enabled) await dbPut("watchlist", { symbol, name: stock.name, industry: stock.industry || "", addedAt: nowISO() });
    else await dbDelete("watchlist", symbol);
    return listWatchlist();
  }

  const listWatchlist = () => dbAll("watchlist").then((items) => items.sort((a, b) => a.addedAt.localeCompare(b.addedAt)));
  const listRecent = () => dbAll("recent").then((items) => items.sort((a, b) => b.lastViewed.localeCompare(a.lastViewed)).slice(0, 8));
  const isWatched = (symbol) => dbGet("watchlist", normalizeSymbol(symbol)).then(Boolean);

  const ResearchCore = { normalizeSymbol, marketFromCode, companyType, movingAverage, bollingerBands, ema, macd, rsi, enrichBars, aggregateBars, cagr, maxDrawdown, annualizedVolatility, buildScores, buildProfitBridge, buildDeepAnalysis };
  const ResearchData = {
    searchStocks, fetchQuote, fetchBars, fetchFundamentals, fetchInformation, refreshResearch, getCachedResearch, shouldRefresh,
    setWatchlist, listWatchlist, listRecent, isWatched, getFilingState, saveFilingBundle, saveFilingAnalysis,
    verifyFilingEvidence, deleteFiling, DB_NAME
  };
  root.ResearchCore = ResearchCore;
  root.ResearchData = ResearchData;
  if (typeof module !== "undefined" && module.exports) module.exports = { ResearchCore, ResearchData };
})();

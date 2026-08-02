(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const DB_NAME = "ashare-research-prod-v1";
  const DB_VERSION = 4;
  const STORES = ["stocks", "watchlist", "recent", "quotes", "bars", "marginTrading", "fundamentals", "information", "scores", "analyses", "filings", "filingPages", "evidence", "meta"];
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

  async function getInformationDeepAnalysis(symbol, itemId) {
    const normalized = normalizeSymbol(symbol);
    const meta = await dbGet("meta", normalized);
    return meta?.informationDeepAnalyses?.[itemId] || null;
  }

  async function saveInformationDeepAnalysis(symbol, itemId, analysis) {
    const normalized = normalizeSymbol(symbol);
    const meta = await dbGet("meta", normalized) || { symbol: normalized };
    const informationDeepAnalyses = { ...(meta.informationDeepAnalyses || {}), [itemId]: analysis };
    await dbPut("meta", { ...meta, symbol: normalized, informationDeepAnalyses, updatedAt: nowISO() });
    return analysis;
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

  function normalizeMarginTradingRows(sourceRows = []) {
    const rows = sourceRows.map((row) => ({
      date: dateOnly(row.DATE || row.date),
      financingBalance: finite(row.RZYE ?? row.financingBalance),
      securitiesLendingBalance: finite(row.RQYE ?? row.securitiesLendingBalance),
      totalBalance: finite(row.RZRQYE ?? row.totalBalance),
      financingBuy: finite(row.RZMRE ?? row.financingBuy),
      financingRepay: finite(row.RZCHE ?? row.financingRepay),
      financingNetBuy: finite(row.RZJME ?? row.financingNetBuy),
      financingNetBuy3d: finite(row.RZJME3D ?? row.financingNetBuy3d),
      financingNetBuy5d: finite(row.RZJME5D ?? row.financingNetBuy5d),
      financingNetBuy10d: finite(row.RZJME10D ?? row.financingNetBuy10d),
      securitiesLendingVolume: finite(row.RQYL ?? row.securitiesLendingVolume),
      securitiesLendingSell: finite(row.RQMCL ?? row.securitiesLendingSell),
      securitiesLendingRepay: finite(row.RQCHL ?? row.securitiesLendingRepay),
      securitiesLendingNetSell: finite(row.RQJMG ?? row.securitiesLendingNetSell),
      close: finite(row.SPJ ?? row.close),
      changePct: finite(row.ZDF ?? row.changePct),
      financingBalanceToFloatMarketCapPct: finite(row.RZYEZB ?? row.financingBalanceToFloatMarketCapPct),
      market: row.TRADE_MARKET || row.MARKET || ""
    })).filter((row) => row.date && row.financingBalance != null).sort((a, b) => a.date.localeCompare(b.date));
    return rows.map((row, index) => {
      const previous = rows[index - 1];
      return {
        ...row,
        financingBalanceChange: previous ? row.financingBalance - previous.financingBalance : null,
        totalBalanceChange: previous && row.totalBalance != null && previous.totalBalance != null ? row.totalBalance - previous.totalBalance : null
      };
    });
  }

  function normalizeShareholderRows(sourceRows = []) {
    return sourceRows.map((row) => ({
      date: dateOnly(row.END_DATE || row.date),
      holderCount: finite(row.HOLDER_NUM ?? row.holderCount),
      previousDate: dateOnly(row.PRE_END_DATE || row.previousDate),
      previousHolderCount: finite(row.PRE_HOLDER_NUM ?? row.previousHolderCount),
      holderCountChange: finite(row.HOLDER_NUM_CHANGE ?? row.holderCountChange),
      holderCountChangePct: finite(row.HOLDER_NUM_RATIO ?? row.holderCountChangePct),
      averageHolding: finite(row.AVG_HOLD_NUM ?? row.averageHolding),
      averageMarketCap: finite(row.AVG_MARKET_CAP ?? row.averageMarketCap),
      noticeDate: dateOnly(row.HOLD_NOTICE_DATE || row.noticeDate)
    })).filter((row) => row.date && row.holderCount != null).sort((a, b) => b.date.localeCompare(a.date));
  }

  async function fetchShareholderSeries(symbol, count = 8) {
    const normalized = normalizeSymbol(symbol), code = normalized.slice(0, 6);
    const filter = encodeURIComponent(`(SECURITY_CODE="${code}")`);
    const url = `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_HOLDERNUM_DET&columns=ALL&filter=${filter}&pageNumber=1&pageSize=${count}&sortColumns=END_DATE&sortTypes=-1&source=WEB&client=WEB`;
    let payload;
    try {
      payload = await fetchJSON(url, 10000);
    } catch (error) {
      try {
        payload = await fetchJSONP(url, "callback", 12000);
      } catch (fallbackError) {
        throw new Error(`股东户数数据不可用：${fallbackError.message || error.message || fallbackError}`);
      }
    }
    if (payload?.success === false) throw new Error(payload?.message || "股东户数接口返回失败");
    return normalizeShareholderRows(payload?.result?.data || []);
  }

  function normalizeDividendRows(sourceRows = []) {
    return sourceRows.map((row) => {
      const cashPer10 = finite(row.PRETAX_BONUS_RMB ?? row.cashPer10), totalShares = finite(row.TOTAL_SHARES ?? row.totalShares);
      const rawYield = finite(row.DIVIDENT_RATIO ?? row.dividendYieldPct);
      return {
        reportDate: dateOnly(row.REPORT_DATE || row.reportDate),
        noticeDate: dateOnly(row.PLAN_NOTICE_DATE || row.NOTICE_DATE || row.noticeDate),
        recordDate: dateOnly(row.EQUITY_RECORD_DATE || row.recordDate),
        exDividendDate: dateOnly(row.EX_DIVIDEND_DATE || row.exDividendDate),
        cashPer10,
        estimatedCashDividend: cashPer10 != null && totalShares != null ? cashPer10 / 10 * totalShares : null,
        totalShares,
        progress: row.ASSIGN_PROGRESS || row.progress || "",
        plan: row.IMPL_PLAN_PROFILE || row.plan || "",
        dividendYieldPct: rawYield == null ? null : Math.abs(rawYield) <= 1 ? rawYield * 100 : rawYield
      };
    }).filter((row) => row.reportDate && (row.cashPer10 != null || row.plan)).sort((a, b) => b.reportDate.localeCompare(a.reportDate) || b.noticeDate.localeCompare(a.noticeDate));
  }

  async function fetchDividendSeries(symbol, count = 20) {
    const normalized = normalizeSymbol(symbol), code = normalized.slice(0, 6);
    const filter = encodeURIComponent(`(SECURITY_CODE="${code}")`);
    const url = `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_SHAREBONUS_DET&columns=ALL&filter=${filter}&pageNumber=1&pageSize=${count}&sortColumns=REPORT_DATE&sortTypes=-1&source=WEB&client=WEB`;
    let payload;
    try {
      payload = await fetchJSON(url, 10000);
    } catch (error) {
      try {
        payload = await fetchJSONP(url, "callback", 12000);
      } catch (fallbackError) {
        throw new Error(`分红数据不可用：${fallbackError.message || error.message || fallbackError}`);
      }
    }
    if (payload?.success === false) throw new Error(payload?.message || "分红接口返回失败");
    return normalizeDividendRows(payload?.result?.data || []);
  }

  function normalizeEquityFinancingRows(groups = {}) {
    const rows = [];
    (groups.ipo || []).forEach((row) => {
      const grossAmount = finite(row.TOTAL_RAISE_FUNDS ?? row.DEC_SUMFINA);
      const netAmount = finite(row.NETSUMFINA);
      rows.push({
        type: "IPO", date: dateOnly(row.APPLY_DATE || row.START_DATE), listingDate: dateOnly(row.LISTING_DATE),
        issueWay: row.ISSUE_WAY || row.ISSUE_WAY_EXPLAIN || "首次公开发行",
        issueShares: finite(row.TOTAL_ISSUE_NUM ?? row.ISSUE_NUM) == null ? null : finite(row.TOTAL_ISSUE_NUM ?? row.ISSUE_NUM) * 1e4,
        issuePrice: finite(row.ISSUE_PRICE), grossAmount: grossAmount == null ? null : grossAmount * 1e8,
        netAmount: netAmount == null ? null : netAmount * 1e8, sourceDataset: "IPO公开发行记录"
      });
    });
    (groups.seo || []).forEach((row) => {
      const issueWay = row.ISSUE_WAY || (String(row.SEO_TYPE) === "2" ? "公开增发" : "定向增发");
      if (/吸收合并|换股|购买资产|资产置换|资产认购/.test(issueWay)) return;
      rows.push({
        type: "增发", date: dateOnly(row.ISSUE_DATE || row.ISSUE_LISTING_DATE), listingDate: dateOnly(row.ISSUE_LISTING_DATE),
        issueWay, issueShares: finite(row.ISSUE_NUM), issuePrice: finite(row.ISSUE_PRICE),
        grossAmount: finite(row.TOTAL_RAISE_FUNDS), netAmount: finite(row.NET_RAISE_FUNDS), sourceDataset: "增发实施记录"
      });
    });
    (groups.allotment || []).forEach((row) => rows.push({
      type: "配股", date: dateOnly(row.EQUITY_RECORD_DATE || row.PAY_START_DATE), listingDate: dateOnly(row.LISTING_DATE),
      issueWay: row.UNDERWRITE_WAY ? `配股·${row.UNDERWRITE_WAY}` : "配股", issueShares: finite(row.ISSUE_NUM),
      issuePrice: finite(row.ISSUE_PRICE), grossAmount: finite(row.TOTAL_RAISE_FUNDS), netAmount: finite(row.NET_RAISE_FUNDS),
      sourceDataset: "配股实施记录"
    }));
    return rows.filter((row) => row.date && (row.netAmount != null || row.grossAmount != null))
      .filter((row, index, all) => all.findIndex((item) => `${item.type}|${item.date}|${item.netAmount ?? item.grossAmount}` === `${row.type}|${row.date}|${row.netAmount ?? row.grossAmount}`) === index)
      .sort((a, b) => b.date.localeCompare(a.date));
  }

  async function fetchEquityFinancingSeries(symbol) {
    const normalized = normalizeSymbol(symbol), code = normalized.slice(0, 6), filter = encodeURIComponent(`(SECURITY_CODE="${code}")`);
    const specs = [
      ["ipo", `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPTA_APP_IPOAPPLY&columns=ALL&filter=${filter}&pageNumber=1&pageSize=20&source=WEB&client=WEB`],
      ["seo", `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_SEO_DETAIL&columns=ALL&filter=${filter}&pageNumber=1&pageSize=50&sortColumns=ISSUE_DATE&sortTypes=-1&source=WEB&client=WEB`],
      ["allotment", `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_IPO_ALLOTMENT&columns=ALL&filter=${filter}&pageNumber=1&pageSize=50&sortColumns=EQUITY_RECORD_DATE&sortTypes=-1&source=WEB&client=WEB`]
    ];
    const results = await Promise.allSettled(specs.map(async ([, url]) => {
      try { return await fetchJSON(url, 10000); }
      catch (error) { return fetchJSONP(url, "callback", 12000); }
    }));
    const groups = {}, errors = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") groups[specs[index][0]] = result.value?.result?.data || [];
      else errors.push(`${specs[index][0]}:${result.reason?.message || result.reason}`);
    });
    const rows = normalizeEquityFinancingRows(groups);
    if (!rows.length && errors.length === specs.length) throw new Error(`股权募资数据不可用：${errors.join("；")}`);
    return { rows, errors };
  }

  async function fetchMarginTrading(symbol, count = 250) {
    const normalized = normalizeSymbol(symbol);
    const code = normalized.slice(0, 6);
    const filter = encodeURIComponent(`(SCODE="${code}")`);
    const url = `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPTA_WEB_RZRQ_GGMX&columns=ALL&filter=${filter}&pageNumber=1&pageSize=${count}&sortColumns=DATE&sortTypes=-1&source=WEB&client=WEB`;
    let payload;
    try {
      payload = await fetchJSON(url, 12000);
    } catch (error) {
      try {
        payload = await fetchJSONP(url, "callback", 15000);
      } catch (fallbackError) {
        throw new Error(`东方财富两融数据不可用：${fallbackError.message || error.message || fallbackError}`);
      }
    }
    if (payload?.success === false) throw new Error(payload?.message || "东方财富两融接口返回失败");
    const rows = normalizeMarginTradingRows(payload?.result?.data || []);
    const latest = rows.at(-1) || null;
    const fiveDayStart = rows.length > 5 ? rows.at(-6) : null;
    const summary = latest ? {
      latestDate: latest.date,
      financingBalance: latest.financingBalance,
      securitiesLendingBalance: latest.securitiesLendingBalance,
      totalBalance: latest.totalBalance,
      financingNetBuy: latest.financingNetBuy,
      financingNetBuy5d: latest.financingNetBuy5d,
      financingBalanceToFloatMarketCapPct: latest.financingBalanceToFloatMarketCapPct,
      financingBalanceChange5d: fiveDayStart ? latest.financingBalance - fiveDayStart.financingBalance : null,
      financingBalanceChange5dPct: fiveDayStart ? changeRate(latest.financingBalance, fiveDayStart.financingBalance) : null
    } : null;
    return {
      symbol: normalized,
      rows,
      latest,
      summary,
      eligible: rows.length > 0,
      source: "东方财富融资融券数据中心",
      sourceNote: "东方财富页面数据仅供参考，重要判断以交易所披露为准",
      reportDate: latest?.date || "",
      fetchedAt: nowISO(),
      requestedCount: count,
      isStale: false,
      errors: rows.length ? [] : ["未查询到个股融资融券记录；可能不是两融标的或公开来源暂缺"]
    };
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
      accountsPayable: finite(row.ACCOUNTS_PAYABLE), notesPayable: finite(row.NOTE_PAYABLE),
      payables: sumAvailable(row.ACCOUNTS_PAYABLE, row.NOTE_PAYABLE),
      contractAssets: finite(row.CONTRACT_ASSET), contractLiabilities: finite(row.CONTRACT_LIAB),
      totalAssets: finite(row.TOTAL_ASSETS), totalLiabilities: finite(row.TOTAL_LIABILITIES), totalEquity: finite(row.TOTAL_EQUITY),
      parentEquity: finite(row.TOTAL_PARENT_EQUITY), minorityEquity: finite(row.MINORITY_EQUITY),
      currentAssets: finite(row.TOTAL_CURRENT_ASSETS), currentLiabilities: finite(row.TOTAL_CURRENT_LIAB), nonCurrentAssets: finite(row.TOTAL_NONCURRENT_ASSETS),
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
      capitalRaised: finite(row.ACCEPT_INVEST_CASH), subsidiaryCapitalRaised: finite(row.SUBSIDIARY_ACCEPT_INVEST),
      loanProceeds: finite(row.RECEIVE_LOAN_CASH), bondIssueProceeds: finite(row.ISSUE_BOND),
      totalFinancingInflows: finite(row.TOTAL_FINANCE_INFLOW), totalFinancingOutflows: finite(row.TOTAL_FINANCE_OUTFLOW),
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
    const [shareholderResult, dividendResult, equityFinancingResult] = await Promise.allSettled([fetchShareholderSeries(normalized), fetchDividendSeries(normalized), fetchEquityFinancingSeries(normalized)]);
    const shareholders = shareholderResult.status === "fulfilled" ? shareholderResult.value : [];
    const dividends = dividendResult.status === "fulfilled" ? dividendResult.value : [];
    const shareholderError = shareholderResult.status === "rejected" ? shareholderResult.reason?.message || String(shareholderResult.reason) : "";
    const dividendError = dividendResult.status === "rejected" ? dividendResult.reason?.message || String(dividendResult.reason) : "";
    const equityFinancing = equityFinancingResult.status === "fulfilled" ? equityFinancingResult.value.rows : [];
    const equityFinancingError = equityFinancingResult.status === "rejected" ? equityFinancingResult.reason?.message || String(equityFinancingResult.reason) : equityFinancingResult.value.errors.join("；");
    const firstRow = successful.main?.[0] || successful.income?.[0] || successful.balance?.[0] || successful.cashflow?.[0] || {};
    return {
      symbol: normalized, name: firstRow.SECURITY_NAME_ABBR || "", records: normalizedRecords,
      orgType: firstRow.ORG_TYPE || "通用", source: "东方财富结构化财务披露",
      shareholders, shareholderSource: "东方财富股东户数公开数据", shareholderError,
      dividends, dividendSource: "东方财富分红送配公开数据", dividendError,
      equityFinancing, equityFinancingSource: "东方财富IPO、增发与配股公开记录", equityFinancingError, overviewSnapshotVersion: 3,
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

  function averageTrueRange(rows, period = 14) {
    const trueRanges = rows.map((row, index) => {
      const high = Number(row.high);
      const low = Number(row.low);
      const previousClose = Number(rows[index - 1]?.close);
      if (!Number.isFinite(high) || !Number.isFinite(low)) return null;
      if (!Number.isFinite(previousClose)) return high - low;
      return Math.max(high - low, Math.abs(high - previousClose), Math.abs(low - previousClose));
    });
    const values = Array(rows.length).fill(null);
    if (rows.length < period || trueRanges.slice(0, period).some((value) => !Number.isFinite(value))) {
      return { values, trueRanges, period };
    }
    values[period - 1] = trueRanges.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
    for (let index = period; index < rows.length; index += 1) {
      if (!Number.isFinite(trueRanges[index])) continue;
      values[index] = (values[index - 1] * (period - 1) + trueRanges[index]) / period;
    }
    return { values, trueRanges, period };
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
    const atr = averageTrueRange(bars, 14);
    const momentum = macd(closes), rsiValues = rsi(closes);
    bars.forEach((row, index) => Object.assign(row, {
      ma5: averages[5][index], ma10: averages[10][index], ma20: averages[20][index], ma60: averages[60][index],
      bollMiddle: bollinger.middle[index], bollUpper: bollinger.upper[index], bollLower: bollinger.lower[index], bollWidth: bollinger.width[index],
      trueRange: atr.trueRanges[index], atr14: atr.values[index], atrPercent: atr.values[index] == null || !row.close ? null : atr.values[index] / row.close * 100,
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
    const money = (value) => value == null || !Number.isFinite(Number(value)) ? "缺失" : `${(Number(value) / 1e8).toFixed(Math.abs(Number(value)) >= 1e10 ? 1 : 2)}亿元`;
    const pct = (value) => value == null || !Number.isFinite(Number(value)) ? "缺失" : `${Number(value).toFixed(1)}%`;
    const ratio = (item) => item?.value == null ? "缺失" : `${Number(item.value).toFixed(2)}倍`;
    const latestAnnualRecord = annual[0] || current;
    const comparableRecord = comparablePrevious(records, current) || {};
    const grossMarginChange = current.grossMargin != null && comparableRecord.grossMargin != null ? current.grossMargin - comparableRecord.grossMargin : null;
    const bridgeLeaders = (bridge.items || []).filter((item) => item.available && item.key !== "remainder").sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, 3);
    const scenarioFacts = (scenarios.scenarios || []).map((item) => `${item.label}盈利${money(item.profit)}对应PE ${item.impliedPE == null ? "N/M" : `${item.impliedPE.toFixed(1)}倍`}`);
    const commonSource = `${current.period || "最新披露期"}结构化合并三表`;
    const fiveAnswers = [
      {
        question: "靠什么赚钱", status: "部分覆盖", confidence: "中等（总量已取得，分部待原文确认）",
        verdict: current.grossMargin == null ? "总量收入可追踪，但缺少毛利与分部结构，尚不能定位真实利润池。" : `公司最新披露的合并毛利率为${pct(current.grossMargin)}；这证明总量盈利能力，但真正贡献利润的产品、地区和子公司仍需年报分部表确认。`,
        answer: current.grossMargin == null ? "总量收入可追踪，但缺少毛利与分部结构，尚不能定位真实利润池。" : `公司最新披露的合并毛利率为${pct(current.grossMargin)}；这证明总量盈利能力，但真正贡献利润的产品、地区和子公司仍需年报分部表确认。`,
        facts: [
          { label: "报告口径", value: `${current.period || "--"} · ${current.reportType || "定期报告"}`, source: commonSource },
          { label: "营业收入", value: money(current.revenue), source: "合并利润表" },
          { label: "营业毛利", value: money(current.grossProfit), source: "营业收入－营业成本" },
          { label: "归母净利润", value: money(current.netProfit), source: "合并利润表" }
        ],
        calculations: [
          { label: "合并毛利率", value: pct(current.grossMargin), formula: "（营业收入－营业成本）÷营业收入" },
          { label: "归母净利率代理", value: current.revenue && current.netProfit != null ? pct(current.netProfit / current.revenue * 100) : "缺失", formula: "归母净利润÷营业收入" }
        ],
        judgments: ["高或低毛利只能说明合并层盈利特征，不能自动等同于某一产品具有同样利润率。", isFinancial ? "金融公司应转向业务分部、利差/自营/承保利润和监管资本，而不是制造业毛利框架。" : "必须用分产品收入、成本、毛利率和销量验证利润池集中度。"],
        alternatives: ["毛利率变化也可能来自产品结构、并表范围、会计口径或库存结转，并不一定只是价格变化。"],
        risks: ["若利润高度集中于单一产品或子公司，价格与政策波动会被放大。"],
        gaps: [isFinancial ? "缺业务分部收入、利润与监管资本占用。" : "缺分产品/地区收入、成本、毛利率、产销量、ASP和单位成本。"],
        falsification: ["若完整年报显示高毛利业务贡献很低，或主要利润来自投资收益/并表变化，则“主营利润池稳定”的判断应下调。"],
        tracking: [isFinancial ? "下一期跟踪核心业务分部利润、ROE与资本充足性。" : "下一期跟踪核心产品收入占比、毛利贡献、销量、ASP和单位成本。"],
        citations: [{ label: "结构化证据", citation: commonSource, excerpt: "合并利润表与主要财务指标；需用财报分部附注补足。" }],
        evidence: "合并利润表＋主要财务指标；分部表待财报原文验证"
      },
      {
        question: "盈利能否持续", status: annual.length >= 3 ? "部分覆盖" : "证据不足", confidence: annual.length >= 3 ? "中等（具备多年序列）" : "较低（历史期不足）",
        verdict: `${trend}。持续性不能只看本期增速，还要同时检查毛利、扣非、现金兑现、资产负债和周期位置。`,
        answer: `${trend}。持续性不能只看本期增速，还要同时检查毛利、扣非、现金兑现、资产负债和周期位置。`,
        facts: [
          { label: "归母同比", value: pct(current.profitYoY), source: commonSource },
          { label: "营收同比", value: pct(current.revenueYoY), source: commonSource },
          { label: "年度样本", value: `${annual.length}个完整年度`, source: "历史年度财务序列" },
          { label: "最新毛利率", value: pct(current.grossMargin), source: commonSource }
        ],
        calculations: [
          { label: "毛利率变化", value: grossMarginChange == null ? "缺失" : `${grossMarginChange >= 0 ? "+" : ""}${grossMarginChange.toFixed(1)}个百分点`, formula: `最新披露毛利率－${comparableRecord.period || "同口径上年同期"}毛利率` },
          { label: "经营现金流/归母", value: ratio(ocfItem), formula: ocfItem?.formula || "经营现金流÷归母净利润" },
          { label: "扣非/归母", value: ratio(recurringItem), formula: recurringItem?.formula || "扣非归母净利润÷归母净利润" }
        ],
        judgments: ["利润上行只有在毛利、扣非和现金流同步改善时，持续性证据才更强。", `当前六周期规则显示：${cycles.map((item) => `${item.name}${item.stage}`).join("；")}。`],
        alternatives: ["利润增长可能由低基数、价格反弹、税收优惠、减值转回或投资收益驱动，未必代表经营能力永久改善。"],
        risks: ["价格回落、成本上升、有效产能不及预期或营运资金反向占用，都可能使利润增速快速回落。"],
        gaps: [isFinancial ? "缺资产质量迁徙、风险成本与业务分部连续数据。" : "缺产品价格、销量、有效产能、单位成本和库存数量。"],
        falsification: ["下一期若营收/利润增长放缓且毛利率、扣非比率或经营现金流同步转弱，应下调持续性判断。"],
        tracking: ["连续跟踪收入增速、毛利率、扣非增速、OCF/归母、应收与存货相对增速。"],
        citations: [{ label: "时间序列", citation: `结构化财务序列 · ${annual.length}个年度`, excerpt: "毛利、利润、扣非、现金流、资产负债与六周期规则交叉判断。" }],
        evidence: "多年财务序列＋利润质量＋六周期规则"
      },
      {
        question: "利润是否真实", status: isFinancial ? (quality.items.some((item) => item.value != null) ? "部分覆盖" : "证据不足") : (ocfItem?.value != null ? "部分覆盖" : "证据不足"), confidence: "中等（现金流与利润桥可核对，附注待补）",
        verdict: `${cashQuality}，${recurringQuality}。利润桥已把毛利、费用、减值、非主营、税项和少数股东归属分开，不能只看净利润增幅。`,
        answer: `${cashQuality}，${recurringQuality}。利润桥已把毛利、费用、减值、非主营、税项和少数股东归属分开，不能只看净利润增幅。`,
        facts: [
          { label: "经营现金流", value: money(current.operatingCash), source: "合并现金流量表" },
          { label: "扣非归母", value: money(current.deductedNetProfit), source: "主要财务指标" },
          { label: "所得税费用", value: money(current.incomeTax), source: "合并利润表" },
          { label: "少数股东损益", value: money(current.minorityProfit), source: "合并利润表" }
        ],
        calculations: [
          { label: "经营现金流/归母", value: ratio(ocfItem), formula: ocfItem?.formula || "经营现金流÷归母净利润" },
          { label: "扣非/归母", value: ratio(recurringItem), formula: recurringItem?.formula || "扣非归母净利润÷归母净利润" },
          ...bridgeLeaders.map((item) => ({ label: item.label, value: money(item.value), formula: item.formula }))
        ],
        judgments: [quality.verdict, bridge.available ? bridge.verdict : "缺少可比报告期，利润桥暂不能完整闭合。"],
        alternatives: ["单期经营现金流改善也可能来自回款时点、预收、延后付款或库存释放，需要连续期间验证。"],
        risks: [...(assetQuality.flags || []).slice(0, 3), "受限资金、减值明细和非经常损益若未穿透，利润质量仍可能被高估。"],
        gaps: [isFinancial ? assetQuality.limitation : "缺现金流附注、应收账龄、存货跌价、受限资金、减值和非经常损益明细。"],
        falsification: ["若OCF/归母持续低于0.7倍、应收存货显著快于收入，或扣非利润明显弱于归母，利润真实性判断应下调。"],
        tracking: ["下一期复算利润桥、OCF/归母、扣非/归母、FCF代理、应收和存货增速。"],
        citations: [{ label: "勾稽范围", citation: commonSource, excerpt: "利润表、现金流量表、资产负债表与主要指标交叉核对。" }],
        evidence: isFinancial ? "利润桥＋行业资本/资产质量指标" : "利润桥＋现金流量表＋资产质量"
      },
      {
        question: "增长来自哪里", status: "部分覆盖", confidence: bridge.available ? "中等（财务桥可拆，经营动因待原文）" : "较低（缺可比期间）",
        verdict: `${current.revenueYoY == null ? "营收同比缺失" : `营收同比${pct(current.revenueYoY)}`}，${current.profitYoY == null ? "归母同比缺失" : `归母同比${pct(current.profitYoY)}`}；三表可把利润变化拆到毛利、费用、减值、税项和归属，但价格、销量、结构与产能必须由原文补证。`,
        answer: `${current.revenueYoY == null ? "营收同比缺失" : `营收同比${pct(current.revenueYoY)}`}，${current.profitYoY == null ? "归母同比缺失" : `归母同比${pct(current.profitYoY)}`}；三表可把利润变化拆到毛利、费用、减值、税项和归属，但价格、销量、结构与产能必须由原文补证。`,
        facts: [
          { label: "营收同比", value: pct(current.revenueYoY), source: commonSource },
          { label: "归母同比", value: pct(current.profitYoY), source: commonSource },
          { label: "资本开支", value: money(current.capex ?? latestAnnualRecord.capex), source: "现金流量表" },
          { label: "在建工程", value: money(current.constructionInProgress), source: "资产负债表" }
        ],
        calculations: bridgeLeaders.length ? bridgeLeaders.map((item) => ({ label: item.label, value: money(item.value), formula: item.formula })) : [{ label: "利润桥", value: "证据不足", formula: "需要同口径可比报告期" }],
        judgments: [bridge.available ? bridge.verdict : "当前只能观察结果增速，不能可靠归因。", "毛利变化是财务结果；只有再拆成销量、ASP、结构和单位成本，才是经营解释。"],
        alternatives: ["并表范围、会计政策、低基数、减值转回、税率或少数股东变化也会造成利润快于收入。"],
        risks: ["若扩产未转化为有效产能和销量，资本开支会先形成现金流压力与折旧。"],
        gaps: [isFinancial ? "缺业务分部增量、资产扩张质量和资本消耗。" : "缺销量、ASP、产品结构、单位成本、产能利用率和并表变化。"],
        falsification: ["若收入增长而毛利、现金流和周转恶化，或利润增长主要来自非主营与税项，则内生增长判断不成立。"],
        tracking: [isFinancial ? "跟踪分部收入利润、风险资产、资本消耗和ROE。" : "跟踪量价本、在建转固、产能利用率、折旧和自由现金流。"],
        citations: [{ label: "归因边界", citation: commonSource, excerpt: "三表负责利润桥；经营动因必须由年报分部、产销和项目披露验证。" }],
        evidence: "同比数据＋利润桥＋资本开支/在建工程"
      },
      {
        question: "当前价格是否合理", status: scenarios.available ? "部分覆盖" : "证据不足", confidence: scenarios.available ? "中等偏低（历史盈利压力测试）" : "较低（历史样本不足）",
        verdict: `${valuationText}。当前只能回答“市场按什么盈利水平定价”，不能仅凭静态PE/PB证明便宜或昂贵。`,
        answer: `${valuationText}。当前只能回答“市场按什么盈利水平定价”，不能仅凭静态PE/PB证明便宜或昂贵。`,
        facts: [
          { label: "当前PE", value: quote.pe > 0 ? `${quote.pe.toFixed(1)}倍` : "N/M", source: quote.peSource || "市场行情/财务推算" },
          { label: "当前PB", value: quote.pb == null ? "缺失" : `${quote.pb.toFixed(1)}倍`, source: quote.pbSource || "市场行情/财务推算" },
          { label: "总市值", value: money(quote.marketCap), source: "市场行情" },
          { label: "历史盈利样本", value: `${scenarios.observations?.length || 0}个年度`, source: "历史年度扣非/归母" }
        ],
        calculations: scenarioFacts.length ? scenarioFacts.map((value) => ({ label: "历史盈利压力测试", value, formula: "当前总市值÷历史年度盈利" })) : [{ label: "历史盈利压力测试", value: "证据不足", formula: "至少需要三个年度盈利与当前总市值" }],
        judgments: ["周期股应使用正常化盈利而不是景气高点利润；金融股则应把PB与可持续ROE、资本质量联动。", "估值结论必须与利润持续性、现金归属和资本开支需求一起判断。"],
        alternatives: ["低PE可能是高景气利润不可持续的结果；低PB也可能反映资产质量、治理或资本回报折价。"],
        risks: ["静态估值在盈利拐点附近最容易失真。"],
        gaps: ["缺历史估值分位、同行统一口径、正常化盈利、分部估值和外部行业供需。"],
        falsification: ["若正常化利润显著低于当前利润，或现金不可自由分配、重大资本开支回报不足，当前静态估值应上调风险折价。"],
        tracking: ["每期更新正常化利润区间、历史PE/PB分位、ROE、自由现金流与资本配置。"],
        citations: [{ label: "估值边界", citation: "市场数据＋历史年度财务", excerpt: "仅做历史盈利压力测试，不生成目标价或买卖指令。" }],
        evidence: "市场数据＋历史年度盈利＋现金与资本配置"
      }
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
      ["来源与公式版本", "已覆盖", `东方财富结构化披露；公式 deep-analysis-v2；${fundamentals?.fetchedAt || ""}`]
    ].map(([module, status, note]) => ({ module, status, note }));
    return {
      symbol: quote.symbol, version: "deep-analysis-v2", calculatedAt: nowISO(), reportDate: current.period || fundamentals?.reportDate || "",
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

  function interpretInformationItem(item) {
    const title = String(item?.title || "").trim();
    const summary = String(item?.summary || "").trim();
    const text = `${title} ${summary}`;
    const rules = [
      { eventType: "风险与监管", priority: "high", keywords: ["立案", "处罚", "问询函", "监管函", "诉讼", "仲裁", "违规", "风险提示", "退市", "ST", "停产", "事故", "冻结"], dimensions: ["风险控制", "治理"], interpretation: "可能涉及监管、法律责任或经营连续性，需优先核对影响金额、整改期限及是否改变持续经营假设。", financialLink: "重点连接风险评分、或有负债、资产减值和现金流压力；仅凭标题不能判断损失是否已确认。", questions: ["涉事金额占净资产和利润的比例是多少？", "是否需要计提预计负债、减值或停产损失？", "事项是否仍可申诉、整改或解除？"] },
      { eventType: "业绩与定期报告", priority: "high", keywords: ["业绩预告", "业绩快报", "年度报告", "半年度报告", "季度报告", "年报", "季报", "净利润", "扭亏", "亏损", "营收"], dimensions: ["盈利质量", "成长"], interpretation: "属于盈利变化或定期报告线索，应拆分收入、毛利、费用、减值、税项和非经常损益，而不是只看利润增减。", financialLink: "应与结构化利润桥、现金兑现、扣非利润和资产质量交叉核对；预告区间不等于最终审计数。", questions: ["利润变化由主营毛利还是一次性项目驱动？", "经营现金流与净利润是否同步？", "预告、快报和正式报告口径是否一致？"] },
      { eventType: "资本运作与并购", priority: "high", keywords: ["重大资产重组", "资产重组", "收购", "并购", "出售资产", "发行股份", "定向增发", "定增", "可转债"], dimensions: ["资本配置", "估值", "资产质量"], interpretation: "可能改变资产边界、股本或资本回报，需要穿透交易对价、融资来源、业绩承诺和并表后的商誉风险。", financialLink: "连接现金用途、融资稀释、商誉及ROIC；交易完成不代表经济回报达到预期。", questions: ["交易对价相对净资产和市值有多大？", "现金、举债还是发行股份支付？", "标的盈利质量、商誉和业绩承诺是否可验证？"] },
      { eventType: "股东与股份变动", priority: "high", keywords: ["减持", "增持", "股份质押", "解除质押", "限售股", "解禁", "权益变动", "控制权", "实际控制人"], dimensions: ["治理", "供给压力", "资本结构"], interpretation: "涉及股东行为、股份供给或控制权稳定性。动机和实际执行进度比计划标题更重要。", financialLink: "通常不直接改变公司当期利润，但可能影响治理稳定性、融资能力和市场供给。", questions: ["计划数量占总股本和流通股比例是多少？", "是计划、进展还是已经完成？", "是否伴随质押风险或控制权变化？"] },
      { eventType: "融资与担保", priority: "high", keywords: ["融资", "借款", "授信", "债券", "担保", "票据", "贷款"], dimensions: ["杠杆", "现金流", "资本配置"], interpretation: "涉及资金来源、偿债安排或或有负债，应区分日常授信与新增财务压力。", financialLink: "连接资产负债率、利息负担、短债覆盖和受限资金；授信额度不等于已实际借款。", questions: ["新增债务的金额、期限和利率是多少？", "担保对象是否为并表主体，是否存在反担保？", "资金用途能否产生覆盖资本成本的回报？"] },
      { eventType: "关联交易", priority: "high", keywords: ["关联交易", "关联方", "财务公司"], dimensions: ["治理", "现金归属", "盈利质量"], interpretation: "关联交易需要核对定价公允性、资金占用和利益输送风险，不能只看程序是否通过。", financialLink: "连接应收款、其他应收款、现金可支配性和非经常损益。", questions: ["交易价格与独立第三方相比是否公允？", "是否形成资金占用、担保或长期应收？", "关联交易对收入和利润的贡献是否可持续？"] },
      { eventType: "经营与项目进展", priority: "medium", keywords: ["中标", "合同", "项目", "投产", "扩产", "产量", "销量", "价格", "订单", "开工", "竣工"], dimensions: ["成长", "现金流", "执行风险"], interpretation: "属于经营或项目进度线索，应从公告金额继续追踪确认收入、毛利、回款和投产爬坡，而不是把合同额直接当利润。", financialLink: "连接收入增长、资本开支、在建工程转固和自由现金流。", questions: ["金额占年度收入的比例是多少？", "何时确认收入、毛利率和回款条件如何？", "项目处于审批、建设、试产还是稳定生产阶段？"] },
      { eventType: "分红与回购", priority: "medium", keywords: ["利润分配", "现金分红", "分红", "回购", "注销股份"], dimensions: ["股东回报", "现金流", "资本配置"], interpretation: "体现资本返还安排，但应同时检查资金来源、回购执行率以及是否挤压必要资本开支。", financialLink: "连接自由现金流、可支配现金和资本配置纪律；方案金额与实际实施金额可能不同。", questions: ["现金支出占自由现金流和可支配现金多少？", "回购用于注销还是股权激励？", "方案是否已通过并实际执行？"] },
      { eventType: "人事与治理", priority: "medium", keywords: ["高管变动", "辞职", "聘任", "提名人声明", "董事会换届", "独立董事候选人", "董事候选人", "监事候选人", "总经理变更"], dimensions: ["治理", "管理层稳定性"], interpretation: "属于治理或关键人员变化。程序性文件本身通常不直接改变盈利，但关键岗位连续变动需要关注执行与内部控制。", financialLink: "短期通常不直接进入三表，主要连接治理评价、战略连续性和内部控制风险。", questions: ["是常规换届、制度更新还是异常离任？", "是否涉及财务、审计、核心业务负责人？", "公告正文是否披露分歧、处罚或未完成事项？"] },
      { eventType: "治理制度", priority: "low", keywords: ["管理办法", "管理规定", "议事规则", "工作细则", "公司章程", "制度", "授权管理"], dimensions: ["治理", "内部控制"], interpretation: "多为制度或程序性治理披露，通常不直接改变收入、利润和现金流；应关注权限边界是否发生实质变化。", financialLink: "主要连接内部控制与治理，不应据标题直接上调或下调盈利预测。", questions: ["修订前后授权范围和金额上限有何变化？", "是否强化关联交易、投资或担保的审批约束？", "这是常规合规更新还是对既有问题的整改？"] }
    ];
    const governanceRule = rules.find((candidate) => candidate.eventType === "治理制度");
    const rule = (/管理办法|管理规定|议事规则|工作细则|公司章程|制度|授权管理/.test(title) ? governanceRule : rules.find((candidate) => candidate.keywords.some((keyword) => text.includes(keyword)))) || {
      eventType: item?.type === "研报" ? "机构观点" : item?.type === "新闻" ? "媒体信息" : "一般披露",
      priority: "low",
      dimensions: item?.type === "研报" ? ["盈利预测", "估值假设"] : ["信息核验"],
      interpretation: item?.type === "公告" ? "仅从标题暂未识别出明确财务事件，需要打开公告正文确认事项、金额、期限和生效条件。" : "当前属于外部观点或媒体线索，不能作为已审计事实，应寻找公司公告、交易所披露或财报数字交叉验证。",
      financialLink: "标题信息不足，暂不改变基本面结论、评分或风险判断。",
      questions: item?.type === "研报" ? ["盈利预测的销量、价格、成本和估值假设是什么？", "预测与公司最新披露及历史兑现率是否一致？"] : ["是否存在对应的公司公告或交易所披露？", "正文是否给出可核验的金额、期间与口径？"]
    };
    const priorityLabel = { high: "高关注", medium: "需关注", low: "一般关注" }[rule.priority];
    const evidenceScope = item?.type === "公告" ? (summary ? "公告标题＋索引摘要" : "仅公告标题") : item?.type === "新闻" ? (summary ? "媒体标题＋公开摘要" : "仅媒体标题") : (summary ? "机构观点标题＋摘要" : "仅研报标题");
    const sourceKind = item?.type === "公告" ? "公告条目" : item?.type === "新闻" ? "媒体条目" : "研报条目";
    const matchedKeywords = rule.keywords?.filter((keyword) => text.includes(keyword)) || [];
    return {
      engine: "information-rules-v1",
      eventType: rule.eventType,
      priority: rule.priority,
      priorityLabel,
      evidenceScope,
      fact: `${item?.date || "日期未知"}，来源“${item?.source || "来源未知"}”的${sourceKind}标题为《${title || "无标题"}》。${summary ? "当前另有公开摘要，但尚未核对原文全文。" : "当前未读取原文正文。"}`,
      interpretation: rule.interpretation,
      dimensions: rule.dimensions,
      financialLink: rule.financialLink,
      questions: [...rule.questions, item?.type === "新闻" ? "媒体描述与公司正式披露是否一致？" : item?.type === "公告" ? "公告当前是计划、审议、进展还是完成阶段？" : "报告发布日期与所用财务数据截止日分别是什么？"],
      matchedKeywords
    };
  }

  function normalizeInformationTitle(value) {
    return String(value || "")
      .normalize("NFKC")
      .replace(/^[^:：]{1,24}[:：]/, "")
      .replace(/^[\u3400-\u9fffA-Za-z0-9*]{2,30}(?:股份有限公司|有限责任公司|有限公司)/, "")
      .replace(/(?:青海)?盐湖工业股份有限公司|盐湖股份|股份有限公司|有限责任公司|有限公司/g, "")
      .replace(/证券代码\s*[:：]?\s*\d{6}|证券简称\s*[:：]?\s*[\u4e00-\u9fffA-Za-z0-9*]+/gi, "")
      .replace(/关于|公告/g, "")
      .replace(/[^\u3400-\u9fffA-Za-z0-9]/g, "")
      .toLowerCase();
  }

  function titleBigramSimilarity(left, right) {
    if (!left || !right) return 0;
    if (left === right) return 1;
    const shorter = left.length <= right.length ? left : right;
    const longer = left.length > right.length ? left : right;
    if (shorter.length >= 6 && longer.includes(shorter)) return shorter.length / longer.length;
    const grams = (value) => {
      const result = new Set();
      for (let index = 0; index < value.length - 1; index += 1) result.add(value.slice(index, index + 2));
      return result;
    };
    const leftGrams = grams(left);
    const rightGrams = grams(right);
    if (!leftGrams.size || !rightGrams.size) return 0;
    let overlap = 0;
    leftGrams.forEach((gram) => { if (rightGrams.has(gram)) overlap += 1; });
    return (2 * overlap) / (leftGrams.size + rightGrams.size);
  }

  function matchOfficialInformationItem(item, items = []) {
    if (!item) return null;
    if (item.pdfUrl) return item;
    const targetTitle = normalizeInformationTitle(item.title);
    if (targetTitle.length < 5) return null;
    const targetDate = Date.parse(item.date || "");
    let best = null;
    for (const candidate of items) {
      if (!candidate?.pdfUrl || candidate.type !== "公告") continue;
      const candidateTitle = normalizeInformationTitle(candidate.title);
      const similarity = titleBigramSimilarity(targetTitle, candidateTitle);
      const candidateDate = Date.parse(candidate.date || "");
      const dateDistance = Number.isFinite(targetDate) && Number.isFinite(candidateDate)
        ? Math.abs(candidateDate - targetDate) / 86400000
        : 7;
      if (dateDistance > 7) continue;
      const exactOrContained = targetTitle === candidateTitle
        || (Math.min(targetTitle.length, candidateTitle.length) >= 8
          && (targetTitle.includes(candidateTitle) || candidateTitle.includes(targetTitle)));
      const score = (exactOrContained ? 1 : similarity) + (dateDistance <= 1 ? 0.08 : dateDistance <= 3 ? 0.03 : 0);
      if (!best || score > best.score) best = { item: candidate, score, similarity };
    }
    return best && (best.similarity >= 0.62 || best.score >= 0.7) ? best.item : null;
  }

  async function getCachedResearch(symbol) {
    const normalized = normalizeSymbol(symbol);
    const [quote, bars, marginTrading, fundamentals, information, scores, analysis, stock] = await Promise.all([
      dbGet("quotes", normalized), dbGet("bars", normalized), dbGet("marginTrading", normalized),
      dbGet("fundamentals", normalized), dbGet("information", normalized), dbGet("scores", normalized), dbGet("analyses", normalized), dbGet("stocks", normalized)
    ]);
    if (!quote && !bars && !fundamentals) return null;
    let resolvedScores = scores;
    if (quote && fundamentals && bars && (!scores?.technical?.bars?.some((row) => row.bollUpper != null) || !scores?.technical?.bars?.some((row) => row.atr14 != null))) {
      resolvedScores = buildScores(quote, fundamentals, bars, information);
      await dbPut("scores", resolvedScores);
    }
    const analysisNeedsUpgrade = analysis?.version !== "deep-analysis-v2" || !analysis?.fiveAnswers?.every((item) => Array.isArray(item.facts) && Array.isArray(item.tracking));
    const resolvedAnalysis = quote && fundamentals && bars && analysisNeedsUpgrade ? buildDeepAnalysis(quote, fundamentals, bars, information) : analysis || null;
    if (resolvedAnalysis && resolvedAnalysis !== analysis) await dbPut("analyses", resolvedAnalysis);
    const research = { symbol: normalized, stock, quote, bars, marginTrading, fundamentals, information, scores: resolvedScores, analysis: resolvedAnalysis, cached: true };
    research.signals = buildRiskSignals(research);
    return research;
  }

  async function refreshResearch(symbol) {
    const normalized = normalizeSymbol(symbol);
    if (!normalized) throw new Error("证券代码无效");
    const cached = await getCachedResearch(normalized);
    const quoteResult = await Promise.allSettled([fetchQuote(normalized), fetchBars(normalized), fetchFundamentals(normalized), fetchMarginTrading(normalized)]);
    const quote = quoteResult[0].status === "fulfilled" ? quoteResult[0].value : cached?.quote;
    const bars = quoteResult[1].status === "fulfilled" ? quoteResult[1].value : cached?.bars;
    const fundamentals = quoteResult[2].status === "fulfilled" ? quoteResult[2].value : cached?.fundamentals;
    const marginTrading = quoteResult[3].status === "fulfilled" ? quoteResult[3].value : cached?.marginTrading || {
      symbol: normalized, rows: [], latest: null, summary: null, eligible: false, source: "东方财富融资融券数据中心",
      sourceNote: "当前未取得两融数据", reportDate: "", fetchedAt: nowISO(), requestedCount: 250, isStale: true,
      errors: [quoteResult[3].reason?.message || "两融数据不可用"]
    };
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
      ...quoteResult.flatMap((item, index) => item.status === "rejected" ? [["行情", "K线", "财务", "两融"][index] + ":" + (item.reason?.message || item.reason)] : []),
      ...(fundamentals.errors || []).map((error) => `财务明细:${error}`),
      ...(information.errors || [])
    ];
    const stale = quoteResult.slice(0, 3).some((item) => item.status === "rejected") || Boolean(fundamentals.errors?.length);
    await Promise.all([
      dbPut("stocks", stock), dbPut("quotes", { ...quote, isStale: quoteResult[0].status === "rejected" }),
      dbPut("bars", { ...bars, isStale: quoteResult[1].status === "rejected" }),
      dbPut("marginTrading", { ...marginTrading, isStale: quoteResult[3].status === "rejected" || marginTrading.isStale }),
      dbPut("fundamentals", { ...fundamentals, isStale: quoteResult[2].status === "rejected" || Boolean(fundamentals.errors?.length) }),
      dbPut("information", information), dbPut("scores", scores), dbPut("analyses", analysis),
      dbPut("recent", { symbol: normalized, name: quote.name, lastViewed: nowISO() })
    ]);
    const research = { symbol: normalized, stock, quote, bars, marginTrading, fundamentals, information, scores, analysis, errors, stale, cached: false };
    research.signals = buildRiskSignals(research);
    return research;
  }

  function shouldRefresh(research) {
    if (!research?.quote?.fetchedAt) return true;
    if (Number(research?.bars?.requestedCount || 0) < 2600) return true;
    if (!research?.marginTrading?.fetchedAt) return true;
    if (Number(research?.marginTrading?.requestedCount || 0) < 250) return true;
    if (Number(research?.fundamentals?.overviewSnapshotVersion || 0) < 3) return true;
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

  const ResearchCore = { normalizeSymbol, marketFromCode, companyType, normalizeMarginTradingRows, normalizeShareholderRows, normalizeDividendRows, normalizeEquityFinancingRows, movingAverage, bollingerBands, averageTrueRange, ema, macd, rsi, enrichBars, aggregateBars, cagr, maxDrawdown, annualizedVolatility, buildScores, buildProfitBridge, buildDeepAnalysis, interpretInformationItem, normalizeInformationTitle, matchOfficialInformationItem };
  const ResearchData = {
    searchStocks, fetchQuote, fetchBars, fetchMarginTrading, fetchShareholderSeries, fetchDividendSeries, fetchEquityFinancingSeries, fetchFundamentals, fetchInformation, refreshResearch, getCachedResearch, shouldRefresh,
    setWatchlist, listWatchlist, listRecent, isWatched, getFilingState, saveFilingBundle, saveFilingAnalysis,
    verifyFilingEvidence, deleteFiling, getInformationDeepAnalysis, saveInformationDeepAnalysis, DB_NAME
  };
  root.ResearchCore = ResearchCore;
  root.ResearchData = ResearchData;
  if (typeof module !== "undefined" && module.exports) module.exports = { ResearchCore, ResearchData };
})();

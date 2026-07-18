(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const DB_NAME = "ashare-research-prod-v1";
  const DB_VERSION = 1;
  const STORES = ["stocks", "watchlist", "recent", "quotes", "bars", "fundamentals", "information", "scores", "meta"];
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

  async function fetchBars(symbol, count = 520) {
    const normalized = normalizeSymbol(symbol);
    const errors = [];
    for (const provider of ["tencent", "eastmoney", "sina"]) {
      try {
        const rows = await root.StockApi?.stocks?.[provider]?.getKlines(stockApiSymbol(normalized), {
          period: "day", adjust: "qfq", count
        });
        const bars = (rows || []).map((row) => ({
          date: dateOnly(row.date), open: finite(row.open), high: finite(row.high), low: finite(row.low),
          close: finite(row.close), volume: finite(row.volume), source: row.source || provider
        })).filter((row) => row.date && row.close != null).sort((a, b) => a.date.localeCompare(b.date));
        if (bars.length < 60) throw new Error("K线不足60日");
        return { symbol: normalized, bars, source: provider === "tencent" ? "腾讯" : provider === "eastmoney" ? "东方财富" : "新浪", adjustment: provider === "sina" ? "raw" : "qfq", reportDate: bars.at(-1).date, fetchedAt: nowISO(), errors };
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
      if (parsed.length >= 60) return { symbol: normalized, bars: parsed, source: "腾讯", adjustment: "qfq", reportDate: parsed.at(-1).date, fetchedAt: nowISO(), errors };
      errors.push("tencent-direct:K线不足60日");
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
      if (parsed.length >= 60) return { symbol: normalized, bars: parsed, source: "东方财富", adjustment: "qfq", reportDate: parsed.at(-1).date, fetchedAt: nowISO(), errors };
      errors.push("eastmoney-jsonp:K线不足60日");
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
      if (parsed.length >= 60) return { symbol: normalized, bars: parsed, source: "新浪", adjustment: "raw", reportDate: parsed.at(-1).date, fetchedAt: nowISO(), errors };
      errors.push("sina-jsonp:K线不足60日");
    } catch (error) {
      errors.push(`sina-jsonp:${error.message || error}`);
    }
    throw new Error(errors.join("；") || "K线不可用");
  }

  async function fetchFundamentals(symbol) {
    const normalized = normalizeSymbol(symbol);
    const params = new URLSearchParams({
      reportName: "RPT_F10_FINANCE_MAINFINADATA", columns: "ALL",
      filter: `(SECUCODE="${normalized}")`, pageNumber: "1", pageSize: "40",
      sortTypes: "-1", sortColumns: "REPORT_DATE"
    });
    const payload = await fetchJSON(`https://datacenter.eastmoney.com/securities/api/data/v1/get?${params}`);
    const raw = payload?.result?.data || [];
    if (!raw.length) throw new Error("财务数据为空");
    const records = raw.map((row) => ({
      period: dateOnly(row.REPORT_DATE), reportType: row.REPORT_TYPE || row.REPORT_DATE_NAME,
      noticeDate: dateOnly(row.NOTICE_DATE), currency: row.CURRENCY || "CNY",
      revenue: finite(row.TOTALOPERATEREVE), netProfit: finite(row.PARENTNETPROFIT),
      operatingCash: finite(row.NETCASH_OPERATE_PK), grossProfit: finite(row.MLR),
      grossMargin: percent(row.XSMLL), netMargin: percent(row.XSJLL), roe: percent(row.ROEJQ),
      debtRatio: percent(row.ZCFZL), revenueYoY: percent(row.TOTALOPERATEREVETZ), profitYoY: percent(row.PARENTNETPROFITTZ),
      eps: finite(row.EPSJB), bps: finite(row.BPS), totalAssets: finite(row.TOTAL_ASSETS_PK), liability: finite(row.LIABILITY),
      totalShare: finite(row.TOTAL_SHARE),
      ocfToProfit: finite(row.NCO_NETPROFIT), interestCoverage: finite(row.INTSTCOVRATE),
      netInterestMargin: finite(row.NET_INTEREST_MARGIN), nonPerformingLoan: finite(row.NON_PERFORMING_LOAN ?? row.NONPERLOAN),
      provisionCoverage: finite(row.LOAN_PROVISION_RATIO ?? row.BLDKBBL), capitalAdequacy: finite(row.NEWCAPITALADER ?? row.FIRST_ADEQUACY_RATIO),
      riskCoverage: finite(row.RISK_COVERAGE), capitalLeverage: finite(row.CAPITAL_LEVERAGE_RATIO),
      solvency: finite(row.SOLVENCY_AR), newBusinessValue: finite(row.NBV_LIFE),
      source: "东方财富"
    }));
    return { symbol: normalized, name: raw[0]?.SECURITY_NAME_ABBR || "", records, orgType: raw[0]?.ORG_TYPE || "通用", source: "东方财富", reportDate: records[0].period, fetchedAt: nowISO(), errors: [] };
  }

  function stripTags(value) {
    return String(value || "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").trim();
  }

  async function fetchAnnouncements(symbol) {
    const code = normalizeSymbol(symbol).slice(0, 6);
    const payload = await fetchJSON(`https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=20&page_index=1&ann_type=A&client_source=web&stock_list=${code}`);
    return (payload?.data?.list || []).map((row) => ({
      id: row.art_code, type: "公告", title: stripTags(row.title_ch || row.title), date: dateOnly(row.notice_date),
      source: "交易所披露索引/东方财富", category: row.columns?.map((item) => item.column_name).join("、") || "公告",
      url: `https://data.eastmoney.com/notices/detail/${code}/${row.art_code}.html`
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
    return { symbol: normalizeSymbol(symbol), items, source: "交易所披露/东方财富/公开媒体", reportDate: items[0]?.date || "", fetchedAt: nowISO(), errors };
  }

  function movingAverage(values, period) {
    let sum = 0;
    return values.map((value, index) => {
      sum += value;
      if (index >= period) sum -= values[index - period];
      return index >= period - 1 ? sum / period : null;
    });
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
    const momentum = macd(closes), rsiValues = rsi(closes);
    bars.forEach((row, index) => Object.assign(row, {
      ma5: averages[5][index], ma10: averages[10][index], ma20: averages[20][index], ma60: averages[60][index],
      dif: momentum.dif[index], dea: momentum.dea[index], histogram: momentum.histogram[index], rsi: rsiValues[index]
    }));
    return bars;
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
        makeRule("净资产收益率", current.roe, (v) => v >= 15 ? 24 : v >= 10 ? 18 : v >= 7 ? 12 : v > 0 ? 6 : 0, 24, fPct, "≥10%较好"),
        makeRule("净息差", current.netInterestMargin, (v) => v >= 2.2 ? 22 : v >= 1.8 ? 16 : v >= 1.4 ? 9 : 3, 22, fPct, "≥1.8%较好"),
        makeRule("不良贷款率", current.nonPerformingLoan, (v) => v <= 1 ? 20 : v <= 1.5 ? 14 : v <= 2 ? 8 : 2, 20, fPct, "≤1.5%较好"),
        makeRule("拨备覆盖率", current.provisionCoverage, (v) => v >= 250 ? 18 : v >= 150 ? 13 : v >= 100 ? 7 : 2, 18, fPct, "≥150%较好"),
        makeRule("资本充足率", current.capitalAdequacy, (v) => v >= 14 ? 16 : v >= 11 ? 11 : v >= 9 ? 6 : 1, 16, fPct, "≥11%较好")
      ];
    } else if (type === "broker") {
      qualityRules = [
        makeRule("净资产收益率", current.roe, (v) => v >= 12 ? 30 : v >= 8 ? 22 : v >= 5 ? 13 : v > 0 ? 6 : 0, 30, fPct, "≥8%较好"),
        makeRule("净利润率", current.netMargin, (v) => v >= 35 ? 25 : v >= 20 ? 18 : v >= 10 ? 10 : v > 0 ? 5 : 0, 25, fPct, "≥20%较好"),
        makeRule("风险覆盖率", current.riskCoverage, (v) => v >= 200 ? 25 : v >= 120 ? 18 : v >= 100 ? 10 : 2, 25, fPct, "≥120%较好"),
        makeRule("资本杠杆率", current.capitalLeverage, (v) => v >= 20 ? 20 : v >= 12 ? 14 : v >= 8 ? 8 : 2, 20, fPct, "≥12%较好")
      ];
    } else if (type === "insurance") {
      qualityRules = [
        makeRule("净资产收益率", current.roe, (v) => v >= 15 ? 35 : v >= 10 ? 25 : v >= 6 ? 15 : v > 0 ? 7 : 0, 35, fPct, "≥10%较好"),
        makeRule("综合偿付能力", current.solvency, (v) => v >= 200 ? 35 : v >= 150 ? 25 : v >= 100 ? 12 : 2, 35, fPct, "≥150%较好"),
        makeRule("净利润率", current.netMargin, (v) => v >= 15 ? 30 : v >= 8 ? 20 : v > 0 ? 10 : 0, 30, fPct, "≥8%较好")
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
      makeRule("PB/ROE匹配", quote.pb != null && current.roe > 0 ? quote.pb / current.roe * 100 : null, (v) => v <= 8 ? 20 : v <= 15 ? 14 : v <= 25 ? 8 : 2, 20, fNum, "越低越有利")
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
    const { quote, fundamentals, scores, information } = research;
    const latest = fundamentals?.records?.[0] || {};
    const signals = [];
    if (latest.profitYoY != null && latest.profitYoY < 0) signals.push({ tone: "warning", title: "利润同比下降", text: `最新披露归母利润同比 ${latest.profitYoY.toFixed(1)}%。`, source: "财务规则" });
    if (latest.debtRatio != null && quote.companyType === "industrial" && latest.debtRatio > 65) signals.push({ tone: "warning", title: "杠杆水平偏高", text: `资产负债率 ${latest.debtRatio.toFixed(1)}%，需跟踪偿债与现金流。`, source: "财务规则" });
    if (scores?.technical?.drawdown > 30) signals.push({ tone: "warning", title: "历史回撤较大", text: `近一年最大回撤约 ${scores.technical.drawdown.toFixed(1)}%。`, source: "技术规则" });
    const riskItem = (information?.items || []).find((item) => /风险提示|立案|处罚|退市|诉讼|预亏|问询/.test(item.title));
    if (riskItem) signals.push({ tone: "warning", title: "公告风险关键词", text: riskItem.title, source: riskItem.source });
    if (!signals.length) signals.push({ tone: "neutral", title: "未触发高优先级规则", text: "这不代表没有风险，仍需阅读最新财报和公告原文。", source: "规则引擎" });
    return signals.slice(0, 6);
  }

  async function getCachedResearch(symbol) {
    const normalized = normalizeSymbol(symbol);
    const [quote, bars, fundamentals, information, scores, stock] = await Promise.all([
      dbGet("quotes", normalized), dbGet("bars", normalized), dbGet("fundamentals", normalized),
      dbGet("information", normalized), dbGet("scores", normalized), dbGet("stocks", normalized)
    ]);
    if (!quote && !bars && !fundamentals) return null;
    const research = { symbol: normalized, stock, quote, bars, fundamentals, information, scores, cached: true };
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
    const stock = { symbol: normalized, code: normalized.slice(0, 6), market: normalized.slice(-2), name: quote.name, industry: quote.industry, companyType: quote.companyType, fetchedAt: nowISO() };
    const errors = [
      ...quoteResult.flatMap((item, index) => item.status === "rejected" ? [["行情", "K线", "财务"][index] + ":" + (item.reason?.message || item.reason)] : []),
      ...(information.errors || [])
    ];
    const stale = quoteResult.some((item) => item.status === "rejected");
    await Promise.all([
      dbPut("stocks", stock), dbPut("quotes", { ...quote, isStale: quoteResult[0].status === "rejected" }),
      dbPut("bars", { ...bars, isStale: quoteResult[1].status === "rejected" }),
      dbPut("fundamentals", { ...fundamentals, isStale: quoteResult[2].status === "rejected" }),
      dbPut("information", information), dbPut("scores", scores),
      dbPut("recent", { symbol: normalized, name: quote.name, lastViewed: nowISO() })
    ]);
    const research = { symbol: normalized, stock, quote, bars, fundamentals, information, scores, errors, stale, cached: false };
    research.signals = buildRiskSignals(research);
    return research;
  }

  function shouldRefresh(research) {
    if (!research?.quote?.fetchedAt) return true;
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

  const ResearchCore = { normalizeSymbol, marketFromCode, companyType, movingAverage, ema, macd, rsi, enrichBars, cagr, maxDrawdown, annualizedVolatility, buildScores };
  const ResearchData = { searchStocks, fetchQuote, fetchBars, fetchFundamentals, fetchInformation, refreshResearch, getCachedResearch, shouldRefresh, setWatchlist, listWatchlist, listRecent, isWatched, DB_NAME };
  root.ResearchCore = ResearchCore;
  root.ResearchData = ResearchData;
  if (typeof module !== "undefined" && module.exports) module.exports = { ResearchCore, ResearchData };
})();

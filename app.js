(() => {
  "use strict";

  const Data = window.ResearchData;
  const Core = window.ResearchCore;
  const Filings = window.ResearchFilings;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const COLORS = { grid: "#2d291d", muted: "#8e8879", gold: "#f4cd69", orange: "#ff9f43", violet: "#a78bfa", magenta: "#ff4fa3", cyan: "#39d6d0", red: "#ff4967", green: "#34d399", white: "#f6f1df", base: "#080806" };
  const FONT_SCALE_KEY = "ashareResearchPwa.fontScale";
  const TECHNICAL_RANGES = {
    "1y": { years: 1, interval: "day", label: "1年·日K" },
    "3y": { years: 3, interval: "week", label: "3年·周K" },
    "5y": { years: 5, interval: "month", label: "5年·月K" },
    "10y": { years: 10, interval: "month", label: "10年·月K" }
  };
  const state = {
    symbol: Core.normalizeSymbol(new URLSearchParams(location.search).get("symbol")) || "000792.SZ",
    research: null,
    technicalRange: "10y",
    infoFilter: "全部",
    evidenceFilter: "all",
    filingState: null,
    filingDiscovery: null,
    activeEvidence: null,
    filingAbortController: null,
    searching: false
  };

  function applyFontScale(value, persist = false) {
    const scale = value === "large" ? "large" : "comfortable";
    document.documentElement.dataset.fontScale = scale;
    const button = $("#font-scale-toggle");
    if (button) {
      const large = scale === "large";
      button.setAttribute("aria-pressed", String(large));
      button.setAttribute("aria-label", large ? "切换为舒适字体" : "切换为大字");
      button.title = large ? "当前为大字，点击恢复舒适字体" : "当前为舒适字体，点击切换大字";
    }
    if (persist) {
      try { localStorage.setItem(FONT_SCALE_KEY, scale); } catch (_) { /* 显示偏好无法持久化时仍保持当前会话 */ }
    }
    return scale;
  }

  const chartLabelSize = () => document.documentElement.dataset.fontScale === "large" ? 14 : 12;
  const chartLeftMargin = () => document.documentElement.dataset.fontScale === "large" ? 52 : 48;

  const escapeHTML = (value) => String(value ?? "").replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));
  const n = (value, digits = 1) => Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "--";
  const price = (value) => Number.isFinite(Number(value)) ? Number(value).toFixed(3) : "--";
  const pct = (value) => Number.isFinite(Number(value)) ? `${Number(value).toFixed(1)}%` : "--";
  const money = (value) => {
    if (!Number.isFinite(Number(value))) return "--";
    const amount = Number(value);
    if (Math.abs(amount) >= 1e8) return `${(amount / 1e8).toFixed(1)}亿`;
    if (Math.abs(amount) >= 1e4) return `${(amount / 1e4).toFixed(1)}万`;
    return amount.toFixed(0);
  };
  const signedMoney = (value) => {
    if (!Number.isFinite(Number(value))) return "缺失";
    const amount = Number(value);
    return `${amount > 0 ? "+" : ""}${money(amount)}`;
  };
  const filingMetricValue = (item) => {
    if (!Number.isFinite(Number(item?.value))) return "--";
    if (item.unit === "元") return money(item.value);
    if (item.unit === "%") return pct(item.value);
    if (item.unit === "元/吨") return `${Number(item.value).toFixed(2)} 元/吨`;
    return `${Number(item.value).toFixed(2)}${item.unit || ""}`;
  };
  const analysisValue = (item) => {
    if (!item || !Number.isFinite(Number(item.value))) return "缺失";
    if (item.unit === "currency") return money(item.value);
    if (item.unit === "x") return `${Number(item.value).toFixed(2)}x`;
    if (item.unit === "%") return `${Number(item.value).toFixed(1)}%`;
    return n(item.value, 2);
  };
  const dateTime = (value) => value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "--";
  const evidenceStatusClass = (status) => ({ verified: "covered", review: "review", partial: "partial", notDisclosed: "not-disclosed", external: "external" }[status] || (status === "已覆盖" ? "covered" : status === "证据不足" ? "missing" : "partial"));

  function showToast(message, duration = 3200) {
    const toast = $("#toast");
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.hidden = true, duration);
  }

  function setLoading(visible, title = "正在读取真实数据", detail = "行情、财务、公告可能需要几秒钟") {
    $("#loading-title").textContent = title;
    $("#loading-detail").textContent = detail;
    $("#loading-layer").hidden = !visible;
  }

  function setDataBanner(kind, text) {
    const label = $("#data-state-label");
    label.className = kind === "live" ? "" : kind;
    label.textContent = kind === "live" ? "LIVE" : kind === "warning" ? "STALE" : "ERROR";
    $("#data-state-text").textContent = text;
    const dotClass = kind === "live" ? "status-dot" : `status-dot ${kind}`;
    $("#header-status-dot").className = dotClass;
    $("#dialog-status-dot").className = dotClass;
  }

  function switchView(target) {
    $$(".view").forEach((view) => {
      const active = view.dataset.view === target;
      view.hidden = !active;
      view.classList.toggle("active", active);
    });
    $$(".bottom-nav button").forEach((button) => {
      const active = button.dataset.target === target;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function renderQuickLists() {
    const [watchlist, recent] = await Promise.all([Data.listWatchlist(), Data.listRecent()]);
    const render = (target, rows, empty) => {
      $(target).innerHTML = rows.length ? rows.map((item) => `<button type="button" data-symbol="${escapeHTML(item.symbol)}">${escapeHTML(item.name || item.symbol)}</button>`).join("") : `<small>${empty}</small>`;
    };
    render("#watchlist-chips", watchlist, "暂无自选股");
    render("#recent-chips", recent, "暂无研究记录");
    $$(".chip-list button").forEach((button) => button.addEventListener("click", () => loadSymbol(button.dataset.symbol)));
  }

  function renderSearchResults(rows) {
    const target = $("#search-results");
    if (!rows.length) {
      target.innerHTML = '<div class="empty-state">未找到匹配股票</div>';
      target.hidden = false;
      return;
    }
    target.innerHTML = rows.map((item) => `<button class="search-result" type="button" data-symbol="${escapeHTML(item.symbol)}"><span><strong>${escapeHTML(item.name)}</strong><small>${escapeHTML(item.industry || "A股")}</small></span><b>${escapeHTML(item.symbol)}</b></button>`).join("");
    target.hidden = false;
    $$(".search-result", target).forEach((button) => button.addEventListener("click", () => {
      target.hidden = true;
      $("#stock-search").value = "";
      loadSymbol(button.dataset.symbol);
    }));
  }

  async function runSearch(value) {
    const keyword = String(value || "").trim();
    if (!keyword || state.searching) return;
    if (/^\d{6}(?:\.(?:SH|SZ|BJ))?$/i.test(keyword)) {
      $("#search-results").hidden = true;
      await loadSymbol(Core.normalizeSymbol(keyword));
      return;
    }
    state.searching = true;
    try {
      renderSearchResults(await Data.searchStocks(keyword));
    } catch (error) {
      renderSearchResults([]);
      showToast(`搜索失败：${error.message || error}`);
    } finally {
      state.searching = false;
    }
  }

  function chartScaffold(width, height, margins) {
    return { left: margins.left, right: width - margins.right, top: margins.top, bottom: height - margins.bottom, width: width - margins.left - margins.right, height: height - margins.top - margins.bottom };
  }

  function gridMarkup(plot, min, max, formatter = (value) => n(value, 1)) {
    return [0, .25, .5, .75, 1].map((ratio) => {
      const y = plot.top + plot.height * ratio;
      const value = max - (max - min) * ratio;
      return `<line x1="${plot.left}" y1="${y}" x2="${plot.right}" y2="${y}" stroke="${COLORS.grid}"/><text x="${plot.left - 5}" y="${y + 4}" fill="${COLORS.muted}" font-size="${chartLabelSize()}" text-anchor="end">${formatter(value)}</text>`;
    }).join("");
  }

  function linePath(values, x, y) {
    let path = "", open = false;
    values.forEach((value, index) => {
      if (value == null || !Number.isFinite(value)) { open = false; return; }
      path += `${open ? "L" : "M"}${x(index).toFixed(2)},${y(value).toFixed(2)} `;
      open = true;
    });
    return path;
  }

  function renderMultiLineChart(targetSelector, labels, series, options = {}) {
    const target = $(targetSelector);
    if (!labels.length || !series.some((item) => item.values.some((value) => value != null))) {
      target.innerHTML = '<div class="empty-state">当前报告期数据不足</div>';
      return;
    }
    const width = 360, height = options.height || 210;
    const plot = chartScaffold(width, height, { left: chartLeftMargin(), right: 10, top: 12, bottom: chartLabelSize() + 20 });
    const all = series.flatMap((item) => item.values).filter((value) => value != null && Number.isFinite(value));
    let min = options.zeroBase === false ? Math.min(...all) : Math.min(0, ...all);
    let max = Math.max(...all);
    if (max === min) { max += 1; min -= 1; }
    const pad = (max - min) * .08; max += pad; if (options.zeroBase === false) min -= pad;
    const x = (index) => plot.left + plot.width * index / Math.max(1, labels.length - 1);
    const y = (value) => plot.bottom - (value - min) / (max - min) * plot.height;
    target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${gridMarkup(plot,min,max,options.formatter)}${series.map((item) => `<path d="${linePath(item.values,x,y)}" fill="none" stroke="${item.color}" stroke-width="${item.width || 2}" vector-effect="non-scaling-stroke"/>${item.values.map((value,index) => value == null ? "" : `<circle cx="${x(index)}" cy="${y(value)}" r="2.2" fill="${item.color}"/>`).join("")}`).join("")}${labels.map((label,index) => `<text x="${x(index)}" y="${height - 8}" fill="${COLORS.muted}" font-size="${chartLabelSize()}" text-anchor="middle">${escapeHTML(label)}</text>`).join("")}</svg>`;
  }

  function renderPriceChart(rows) {
    const width = 360, height = 365;
    const plot = chartScaffold(width, height, { left: chartLeftMargin(), right: 10, top: 12, bottom: 98 });
    const volumePlot = { left: plot.left, right: plot.right, top: 286, bottom: 334, width: plot.width, height: 48 };
    const values = rows.flatMap((row) => [row.high, row.low, row.ma5, row.ma10, row.ma20, row.ma60, row.bollUpper, row.bollLower]).filter((value) => value != null && Number.isFinite(Number(value)));
    if (!values.length) return;
    const rawMin = Math.min(...values), rawMax = Math.max(...values), padding = Math.max((rawMax - rawMin) * .04, rawMax * .01);
    const min = rawMin - padding, max = rawMax + padding;
    const slot = plot.width / Math.max(1, rows.length);
    const x = (index) => plot.left + slot * (index + .5);
    const y = (value) => plot.bottom - (value - min) / (max - min || 1) * plot.height;
    const maxVolume = Math.max(1, ...rows.map((row) => Number(row.volume) || 0));
    const volumeY = (value) => volumePlot.bottom - (Number(value) || 0) / maxVolume * volumePlot.height;
    const candleWidth = Math.max(1.15, Math.min(7, slot * .64));
    const candles = rows.map((row, index) => {
      const open = Number(row.open ?? row.close), close = Number(row.close), high = Number(row.high ?? row.close), low = Number(row.low ?? row.close);
      const color = close > open ? COLORS.red : close < open ? COLORS.green : COLORS.gold;
      const bodyTop = Math.min(y(open), y(close)), bodyHeight = Math.max(1.25, Math.abs(y(open) - y(close)));
      const volumeTop = volumeY(row.volume);
      return `<g class="k-candle ${close > open ? "rise" : close < open ? "fall" : "flat"}" data-index="${index}"><line x1="${x(index)}" y1="${y(high)}" x2="${x(index)}" y2="${y(low)}" stroke="${color}" stroke-width="1" vector-effect="non-scaling-stroke"/><rect x="${x(index)-candleWidth/2}" y="${bodyTop}" width="${candleWidth}" height="${bodyHeight}" fill="${color}"/><rect class="volume-bar" x="${x(index)-Math.max(1,candleWidth*.42)}" y="${volumeTop}" width="${Math.max(1,candleWidth*.84)}" height="${Math.max(1,volumePlot.bottom-volumeTop)}" fill="${color}" fill-opacity=".5"/></g>`;
    }).join("");
    const bollPoints = rows.map((row, index) => ({ index, upper: row.bollUpper, lower: row.bollLower })).filter((point) => Number.isFinite(point.upper) && Number.isFinite(point.lower));
    const bollArea = bollPoints.length ? `M${bollPoints.map((point) => `${x(point.index).toFixed(2)},${y(point.upper).toFixed(2)}`).join(" L")} L${bollPoints.slice().reverse().map((point) => `${x(point.index).toFixed(2)},${y(point.lower).toFixed(2)}`).join(" L")} Z` : "";
    const tickIndexes = [...new Set([0, .25, .5, .75, 1].map((ratio) => Math.round((rows.length - 1) * ratio)))];
    const dateTicks = tickIndexes.map((index) => {
      const row = rows[index], label = rows.length > 200 ? row.date.slice(0, 7) : row.date.slice(2, 7);
      return `<text x="${x(index)}" y="${height-8}" fill="${COLORS.muted}" font-size="${chartLabelSize()}" text-anchor="${index === 0 ? "start" : index === rows.length-1 ? "end" : "middle"}">${label}</text>`;
    }).join("");
    const target = $("#price-chart");
    target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="K线、成交量、MA5、MA10、MA20、MA60与布林线">${gridMarkup(plot,min,max,(value)=>price(value))}<line x1="${volumePlot.left}" y1="${volumePlot.top}" x2="${volumePlot.right}" y2="${volumePlot.top}" stroke="${COLORS.grid}"/><text x="${plot.left}" y="${volumePlot.top-6}" fill="${COLORS.muted}" font-size="${chartLabelSize()}">成交量</text>${bollArea ? `<path class="boll-band" d="${bollArea}" fill="${COLORS.violet}" fill-opacity=".08"/>` : ""}<path class="boll-line boll-upper" d="${linePath(rows.map((row)=>row.bollUpper),x,y)}" fill="none" stroke="${COLORS.violet}" stroke-width="1.1" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/><path class="boll-line boll-lower" d="${linePath(rows.map((row)=>row.bollLower),x,y)}" fill="none" stroke="${COLORS.violet}" stroke-width="1.1" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/>${candles}<path class="ma-line ma5" d="${linePath(rows.map((row)=>row.ma5),x,y)}" fill="none" stroke="${COLORS.gold}" stroke-width="1.45" vector-effect="non-scaling-stroke"/><path class="ma-line ma10" d="${linePath(rows.map((row)=>row.ma10),x,y)}" fill="none" stroke="${COLORS.orange}" stroke-width="1.35" vector-effect="non-scaling-stroke"/><path class="ma-line ma20" d="${linePath(rows.map((row)=>row.ma20),x,y)}" fill="none" stroke="${COLORS.cyan}" stroke-width="1.35" vector-effect="non-scaling-stroke"/><path class="ma-line ma60" d="${linePath(rows.map((row)=>row.ma60),x,y)}" fill="none" stroke="${COLORS.white}" stroke-width="1.1" stroke-opacity=".78" vector-effect="non-scaling-stroke"/><g id="price-cursor" opacity="0"><line class="cursor-v" y1="${plot.top}" y2="${volumePlot.bottom}" stroke="${COLORS.magenta}" stroke-dasharray="3 3"/><line class="cursor-h" x1="${plot.left}" x2="${plot.right}" stroke="${COLORS.magenta}" stroke-dasharray="3 3"/><circle r="3.5" fill="${COLORS.magenta}" stroke="#fff" stroke-width="1"/></g>${dateTicks}<rect x="${plot.left}" y="${plot.top}" width="${plot.width}" height="${volumePlot.bottom-plot.top}" fill="transparent" id="price-hit"/></svg>`;
    const svg = $("svg", target), hit = $("#price-hit", target), cursor = $("#price-cursor", target);
    const showAt = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (((clientX - rect.left) / rect.width * width) - plot.left) / plot.width));
      const index = Math.round(ratio * (rows.length - 1)), row = rows[index], pointX = x(index), pointY = y(row.close);
      $(".cursor-v", cursor).setAttribute("x1", pointX); $(".cursor-v", cursor).setAttribute("x2", pointX); $(".cursor-h", cursor).setAttribute("y1", pointY); $(".cursor-h", cursor).setAttribute("y2", pointY); $("circle", cursor).setAttribute("cx", pointX); $("circle", cursor).setAttribute("cy", pointY); cursor.setAttribute("opacity", "1");
      const period = row.dateStart && row.dateStart !== row.dateEnd ? `${row.dateStart} 至 ${row.dateEnd.slice(5)}` : row.date;
      const change = Number(row.open) ? (Number(row.close) / Number(row.open) - 1) * 100 : null;
      $("#technical-focus-date").textContent = period;
      $("#technical-focus-value").textContent = `开 ${price(row.open)} · 高 ${price(row.high)} · 低 ${price(row.low)} · 收 ${price(row.close)}${change == null ? "" : ` · ${change >= 0 ? "+" : ""}${change.toFixed(1)}%`} · 量 ${money(row.volume)}`;
    };
    hit.addEventListener("pointermove", (event) => showAt(event.clientX));
    hit.addEventListener("pointerdown", (event) => showAt(event.clientX));
    hit.addEventListener("pointerleave", () => cursor.setAttribute("opacity", "0"));
  }

  function renderMacdChart(rows) {
    const width = 360, height = 150, plot = chartScaffold(width,height,{left:37,right:9,top:8,bottom:18});
    const values = rows.flatMap((row) => [row.dif,row.dea,row.histogram]).filter(Number.isFinite), bound = Math.max(.1,...values.map(Math.abs))*1.12;
    const x = (index) => plot.left + plot.width*index/Math.max(1,rows.length-1), y = (value) => plot.bottom-(value+bound)/(bound*2)*plot.height, zero=y(0), barWidth=Math.max(1,plot.width/rows.length*.65);
    $("#macd-chart").innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><line x1="${plot.left}" y1="${zero}" x2="${plot.right}" y2="${zero}" stroke="${COLORS.grid}"/>${rows.map((row,index)=>{const yy=y(row.histogram);return `<rect x="${x(index)-barWidth/2}" y="${Math.min(zero,yy)}" width="${barWidth}" height="${Math.max(1,Math.abs(yy-zero))}" fill="${row.histogram>=0?COLORS.red:COLORS.green}" fill-opacity=".72"/>`;}).join("")}<path d="${linePath(rows.map((row)=>row.dif),x,y)}" fill="none" stroke="${COLORS.gold}" stroke-width="1.4"/><path d="${linePath(rows.map((row)=>row.dea),x,y)}" fill="none" stroke="${COLORS.cyan}" stroke-width="1.4"/></svg>`;
  }

  function renderRsiChart(rows) {
    const width=360,height=130,plot=chartScaffold(width,height,{left:chartLeftMargin(),right:10,top:8,bottom:20}),x=(index)=>plot.left+plot.width*index/Math.max(1,rows.length-1),y=(value)=>plot.bottom-value/100*plot.height;
    $("#rsi-chart").innerHTML=`<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><rect x="${plot.left}" y="${y(70)}" width="${plot.width}" height="${y(30)-y(70)}" fill="${COLORS.gold}" fill-opacity=".035"/><line x1="${plot.left}" y1="${y(70)}" x2="${plot.right}" y2="${y(70)}" stroke="${COLORS.red}" stroke-dasharray="3 3"/><line x1="${plot.left}" y1="${y(30)}" x2="${plot.right}" y2="${y(30)}" stroke="${COLORS.green}" stroke-dasharray="3 3"/><path d="${linePath(rows.map((row)=>row.rsi),x,y)}" fill="none" stroke="${COLORS.magenta}" stroke-width="1.8"/><text x="${plot.left-5}" y="${y(70)+4}" fill="${COLORS.muted}" font-size="${chartLabelSize()}" text-anchor="end">70</text><text x="${plot.left-5}" y="${y(30)+4}" fill="${COLORS.muted}" font-size="${chartLabelSize()}" text-anchor="end">30</text></svg>`;
  }

  function renderHeader(research) {
    const quote = research.quote || {}, stock = research.stock || {};
    $("#stock-name").childNodes[0].nodeValue = `${quote.name || stock.name || "未知股票"} `;
    $("#stock-code").textContent = research.symbol;
    $("#stock-industry").textContent = `${quote.industry || stock.industry || "未分类"} · ${templateLabel(quote.companyType || stock.companyType)}`;
    $("#stock-meta").textContent = `行情 ${quote.quoteSource || quote.source || "--"} · ${dateTime(quote.fetchedAt)}`;
    $("#latest-price").textContent = price(quote.price);
    const change = Number(quote.changePct);
    $("#latest-change").textContent = Number.isFinite(change) ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}%` : "--";
    $("#latest-change").classList.toggle("down", change < 0);
    document.title = `${quote.name || research.symbol} · A股研究`;
  }

  function templateLabel(template) {
    return ({ industrial: "普通公司", bank: "银行", broker: "券商", insurance: "保险" })[template] || "普通公司";
  }

  function renderDeepOverview(research) {
    const analysis = research.analysis;
    if (!analysis) return;
    const filingAnalysis = state.filingState?.analysis;
    $("#analysis-level").textContent = filingAnalysis?.hasAnnual ? `完整财报·原文证据${filingAnalysis.evidenceCoverage}%` : analysis.level || "证据不足";
    $("#deep-verdict").textContent = analysis.oneLineVerdict || "当前无法形成穿透结论";
    $("#analysis-scope").textContent = filingAnalysis?.hasAnnual
      ? `${filingAnalysis.reportScope}。已证实结论附财报页码；表格候选未复核前不进入数值计算。`
      : `${analysis.reportScope || "结构化筛查"}。自动分析不读取本地研究库内容，不把缺失的分部、项目或治理数据填成默认值。`;
    $("#analysis-report-date").textContent = `财务截止 ${analysis.reportDate || "--"}`;
    $("#analysis-confidence").textContent = filingAnalysis ? `财报原文覆盖 ${filingAnalysis.evidenceCoverage}%` : `三表字段覆盖 ${analysis.evidenceCompleteness || 0}%`;
    $("#analysis-version").textContent = `公式 ${filingAnalysis?.version || analysis.version || "--"}`;
    $("#five-answer-grid").innerHTML = (filingAnalysis?.fiveAnswers || analysis.fiveAnswers || []).map((item, index) => `
      <article class="answer-card">
        <div><span>0${index + 1}</span><b class="status-tag ${evidenceStatusClass(item.status)}">${escapeHTML(item.statusLabel || item.status)}</b></div>
        <h3>${escapeHTML(item.question)}</h3><p>${escapeHTML(item.answer)}</p><small>${escapeHTML(item.evidence)}</small>
      </article>`).join("") || '<div class="empty-state">五个核心问题暂无足够数据</div>';
    $("#lens-grid").innerHTML = (analysis.lenses || []).map((item) => `<article class="lens-card"><div><span>${escapeHTML(item.name)}</span><strong>${escapeHTML(item.stance)}</strong></div><p>${escapeHTML(item.basis)}</p></article>`).join("");
    $("#cycle-grid").innerHTML = (analysis.cycles || []).map((item) => `<article class="cycle-card ${item.stage === "证据不足" ? "missing" : ""}"><span>${escapeHTML(item.name)}</span><strong>${escapeHTML(item.stage)}</strong><p>${escapeHTML(item.evidence)}</p></article>`).join("");
    $("#falsification-list").innerHTML = (analysis.falsification || []).map((item) => `<article class="falsification-item"><div><strong>${escapeHTML(item.thesis)}</strong><small>${escapeHTML(item.frequency)}</small></div><p><b>软降级</b>${escapeHTML(item.soft)}</p><p><b>硬证伪</b>${escapeHTML(item.hard)}</p></article>`).join("");
  }

  function renderOverview(research) {
    renderDeepOverview(research);
    const scores = research.scores;
    const overall = scores?.overall;
    $("#overall-score").textContent = overall == null ? "--" : overall;
    $("#overall-ring").style.setProperty("--score-angle", `${(overall || 0) * 3.6}deg`);
    const label = overall == null ? "证据不足" : overall >= 80 ? "质量突出" : overall >= 70 ? "稳健观察" : overall >= 60 ? "中性跟踪" : "谨慎验证";
    $("#overall-label").textContent = label;
    $("#overall-summary").textContent = overall == null ? `辅助指标完整度 ${scores?.completeness || 0}%，不足时不输出筛选分。` : "该分数只用于快速筛选；正式判断以上方利润桥、现金桥、估值与证伪为准。";
    $("#score-template").textContent = `行业模板 ${templateLabel(scores?.template)}`;
    $("#score-completeness").textContent = `数据完整度 ${scores?.completeness || 0}%`;
    $("#score-grid").innerHTML = (scores?.dimensions || []).map((item) => `<article class="score-card ${item.key === "risk" ? "risk" : ""}"><button class="score-button" type="button" aria-expanded="false"><div><small>${escapeHTML(item.subtitle)}</small><h3>${escapeHTML(item.label)}</h3><small>完整度 ${item.completeness}%</small></div><strong class="score-value">${item.value == null ? "--" : item.value}</strong></button><div class="score-bar"><i style="width:${item.value || 0}%"></i></div><div class="score-detail" hidden><p>权重 ${item.weight}% · 计算时间 ${escapeHTML(dateTime(scores.calculatedAt))}</p>${item.rules.map((rule) => `<div class="rule-row ${rule.tone}"><div><strong>${escapeHTML(rule.label)}</strong><small>${escapeHTML(rule.threshold)}</small></div><div class="rule-points"><b>${escapeHTML(rule.value)}</b><br>${rule.available ? `${n(rule.points,0)}/${rule.maxPoints}` : "未计分"}</div></div>`).join("")}</div></article>`).join("");
    $$(".score-button").forEach((button) => button.addEventListener("click", () => {
      const detail = button.parentElement.querySelector(".score-detail"), open = detail.hidden;
      detail.hidden = !open; button.setAttribute("aria-expanded", String(open));
    }));
    const q = research.quote;
    $("#snapshot-grid").innerHTML = [
      ["市盈率", q.pe > 0 ? `${n(q.pe,2)}x` : "不适用", q.peSource || "公开估值字段"],
      ["市净率", q.pb != null ? `${n(q.pb,2)}x` : "--", q.pbSource || "公开估值字段"],
      ["总市值", money(q.marketCap), q.industry || "未分类"]
    ].map(([label,value,note]) => `<article class="snapshot-item"><span>${label}</span><strong>${value}</strong><small>${escapeHTML(note)}</small></article>`).join("");
    $("#overview-signals").innerHTML = (research.signals || []).map((item) => `<article class="signal-item ${item.tone}"><i></i><div><strong>${escapeHTML(item.title)}</strong><p>${escapeHTML(item.text)}</p></div><small>${escapeHTML(item.source)}</small></article>`).join("");
  }

  function renderDeepFundamentals(research) {
    const analysis = research.analysis;
    if (!analysis) return;
    const bridge = analysis.bridge || {};
    $("#profit-bridge-period").textContent = bridge.available ? `${bridge.comparePeriod} → ${bridge.currentPeriod} · 覆盖${bridge.coverage}%` : "同口径不足";
    $("#profit-bridge-verdict").textContent = bridge.verdict || bridge.gap || "缺少同口径数据";
    $("#profit-bridge-list").innerHTML = bridge.available ? bridge.items.map((item) => `<article class="bridge-item ${item.value > 0 ? "positive" : item.value < 0 ? "negative" : "neutral"}"><div><span>${escapeHTML(item.nature)}</span><strong>${escapeHTML(item.label)}</strong><small>${escapeHTML(item.formula)}</small></div><b>${signedMoney(item.value)}</b><p>${escapeHTML(item.note)}</p></article>`).join("") : '<div class="empty-state">利润桥无法建立，已保留证据缺口</div>';

    const quality = analysis.quality || {};
    $("#quality-verdict").textContent = quality.verdict || "";
    $("#quality-grid").innerHTML = (quality.items || []).map((item) => `<article class="quality-item ${item.tone || "neutral"}"><span>${escapeHTML(item.label)}</span><strong>${analysisValue(item)}</strong><small>${escapeHTML(item.formula)}</small></article>`).join("");

    const cashUse = analysis.cashUse || {};
    $("#cash-use-period").textContent = cashUse.period || "--";
    $("#cash-use-verdict").textContent = cashUse.verdict || "";
    $("#cash-use-grid").innerHTML = (cashUse.items || []).map((item) => `<article class="cash-use-item ${item.direction}"><span>${escapeHTML(item.category)}</span><strong>${escapeHTML(item.label)}</strong><b>${item.available ? money(item.value) : "缺失"}</b></article>`).join("");
    $("#cash-use-limitation").textContent = cashUse.limitation || "";

    const asset = analysis.assetQuality || {};
    $("#asset-period").textContent = asset.period || "--";
    $("#asset-verdict").textContent = asset.verdict || "";
    $("#asset-quality-grid").innerHTML = (asset.metrics || []).map((item) => `<article class="quality-item ${item.available ? "neutral" : "missing"}"><span>${escapeHTML(item.label)}</span><strong>${analysisValue(item)}</strong><small>${escapeHTML(item.formula)}</small></article>`).join("");
    $("#asset-limitation").textContent = asset.limitation || "";

    $("#business-reality-list").innerHTML = (analysis.businessReality || []).map((item) => `<details class="reality-item"><summary><span>${escapeHTML(item.metric)}</span><strong>${escapeHTML(item.reality)}</strong></summary><div><p><b>投资意义</b>${escapeHTML(item.implication)}</p><p><b>替代解释</b>${escapeHTML(item.alternative)}</p><p><b>下一验证</b>${escapeHTML(item.next)}</p></div></details>`).join("");

    const scenarios = analysis.scenarios || {};
    $("#scenario-grid").innerHTML = scenarios.available ? scenarios.scenarios.map((item) => `<article class="scenario-card ${item.key}"><span>${escapeHTML(item.label)}</span><strong>${money(item.profit)}</strong><small>${item.impliedPE == null ? "PE N/M" : `当前市值对应 ${n(item.impliedPE, 1)}x`}</small></article>`).join("") : `<div class="empty-state">${escapeHTML(scenarios.gap || "历史盈利数据不足")}</div>`;
    $("#scenario-note").textContent = scenarios.note || "历史分布不足时不输出情景。";
  }

  function renderFundamentals(research) {
    const financials = research.fundamentals;
    const records = financials?.records || [];
    const current = records[0] || {}, annual = records.filter((row) => /年报/.test(row.reportType)).slice(0,5).reverse();
    $("#fundamental-source").textContent = `${financials?.source || "--"} · 最近报告期 ${financials?.reportDate || "--"} · 获取 ${dateTime(financials?.fetchedAt)} · 结构化数据需回到财报原文复核`;
    const metrics = [["营业收入",money(current.revenue),`同比 ${pct(current.revenueYoY)}`],["归母利润",money(current.netProfit),`同比 ${pct(current.profitYoY)}`],["经营现金流",money(current.operatingCash),current.reportType || "--"],["ROE",pct(current.roe),"加权口径"],["毛利率",pct(current.grossMargin),"披露口径"],["负债率",pct(current.debtRatio),"期末口径"]];
    $("#fundamental-metrics").innerHTML = metrics.map(([label,value,note])=>`<article class="metric-tile"><span>${label}</span><strong>${value}</strong><small>${escapeHTML(note)}</small></article>`).join("");
    const labels = annual.map((row)=>row.period.slice(0,4));
    renderMultiLineChart("#profit-chart",labels,[{values:annual.map((row)=>row.revenue/1e8),color:COLORS.gold},{values:annual.map((row)=>row.netProfit/1e8),color:COLORS.magenta}],{formatter:(value)=>n(value,0)});
    renderMultiLineChart("#cash-chart",labels,[{values:annual.map((row)=>row.operatingCash==null?null:row.operatingCash/1e8),color:COLORS.cyan},{values:annual.map((row)=>row.netProfit/1e8),color:COLORS.magenta}],{formatter:(value)=>n(value,0)});
    renderMultiLineChart("#ratio-chart",labels,[{values:annual.map((row)=>row.grossMargin),color:COLORS.red},{values:annual.map((row)=>row.roe),color:COLORS.gold},{values:annual.map((row)=>row.debtRatio),color:COLORS.green}],{zeroBase:false,formatter:(value)=>n(value,0)});
    $("#period-table-body").innerHTML = records.slice(0,12).map((row)=>`<tr><td>${escapeHTML(row.period)}</td><td>${escapeHTML(row.reportType)}</td><td>${money(row.revenue)}</td><td>${money(row.netProfit)}</td><td>${pct(row.roe)}</td></tr>`).join("");
    renderDeepFundamentals(research);
  }

  const formatBytes = (bytes) => !Number.isFinite(Number(bytes)) ? "--" : Number(bytes) >= 1024 * 1024 ? `${(Number(bytes) / 1024 / 1024).toFixed(1)}MB` : `${Math.round(Number(bytes) / 1024)}KB`;

  function updateFilingProgress(update, visible = true) {
    const panel = $("#filing-progress");
    panel.hidden = !visible;
    if (!visible) return;
    const total = Math.max(1, Number(update.total || 1)), current = Math.min(total, Number(update.current || 0));
    $("#filing-progress-bar").value = current / total * 100;
    $("#filing-progress-title").textContent = update.stage === "complete" ? "财报深读完成" : "正在本机深读财报";
    $("#filing-progress-detail").textContent = update.message || `${current}/${total}`;
  }

  function renderFilingCandidates(discovery, errorMessage = "") {
    state.filingDiscovery = discovery;
    const target = $("#filing-candidates");
    if (!discovery?.candidates?.length) {
      target.innerHTML = `<div class="empty-state">${escapeHTML(errorMessage || "公告索引中未找到完整定期报告，请选择已下载的官方PDF。")}</div>`;
      return;
    }
    const parsed = new Set(state.filingState?.filings?.map((item) => item.id) || []);
    target.innerHTML = `${errorMessage ? `<div class="empty-state">${escapeHTML(errorMessage)}</div>` : ""}${discovery.candidates.slice(0, 8).map((filing, index) => `
      <article class="filing-candidate"><div><strong>${escapeHTML(filing.title)}</strong><p>${escapeHTML(filing.period)} · ${filing.version === "revised" ? "修订版优先" : "原始版"} · ${filing.automaticUrl ? "可尝试自动读取" : "需选择PDF"}</p></div>
      <button type="button" data-filing-candidate="${index}" ${parsed.has(filing.id) ? "disabled" : ""}>${parsed.has(filing.id) ? "已深读" : "读取"}</button></article>`).join("")}`;
    $$('[data-filing-candidate]', target).forEach((button) => button.addEventListener("click", () => runDeepRead([discovery.candidates[Number(button.dataset.filingCandidate)]])));
  }

  function renderFilingAnalysis(filingState) {
    const analysis = filingState?.analysis;
    const panel = $("#filing-v2-panel"), reviewPanel = $("#evidence-review-panel");
    panel.hidden = !analysis || !filingState.filings.length;
    reviewPanel.hidden = !filingState?.evidence?.length;
    if (!analysis || !filingState.filings.length) return;
    $("#filing-v2-meta").textContent = `${analysis.version} · ${dateTime(analysis.calculatedAt)}`;
    $("#filing-summary-grid").innerHTML = [
      ["原文覆盖", `${analysis.evidenceCoverage}%`, analysis.hasAnnual ? "年度报告全文已解析" : "尚缺年度报告全文"],
      ["逐页证据", analysis.evidenceCount, `已证实 ${analysis.verifiedCount}`],
      ["待人工复核", analysis.reviewCount, "表格候选不自动进入计算"],
      ["已解析页数", analysis.pageCount, `${analysis.filingCount}份财报`]
    ].map(([label, value, note]) => `<article class="filing-summary-item"><span>${escapeHTML(label)}</span><strong>${escapeHTML(value)}</strong><small>${escapeHTML(note)}</small></article>`).join("");
    $("#filing-module-list").innerHTML = (analysis.modules || []).map((item) => `<article class="filing-module"><div><h3>${escapeHTML(item.title)}</h3><span class="status-tag ${evidenceStatusClass(item.status)}">${escapeHTML(item.statusLabel)}</span></div><p>${escapeHTML(item.verdict)}</p><small>计算纪律：${escapeHTML(item.formula)}${item.citation ? ` · ${escapeHTML(item.citation)}` : ""}</small>${item.calculations?.length ? `<div class="filing-calculation-list">${item.calculations.map((metric) => `<div><span>${escapeHTML(metric.label)}</span><strong>${escapeHTML(filingMetricValue(metric))}</strong><small>${escapeHTML(metric.formula)} · ${escapeHTML(metric.citations.join("；"))}</small></div>`).join("")}</div>` : ""}${item.structuredMetrics?.length ? `<details class="structured-metrics"><summary>查看结构化三表勾稽</summary>${item.structuredMetrics.map((metric) => `<div><span>${escapeHTML(metric.label)}</span><strong>${escapeHTML(filingMetricValue(metric))}</strong><small>${escapeHTML(metric.formula)}</small></div>`).join("")}</details>` : ""}</article>`).join("");
    $("#narrative-checks").innerHTML = analysis.narrativeChecks?.length ? analysis.narrativeChecks.map((item) => `<article class="narrative-item"><div><strong>${item.status === "supported" ? "有数字支持" : "仅部分支持"}</strong><span class="status-tag ${item.status === "supported" ? "covered" : "review"}">${item.status === "supported" ? "supported" : "partly supported"}</span></div><p>${escapeHTML(item.claim)}</p><p>${escapeHTML(item.verdict)}</p></article>`).join("") : '<div class="empty-state">未检索到可规则核验的管理层表述。</div>';
    $("#filing-risk-map").innerHTML = (analysis.riskMap || []).map((item) => `<article class="risk-map-item"><div><strong>${escapeHTML(item.horizon)}风险</strong><small>${escapeHTML(item.source)}</small></div><p>${escapeHTML(item.risk)}</p></article>`).join("");
  }

  function renderFilingLibrary(filingState) {
    const target = $("#filing-library");
    if (!filingState?.filings?.length) {
      target.innerHTML = '<div class="empty-state">尚未保存财报，现有分析仅使用结构化三表。</div>';
      return;
    }
    target.innerHTML = filingState.filings.map((filing) => `<article class="filing-record"><div><strong>${escapeHTML(filing.title)}</strong><p>${escapeHTML(filing.period || "报告期未知")} · ${filing.pageCount || 0}页 · ${formatBytes(filing.byteSize)} · ${filing.acquisition === "upload" ? "本机选择" : "自动读取"}</p><p>${escapeHTML(filing.source || "财报原文")} · ${filing.blob ? "PDF原文已离线保留" : "仅保留解析结果"}</p></div><div class="filing-record-actions">${filing.officialUrl ? `<a href="${escapeHTML(filing.officialUrl)}" target="_blank" rel="noopener noreferrer">官方披露</a>` : ""}${filing.announcementUrl ? `<a href="${escapeHTML(filing.announcementUrl)}" target="_blank" rel="noopener noreferrer">索引页</a>` : ""}<button type="button" data-delete-filing="${escapeHTML(filing.id)}">删除</button></div></article>`).join("");
    $$('[data-delete-filing]', target).forEach((button) => button.addEventListener("click", async () => {
      if (!confirm("仅删除当前设备中的这份财报、逐页文字和证据，确定继续？")) return;
      try {
        const next = await Filings.deleteFiling(state.symbol, button.dataset.deleteFiling, state.research);
        renderFilingState(next); showToast("本机财报与证据已删除");
      } catch (error) { showToast(`删除失败：${error.message || error}`, 5000); }
    }));
  }

  function renderEvidenceList(filingState) {
    const target = $("#filing-evidence-list");
    const rows = (filingState?.evidence || []).filter((item) => state.evidenceFilter === "all" || item.status === state.evidenceFilter);
    target.innerHTML = rows.length ? rows.map((item) => `<button class="evidence-card ${escapeHTML(item.status)}" type="button" data-evidence-id="${escapeHTML(item.id)}"><div><strong>${escapeHTML(item.label)}</strong><span class="status-tag ${evidenceStatusClass(item.status)}">${escapeHTML(Filings.statusLabel(item.status))}</span></div><p>${escapeHTML(item.excerpt.slice(0, 230))}</p><small>${escapeHTML(item.reportTitle)} · p.${item.sourcePage} · ${escapeHTML(item.section || "财报正文")}${item.verification === "user" ? " · 用户已复核" : ""}${item.calculationEligible ? " · 可进入勾稽" : item.reviewReasons?.length ? ` · ${escapeHTML(item.reviewReasons.join("、"))}` : ""}</small></button>`).join("") : '<div class="empty-state">当前筛选没有证据。</div>';
    $$('[data-evidence-id]', target).forEach((button) => button.addEventListener("click", () => openEvidenceDialog(button.dataset.evidenceId)));
  }

  function renderFilingState(filingState) {
    state.filingState = filingState;
    const analysis = filingState?.analysis;
    $("#filing-status-label").textContent = analysis?.hasAnnual ? "完整年报已深读" : filingState?.filings?.length ? "已读定期报告，缺完整年报" : "尚未深读完整财报";
    $("#filing-status-label").className = `status-tag ${analysis?.hasAnnual ? "covered" : "partial"}`;
    $("#filing-coverage").textContent = `原文证据覆盖 ${analysis?.evidenceCoverage ?? 0}%`;
    $("#filing-storage").textContent = `本机保存 ${filingState?.filings?.length || 0} 份 · ${filingState?.evidence?.length || 0} 条证据`;
    renderFilingLibrary(filingState);
    renderFilingAnalysis(filingState);
    renderEvidenceList(filingState);
    if (state.research) { renderDeepOverview(state.research); renderInformation(state.research); }
  }

  async function loadFilingState(research) {
    const current = await Data.getFilingState(research.symbol);
    if (current.filings.length || current.evidence.length) {
      const analysis = current.analysis?.version === Filings.ENGINE_VERSION ? current.analysis : Filings.buildDeepAnalysisV2(research, current.evidence, current.filings);
      if (analysis !== current.analysis) await Data.saveFilingAnalysis(research.symbol, analysis);
      current.analysis = analysis;
    }
    renderFilingState(current);
    return current;
  }

  async function importOneFiling(filing, source) {
    state.filingAbortController = new AbortController();
    const controller = state.filingAbortController;
    $("#cancel-deep-read").hidden = false;
    try {
      const result = await Filings.importFiling(source || filing.automaticUrl, filing, updateFilingProgress, { signal: controller.signal, keepBlob: source instanceof Blob || Boolean($("#keep-auto-pdf")?.checked) });
      const next = await Filings.rebuildAnalysis(state.research);
      renderFilingState(next);
      if (state.filingDiscovery) renderFilingCandidates(state.filingDiscovery);
      return result;
    } catch (error) {
      if (controller.signal.aborted) throw new DOMException("已取消财报解析", "AbortError");
      throw error;
    } finally {
      state.filingAbortController = null;
      $("#cancel-deep-read").hidden = true;
    }
  }

  async function runDeepRead(filings) {
    if (!state.research || state.filingAbortController) return;
    const discovery = state.filingDiscovery || Filings.discoverFilings(state.symbol, state.research.information?.items || []);
    renderFilingCandidates(discovery);
    const selected = filings || discovery.preferred;
    if (!selected.length) { showToast("没有可自动读取的完整报告，请选择已下载的官方PDF", 5000); return; }
    let completed = 0;
    for (const filing of selected) {
      if (state.filingState?.filings?.some((item) => item.id === filing.id)) continue;
      try {
        await importOneFiling(filing);
        completed += 1;
      } catch (error) {
        if (error.name === "AbortError") { showToast("财报解析已取消"); break; }
        renderFilingCandidates(discovery, `自动读取失败：${error.message || error}。请打开公告下载PDF后选择文件。`);
        showToast("自动读取失败，请使用“选择财报PDF”", 6000);
        break;
      }
    }
    if (completed) showToast(`已完成 ${completed} 份财报的逐页深读`, 5000);
    setTimeout(() => updateFilingProgress({}, false), 1800);
  }

  async function handleFilingUpload(file) {
    if (!file || !state.research || state.filingAbortController) return;
    const title = file.name.replace(/\.pdf$/i, "");
    const type = /半年度/.test(title) ? "half" : /第一季度/.test(title) ? "q1" : /第三季度/.test(title) ? "q3" : /年度/.test(title) ? "annual" : "periodic";
    const year = title.match(/20\d{2}/)?.[0] || "";
    const period = type === "annual" ? `${year}-12-31` : type === "half" ? `${year}-06-30` : type === "q1" ? `${year}-03-31` : type === "q3" ? `${year}-09-30` : "";
    const filing = { id: `upload-${state.symbol}-${Date.now()}`, symbol: state.symbol, title, reportType: type, period, reportDate: new Date().toISOString().slice(0, 10), version: /修订|更正|更新/.test(title) ? "revised" : "original", announcementUrl: "", automaticUrl: "", source: "用户选择的财报原文", acquisition: "upload", status: "available" };
    try {
      await importOneFiling(filing, file); showToast("PDF已在本机完成逐页解析", 5000);
    } catch (error) {
      if (error.name === "AbortError") showToast("财报解析已取消");
      else showToast(`PDF解析失败：${error.message || error}`, 7000);
    } finally { $("#filing-upload-input").value = ""; setTimeout(() => updateFilingProgress({}, false), 1800); }
  }

  function openEvidenceDialog(evidenceId) {
    const item = state.filingState?.evidence?.find((entry) => entry.id === evidenceId);
    if (!item) return;
    state.activeEvidence = item;
    const filing = state.filingState.filings.find((entry) => entry.id === item.reportId) || {};
    $("#evidence-dialog-title").textContent = item.label;
    $("#evidence-dialog-meta").innerHTML = `<span>${escapeHTML(Filings.statusLabel(item.status))}</span><span>${escapeHTML(item.reportTitle)}</span><span>第 ${item.sourcePage} 页</span><span>${escapeHTML(item.scope)}</span>`;
    $("#evidence-dialog-excerpt").textContent = item.excerpt;
    $("#evidence-dialog-candidates").innerHTML = (item.numericCandidates || []).map((value) => `<span>${escapeHTML(value)}</span>`).join("");
    $("#evidence-edit-label").value = item.label || "";
    $("#evidence-edit-value").value = item.value ?? "";
    $("#evidence-edit-unit").value = item.unit || "";
    $("#evidence-edit-note").value = item.userNote || "";
    const source = $("#open-evidence-source"); source.hidden = !(filing.officialUrl || filing.announcementUrl); source.href = filing.officialUrl || filing.announcementUrl || "#";
    $("#filing-page-canvas").replaceWith($("#filing-page-canvas").cloneNode());
    $("#filing-page-message").hidden = false; $("#filing-page-message").textContent = "点击“查看原页”后在本机渲染对应PDF页。";
    $("#evidence-dialog").showModal();
  }

  async function confirmActiveEvidence() {
    const item = state.activeEvidence;
    if (!item || !state.research) return;
    const rawValue = $("#evidence-edit-value").value.trim();
    const parsedValue = rawValue === "" ? undefined : Number(rawValue.replace(/,/g, ""));
    if (rawValue !== "" && !Number.isFinite(parsedValue)) {
      showToast("修正值必须是有效数字；没有可靠数值时可以留空", 5000);
      return;
    }
    try {
      const next = await Filings.verifyEvidence(state.symbol, item.id, {
        label: $("#evidence-edit-label").value.trim(),
        value: parsedValue,
        unit: $("#evidence-edit-unit").value.trim(),
        note: $("#evidence-edit-note").value.trim()
      }, state.research);
      renderFilingState(next);
      $("#evidence-dialog").close();
      state.activeEvidence = null;
      showToast("证据已标记为用户复核；原文页码和修改记录已保留", 5000);
    } catch (error) {
      showToast(`证据保存失败：${error.message || error}`, 6000);
    }
  }

  async function renderActiveEvidencePage() {
    const item = state.activeEvidence;
    if (!item) return;
    const message = $("#filing-page-message"), canvas = $("#filing-page-canvas"), button = $("#render-evidence-page");
    message.hidden = false; message.textContent = "正在本机渲染原页…"; button.disabled = true;
    try {
      await Filings.renderFilingPage(state.symbol, item.reportId, item.sourcePage, canvas);
      message.hidden = true;
    } catch (error) {
      message.hidden = false; message.textContent = error.message || String(error);
    } finally {
      button.disabled = false;
    }
  }

  function renderTechnicals(research) {
    const tech = research.scores?.technical;
    if (!tech?.bars?.length) return;
    const adjusted = research.bars?.adjustment !== "raw";
    $("#view-technical .intro-block h2").textContent = adjusted ? "前复权日线研究" : "日线研究（原始口径）";
    $("#view-technical .intro-block p").textContent = adjusted ? "读取约十年真实前复权日K；1年显示日K、3年显示周K、5年与10年显示月K，均由日线聚合。MA5/10/20/60、BOLL(20,2σ)、MACD和RSI仍按日线计算。" : "当前数据源未提供前复权，以下K线按原始日线及其周/月聚合显示；MA5/10/20/60与BOLL(20,2σ)均按日线计算并明确标记，不代表未来走势。";
    const latest = tech.latest, range = TECHNICAL_RANGES[state.technicalRange] || TECHNICAL_RANGES["10y"];
    const cutoff = new Date(`${latest.date}T00:00:00Z`); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - range.years);
    const cutoffDate = cutoff.toISOString().slice(0, 10);
    const selectedRows = tech.bars.filter((row) => row.date >= cutoffDate);
    const dailyRows = selectedRows.length ? selectedRows : tech.bars, rows = Core.aggregateBars(dailyRows, range.interval);
    const limitedHistory = tech.bars[0]?.date > cutoffDate;
    $("#technical-focus-date").textContent = latest.date;
    $("#technical-focus-value").textContent = `开 ${price(latest.open)} · 高 ${price(latest.high)} · 低 ${price(latest.low)} · 收 ${price(latest.close)} · 量 ${money(latest.volume)}`;
    $("#technical-period-note").textContent = `${range.label} · ${dailyRows[0]?.date || "--"} 至 ${dailyRows.at(-1)?.date || "--"} · ${dailyRows.length}个交易日${limitedHistory ? " · 上市历史不足所选区间，已展示全部可用数据" : ""}${range.interval === "day" ? "" : " · 指标按日线计算、期末取样"}`;
    const maPosition = (value) => value == null ? "样本不足" : latest.close >= value ? "价格在上" : "价格在下";
    const bollState = latest.bollUpper == null ? "样本不足" : latest.close > latest.bollUpper ? "突破上轨" : latest.close < latest.bollLower ? "跌破下轨" : `轨道内 · 宽${pct(latest.bollWidth)}`;
    const metrics=[["MA5",price(latest.ma5),maPosition(latest.ma5)],["MA10",price(latest.ma10),maPosition(latest.ma10)],["MA20 / BOLL中",price(latest.ma20),maPosition(latest.ma20)],["MA60",price(latest.ma60),maPosition(latest.ma60)],["BOLL(20,2σ)",latest.bollUpper==null?"--":`${price(latest.bollLower)}–${price(latest.bollUpper)}`,bollState],["MACD",n(latest.histogram,3),latest.histogram==null?"样本不足":latest.histogram>=0?"红柱":"绿柱"],["RSI14",n(latest.rsi,1),latest.rsi==null?"样本不足":latest.rsi>70?"偏热":latest.rsi<30?"偏弱":"中性"],["波动率",pct(tech.volatility),tech.volatility==null?"样本不足":"年化估算"]];
    $("#technical-metrics").innerHTML=metrics.map(([label,value,note])=>`<article class="metric-tile"><span>${label}</span><strong>${value}</strong><small>${note}</small></article>`).join("");
    renderPriceChart(rows); renderMacdChart(rows); renderRsiChart(rows);
    $("#level-grid").innerHTML=`<article class="level-card support"><span>20日规则支撑</span><strong>${price(tech.support)}</strong></article><article class="level-card resistance"><span>20日规则压力</span><strong>${price(tech.resistance)}</strong></article>`;
  }

  function renderInformation(research) {
    const info=research.information, items=(info?.items||[]).filter((item)=>state.infoFilter==="全部"||item.type===state.infoFilter);
    const analysis=research.analysis||{};
    const filingAnalysis=state.filingState?.analysis;
    $("#information-source").textContent=`${info?.source||"--"} · ${info?.reportDate||"--"}`;
    $("#information-list").innerHTML=items.length?items.map((item)=>`<a class="news-item" href="${escapeHTML(item.url)}" target="_blank" rel="noopener noreferrer"><div class="news-meta"><b class="${escapeHTML(item.type)}">${escapeHTML(item.type)}</b><span>${escapeHTML(item.date)}</span><span>${escapeHTML(item.source)}</span></div><h3>${escapeHTML(item.title)}</h3>${item.summary?`<p>${escapeHTML(item.summary)}</p>`:""}<small>${escapeHTML(item.category||"查看原文")} ↗</small></a>`).join(""):'<div class="empty-state">当前分类暂无可用条目</div>';
    $("#risk-list").innerHTML=(research.signals||[]).map((item)=>`<article class="risk-item"><i></i><div><strong>${escapeHTML(item.title)}</strong><p>${escapeHTML(item.text)}</p></div><small>${escapeHTML(item.source)}</small></article>`).join("");
    $("#tracking-list").innerHTML=(analysis.tracking||[]).map((item)=>`<li>${escapeHTML(item)}</li>`).join("");
    const gaps=filingAnalysis?.gaps||analysis.evidenceGaps||[];
    $("#evidence-gap-list").innerHTML=gaps.map((item)=>`<article class="gap-item"><div><strong>${escapeHTML(item.title)}</strong>${item.status?`<span class="status-tag ${evidenceStatusClass(item.status)}">${escapeHTML(Filings.statusLabel(item.status))}</span>`:""}</div><p>${escapeHTML(item.reason)}</p><small><b>取得路径</b>${escapeHTML(item.route)}</small></article>`).join("");
    const checklist=filingAnalysis?.modules?.map((item)=>({module:item.title,status:item.status,statusLabel:item.statusLabel,note:item.verdict}))||analysis.checklist||[];
    $("#analysis-checklist").innerHTML=checklist.map((item)=>`<article class="check-item"><div><strong>${escapeHTML(item.module)}</strong><span class="status-tag ${item.statusLabel ? evidenceStatusClass(item.status) : item.status === "已覆盖" ? "covered" : item.status === "证据不足" ? "missing" : "partial"}">${escapeHTML(item.statusLabel||item.status)}</span></div><p>${escapeHTML(item.note)}</p></article>`).join("");
  }

  async function renderResearch(research) {
    state.research=research;
    renderHeader(research); renderOverview(research); renderFundamentals(research); renderTechnicals(research); renderInformation(research);
    const watched=await Data.isWatched(research.symbol),button=$("#watch-toggle");
    button.classList.toggle("active",watched);button.setAttribute("aria-pressed",String(watched));button.textContent=watched?"★ 已自选":"＋ 自选";
    const stale=research.stale||research.cached||research.quote?.isStale;
    setDataBanner(stale?"warning":"live",stale?`显示设备缓存 · ${research.quote?.tradeDate||"未知交易日"}`:`真实数据 · 交易日 ${research.bars?.reportDate||research.quote?.tradeDate||"--"} · ${research.quote?.source||"--"}`);
    await loadFilingState(research);
    updateStatusDialog(research,stale);
  }

  function updateStatusDialog(research,stale) {
    $("#dialog-status-title").textContent=stale?"正在使用缓存或部分降级":"真实数据已更新";
    const statementCoverage=research.fundamentals?.statementCoverage||{};
    const statementText=[["main","主要指标"],["income","利润表"],["balance","资产负债表"],["cashflow","现金流量表"]].map(([key,label])=>`${label}${statementCoverage[key]?"✓":"×"}`).join(" · ");
    const filingAnalysis=state.filingState?.analysis;
    const rows=[["研究标的",`${research.quote?.name||"--"} ${research.symbol}`],["行情",`${research.quote?.source||"--"} · ${research.quote?.tradeDate||"--"}`],["财务",`${research.fundamentals?.source||"--"} · ${research.fundamentals?.reportDate||"--"}`],["三表覆盖",statementText],["穿透分析",filingAnalysis?`${filingAnalysis.reportScope} · 原文证据${filingAnalysis.evidenceCoverage}%`:`${research.analysis?.level||"证据不足"} · 三表字段${research.analysis?.evidenceCompleteness||0}%`],["财报原文",`${state.filingState?.filings?.length||0}份 · ${state.filingState?.evidence?.length||0}条逐页证据`],["资讯",`${research.information?.source||"--"} · ${research.information?.items?.length||0}条`],["辅助评分",research.scores?.overall==null?`证据不足 ${research.scores?.completeness||0}%`:`${research.scores.overall}分 · 完整度${research.scores.completeness}%`],["本地数据库",`${Data.DB_NAME} · v3`],["离线缓存",$("#offline-state")?.textContent||"应用外壳缓存"]];
    $("#status-details").innerHTML=rows.map(([key,value])=>`<div><dt>${escapeHTML(key)}</dt><dd>${escapeHTML(value)}</dd></div>`).join("");
  }

  function exportResearchSnapshot() {
    if (!state.research) { showToast("当前没有可导出的研究数据"); return; }
    const filingState=state.filingState||{};
    const payload={schemaVersion:3,exportedAt:new Date().toISOString(),scope:filingState.analysis?.hasAnnual?"完整财报逐页证据＋结构化三表":"结构化三表＋本机财报证据",research:state.research,filingDeepRead:{filings:(filingState.filings||[]).map(({blob,...item})=>item),evidence:filingState.evidence||[],analysis:filingState.analysis||null}};
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json;charset=utf-8"});
    const url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download=`${state.research.quote?.name||"A股研究"}-${state.symbol}-${new Date().toISOString().slice(0,10)}.json`;
    document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);showToast("研究快照已导出");
  }

  async function loadSymbol(symbol, force=false) {
    const normalized=Core.normalizeSymbol(symbol);
    if(!normalized){showToast("请输入有效的六位A股代码");return;}
    if(normalized!==state.symbol){
      state.filingAbortController?.abort();
      state.filingState=null;state.filingDiscovery=null;state.activeEvidence=null;state.evidenceFilter="all";
      $$("[data-evidence-filter]").forEach((item)=>item.classList.toggle("active",item.dataset.evidenceFilter==="all"));
    }
    state.symbol=normalized;history.replaceState(null,"",`${location.pathname}?symbol=${encodeURIComponent(normalized)}`);
    const cached=await Data.getCachedResearch(normalized);
    if(cached) await renderResearch(cached);
    if(!navigator.onLine){if(!cached){setDataBanner("error","当前离线，且该股票尚未缓存");showToast("联网研究一次后才能离线查看");}return;}
    if(!force&&cached&&!Data.shouldRefresh(cached)){await renderQuickLists();return;}
    setLoading(!cached,cached?"正在后台更新":"正在建立真实研究档案",cached?"当前缓存可继续浏览":"行情、K线、财务、公告、新闻和研报正在读取");
    if(cached)setDataBanner("warning","正在更新真实数据，当前显示上次缓存");
    try{
      const research=await Data.refreshResearch(normalized);await renderResearch(research);await renderQuickLists();
      if(research.errors?.length)showToast(`已更新，部分来源降级：${research.errors[0]}`,5000);
    }catch(error){
      if(cached){setDataBanner("warning",`更新失败，继续显示缓存：${error.message||error}`);showToast("更新失败，已保留上次数据",5000);}else{setDataBanner("error",`真实数据读取失败：${error.message||error}`);showToast("无法建立研究档案，请稍后重试",5000);}
    }finally{setLoading(false);}
  }

  async function setupServiceWorker() {
    if(location.protocol==="file:"){setDataBanner("warning","请通过HTTP或GitHub Pages打开，file:// 无法启用真实数据与离线缓存");return;}
    if(!("serviceWorker" in navigator))return;
    try{await navigator.serviceWorker.register("./service-worker.js",{scope:"./"});await navigator.serviceWorker.ready;}catch(error){console.error("Service Worker registration failed",error);showToast("离线缓存注册失败，仍可在线使用");}
  }

  function setupEvents() {
    $$(".bottom-nav button").forEach((button)=>button.addEventListener("click",()=>switchView(button.dataset.target)));
    $("#search-form").addEventListener("submit",(event)=>{event.preventDefault();runSearch($("#stock-search").value);});
    let timer;$("#stock-search").addEventListener("input",(event)=>{clearTimeout(timer);const value=event.target.value.trim();if(value.length<2){$("#search-results").hidden=true;return;}timer=setTimeout(()=>runSearch(value),420);});
    document.addEventListener("click",(event)=>{if(!event.target.closest(".search-panel"))$("#search-results").hidden=true;});
    $("#refresh-data").addEventListener("click",()=>loadSymbol(state.symbol,true));
    $("#watch-toggle").addEventListener("click",async()=>{if(!state.research)return;const watched=await Data.isWatched(state.symbol);await Data.setWatchlist({symbol:state.symbol,name:state.research.quote?.name,industry:state.research.quote?.industry},!watched);await renderResearch(state.research);await renderQuickLists();});
    $("#export-research").addEventListener("click",exportResearchSnapshot);
    $("#font-scale-toggle").addEventListener("click",()=>{
      const scale=applyFontScale(document.documentElement.dataset.fontScale === "large" ? "comfortable" : "large",true);
      if(state.research){renderFundamentals(state.research);renderTechnicals(state.research);}
      showToast(scale === "large" ? "已切换为大字" : "已切换为舒适字体");
    });
    $$(".range-control button").forEach((button)=>button.addEventListener("click",()=>{state.technicalRange=button.dataset.range;$$(".range-control button").forEach((item)=>item.classList.toggle("active",item===button));if(state.research)renderTechnicals(state.research);}));
    $$("#info-filters button").forEach((button)=>button.addEventListener("click",()=>{state.infoFilter=button.dataset.info;$$("#info-filters button").forEach((item)=>item.classList.toggle("active",item===button));if(state.research)renderInformation(state.research);}));
    $("#start-deep-read").addEventListener("click",()=>runDeepRead());
    $("#filing-upload-input").addEventListener("change",(event)=>handleFilingUpload(event.target.files?.[0]));
    $("#cancel-deep-read").addEventListener("click",()=>state.filingAbortController?.abort());
    $$("[data-evidence-filter]").forEach((button)=>button.addEventListener("click",()=>{state.evidenceFilter=button.dataset.evidenceFilter;$$("[data-evidence-filter]").forEach((item)=>item.classList.toggle("active",item===button));renderEvidenceList(state.filingState);}));
    const evidenceDialog=$("#evidence-dialog");
    $("#close-evidence").addEventListener("click",()=>evidenceDialog.close());
    evidenceDialog.addEventListener("click",(event)=>{if(event.target===evidenceDialog)evidenceDialog.close();});
    evidenceDialog.addEventListener("close",()=>{state.activeEvidence=null;});
    $("#confirm-evidence").addEventListener("click",confirmActiveEvidence);
    $("#render-evidence-page").addEventListener("click",renderActiveEvidencePage);
    const dialog=$("#status-dialog");$("#open-status").addEventListener("click",()=>dialog.showModal());$("#close-status").addEventListener("click",()=>dialog.close());dialog.addEventListener("click",(event)=>{if(event.target===dialog)dialog.close();});
    window.addEventListener("online",()=>{showToast("网络已恢复");if(state.research&&Data.shouldRefresh(state.research))loadSymbol(state.symbol,true);});
    window.addEventListener("offline",()=>setDataBanner("warning","当前离线，继续显示设备缓存"));
  }

  async function init() {
    applyFontScale(document.documentElement.dataset.fontScale);setupEvents();setupServiceWorker();await renderQuickLists();await loadSymbol(state.symbol);
  }

  init().catch((error)=>{console.error(error);setDataBanner("error",`初始化失败：${error.message||error}`);setLoading(false);});
})();

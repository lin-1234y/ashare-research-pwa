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
  const initialParams = new URLSearchParams(location.search);
  const state = {
    symbol: Core.normalizeSymbol(initialParams.get("symbol")) || "000792.SZ",
    research: null,
    technicalRange: "10y",
    infoFilter: "全部",
    evidenceFilter: "all",
    filingState: null,
    filingDiscovery: null,
    activeEvidence: null,
    filingAbortController: null,
    technicalRows: [],
    activeIndicator: null,
    visibleInformationItems: [],
    activeInformationItem: null,
    activeInformationPdfItem: null,
    activeInformationAnalysis: null,
    pendingInformationItemKey: initialParams.get("information") || "",
    handledInformationDeepLink: false,
    informationDeepAbortController: null,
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
    const values = rows.flatMap((row) => [row.high, row.low, row.ma5, row.ma10, row.ma20, row.ma60]).filter((value) => value != null && Number.isFinite(Number(value)));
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
    const tickIndexes = [...new Set([0, .25, .5, .75, 1].map((ratio) => Math.round((rows.length - 1) * ratio)))];
    const dateTicks = tickIndexes.map((index) => {
      const row = rows[index], label = rows.length > 200 ? row.date.slice(0, 7) : row.date.slice(2, 7);
      return `<text x="${x(index)}" y="${height-8}" fill="${COLORS.muted}" font-size="${chartLabelSize()}" text-anchor="${index === 0 ? "start" : index === rows.length-1 ? "end" : "middle"}">${label}</text>`;
    }).join("");
    const target = $("#price-chart");
    target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="K线、成交量、MA5、MA10、MA20与MA60">${gridMarkup(plot,min,max,(value)=>price(value))}<line x1="${volumePlot.left}" y1="${volumePlot.top}" x2="${volumePlot.right}" y2="${volumePlot.top}" stroke="${COLORS.grid}"/><text x="${plot.left}" y="${volumePlot.top-6}" fill="${COLORS.muted}" font-size="${chartLabelSize()}">成交量</text>${candles}<path class="ma-line ma5" d="${linePath(rows.map((row)=>row.ma5),x,y)}" fill="none" stroke="${COLORS.gold}" stroke-width="1.45" vector-effect="non-scaling-stroke"/><path class="ma-line ma10" d="${linePath(rows.map((row)=>row.ma10),x,y)}" fill="none" stroke="${COLORS.orange}" stroke-width="1.35" vector-effect="non-scaling-stroke"/><path class="ma-line ma20" d="${linePath(rows.map((row)=>row.ma20),x,y)}" fill="none" stroke="${COLORS.cyan}" stroke-width="1.35" vector-effect="non-scaling-stroke"/><path class="ma-line ma60" d="${linePath(rows.map((row)=>row.ma60),x,y)}" fill="none" stroke="${COLORS.white}" stroke-width="1.1" stroke-opacity=".78" vector-effect="non-scaling-stroke"/><g id="price-cursor" opacity="0"><line class="cursor-v" y1="${plot.top}" y2="${volumePlot.bottom}" stroke="${COLORS.magenta}" stroke-dasharray="3 3"/><line class="cursor-h" x1="${plot.left}" x2="${plot.right}" stroke="${COLORS.magenta}" stroke-dasharray="3 3"/><circle r="3.5" fill="${COLORS.magenta}" stroke="#fff" stroke-width="1"/></g>${dateTicks}<rect x="${plot.left}" y="${plot.top}" width="${plot.width}" height="${volumePlot.bottom-plot.top}" fill="transparent" id="price-hit"/></svg>`;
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

  function renderMacdChart(rows, targetSelector = "#indicator-dialog-chart") {
    const width = 360, height = 240, plot = chartScaffold(width,height,{left:chartLeftMargin(),right:10,top:12,bottom:18});
    const values = rows.flatMap((row) => [row.dif,row.dea,row.histogram]).filter(Number.isFinite), bound = Math.max(.1,...values.map(Math.abs))*1.12;
    const x = (index) => plot.left + plot.width*index/Math.max(1,rows.length-1), y = (value) => plot.bottom-(value+bound)/(bound*2)*plot.height, zero=y(0), barWidth=Math.max(1,plot.width/rows.length*.65);
    $(targetSelector).innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="MACD指标图"><line x1="${plot.left}" y1="${zero}" x2="${plot.right}" y2="${zero}" stroke="${COLORS.grid}"/>${rows.map((row,index)=>{const yy=y(row.histogram);return `<rect x="${x(index)-barWidth/2}" y="${Math.min(zero,yy)}" width="${barWidth}" height="${Math.max(1,Math.abs(yy-zero))}" fill="${row.histogram>=0?COLORS.red:COLORS.green}" fill-opacity=".72"/>`;}).join("")}<path d="${linePath(rows.map((row)=>row.dif),x,y)}" fill="none" stroke="${COLORS.gold}" stroke-width="1.6" vector-effect="non-scaling-stroke"/><path d="${linePath(rows.map((row)=>row.dea),x,y)}" fill="none" stroke="${COLORS.cyan}" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;
  }

  function renderRsiChart(rows, targetSelector = "#indicator-dialog-chart") {
    const width=360,height=240,plot=chartScaffold(width,height,{left:chartLeftMargin(),right:10,top:12,bottom:18}),x=(index)=>plot.left+plot.width*index/Math.max(1,rows.length-1),y=(value)=>plot.bottom-value/100*plot.height;
    $(targetSelector).innerHTML=`<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="RSI14指标图"><rect x="${plot.left}" y="${y(70)}" width="${plot.width}" height="${y(30)-y(70)}" fill="${COLORS.gold}" fill-opacity=".035"/><line x1="${plot.left}" y1="${y(70)}" x2="${plot.right}" y2="${y(70)}" stroke="${COLORS.red}" stroke-dasharray="4 4"/><line x1="${plot.left}" y1="${y(30)}" x2="${plot.right}" y2="${y(30)}" stroke="${COLORS.green}" stroke-dasharray="4 4"/><path d="${linePath(rows.map((row)=>row.rsi),x,y)}" fill="none" stroke="${COLORS.magenta}" stroke-width="2" vector-effect="non-scaling-stroke"/><text x="${plot.left-6}" y="${y(70)+4}" fill="${COLORS.muted}" font-size="${chartLabelSize()}" text-anchor="end">70</text><text x="${plot.left-6}" y="${y(30)+4}" fill="${COLORS.muted}" font-size="${chartLabelSize()}" text-anchor="end">30</text></svg>`;
  }

  function renderBollChart(rows, targetSelector = "#indicator-dialog-chart") {
    const width=360,height=260,plot=chartScaffold(width,height,{left:chartLeftMargin(),right:10,top:12,bottom:18});
    const values=rows.flatMap((row)=>[row.close,row.bollUpper,row.bollMiddle,row.bollLower]).filter(Number.isFinite);
    if(!values.length){$(targetSelector).innerHTML='<div class="empty-state">布林线样本不足</div>';return;}
    const rawMin=Math.min(...values),rawMax=Math.max(...values),padding=Math.max((rawMax-rawMin)*.06,rawMax*.01),min=rawMin-padding,max=rawMax+padding;
    const x=(index)=>plot.left+plot.width*index/Math.max(1,rows.length-1),y=(value)=>plot.bottom-(value-min)/(max-min||1)*plot.height;
    const points=rows.map((row,index)=>({index,upper:row.bollUpper,lower:row.bollLower})).filter((point)=>Number.isFinite(point.upper)&&Number.isFinite(point.lower));
    const area=points.length?`M${points.map((point)=>`${x(point.index).toFixed(2)},${y(point.upper).toFixed(2)}`).join(" L")} L${points.slice().reverse().map((point)=>`${x(point.index).toFixed(2)},${y(point.lower).toFixed(2)}`).join(" L")} Z`:"";
    $(targetSelector).innerHTML=`<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="BOLL布林线指标图">${gridMarkup(plot,min,max,(value)=>price(value))}${area?`<path class="boll-band" d="${area}" fill="${COLORS.violet}" fill-opacity=".12"/>`:""}<path class="boll-line boll-upper" d="${linePath(rows.map((row)=>row.bollUpper),x,y)}" fill="none" stroke="${COLORS.violet}" stroke-width="1.5" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/><path class="boll-line boll-middle" d="${linePath(rows.map((row)=>row.bollMiddle),x,y)}" fill="none" stroke="${COLORS.cyan}" stroke-width="1.6" vector-effect="non-scaling-stroke"/><path class="boll-line boll-lower" d="${linePath(rows.map((row)=>row.bollLower),x,y)}" fill="none" stroke="${COLORS.violet}" stroke-width="1.5" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/><path class="boll-close" d="${linePath(rows.map((row)=>row.close),x,y)}" fill="none" stroke="${COLORS.white}" stroke-width="1.25" stroke-opacity=".88" vector-effect="non-scaling-stroke"/></svg>`;
  }

  function renderAtrChart(rows, targetSelector = "#indicator-dialog-chart") {
    const width=360,height=240,plot=chartScaffold(width,height,{left:chartLeftMargin(),right:10,top:12,bottom:18});
    const values=rows.map((row)=>row.atr14).filter(Number.isFinite);
    if(!values.length){$(targetSelector).innerHTML='<div class="empty-state">ATR14样本不足</div>';return;}
    const min=0,max=Math.max(...values)*1.12||1,x=(index)=>plot.left+plot.width*index/Math.max(1,rows.length-1),y=(value)=>plot.bottom-(value-min)/(max-min)*plot.height;
    $(targetSelector).innerHTML=`<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="ATR14真实波幅指标图">${gridMarkup(plot,min,max,(value)=>price(value))}<path d="${linePath(rows.map((row)=>row.atr14),x,y)}" fill="none" stroke="${COLORS.orange}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
  }

  function renderMarginTradingChart(sourceRows, targetSelector = "#indicator-dialog-chart") {
    const rows=(sourceRows||[]).slice(-250),target=$(targetSelector);
    if(rows.length<2){target.innerHTML='<div class="empty-state">当前股票暂无可用融资融券历史数据</div>';return;}
    const width=360,height=285,left=chartLeftMargin(),right=350;
    const balancePlot={left,right,top:22,bottom:158,width:right-left,height:136};
    const netPlot={left,right,top:188,bottom:246,width:right-left,height:58};
    const balances=rows.map((row)=>row.financingBalance).filter(Number.isFinite);
    let min=Math.min(...balances),max=Math.max(...balances);
    const padding=Math.max((max-min)*.1,max*.005);min-=padding;max+=padding;
    const netBound=Math.max(1,...rows.map((row)=>Math.abs(Number(row.financingNetBuy)||0)))*1.08;
    const x=(index)=>left+(right-left)*index/Math.max(1,rows.length-1);
    const balanceY=(value)=>balancePlot.bottom-(value-min)/(max-min||1)*balancePlot.height;
    const netZero=(netPlot.top+netPlot.bottom)/2;
    const netY=(value)=>netZero-Number(value||0)/netBound*(netPlot.height/2);
    const barWidth=Math.max(1,(right-left)/rows.length*.68);
    const tickIndexes=[0,Math.round((rows.length-1)/2),rows.length-1];
    target.innerHTML=`<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="融资余额与融资净买入趋势图，点按或滑动查看每日明细"><text x="${left}" y="13" fill="${COLORS.muted}" font-size="${chartLabelSize()}">融资余额（亿元）</text>${gridMarkup(balancePlot,min,max,(value)=>(value/1e8).toFixed(1))}<path class="margin-balance-line" d="${linePath(rows.map((row)=>row.financingBalance),x,balanceY)}" fill="none" stroke="${COLORS.green}" stroke-width="2" vector-effect="non-scaling-stroke"/><text x="${left}" y="180" fill="${COLORS.muted}" font-size="${chartLabelSize()}">融资净买入（亿元）</text><line x1="${left}" y1="${netZero}" x2="${right}" y2="${netZero}" stroke="${COLORS.grid}"/>${rows.map((row,index)=>{const value=Number(row.financingNetBuy)||0,yy=netY(value);return `<rect class="margin-net-bar ${value>=0?"positive":"negative"}" x="${x(index)-barWidth/2}" y="${Math.min(netZero,yy)}" width="${barWidth}" height="${Math.max(1,Math.abs(yy-netZero))}" fill="${value>=0?COLORS.red:COLORS.green}" fill-opacity=".78"/>`;}).join("")}${tickIndexes.map((index)=>`<text x="${x(index)}" y="277" fill="${COLORS.muted}" font-size="${chartLabelSize()}" text-anchor="${index===0?"start":index===rows.length-1?"end":"middle"}">${escapeHTML(rows[index].date.slice(5))}</text>`).join("")}<g class="margin-chart-cursor" aria-hidden="true" opacity="0"><line y1="${balancePlot.top}" y2="${netPlot.bottom}" stroke="${COLORS.gold}" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/><circle class="margin-cursor-balance" r="3.5" fill="#080806" stroke="${COLORS.gold}" stroke-width="1.5" vector-effect="non-scaling-stroke"/><circle class="margin-cursor-net" r="3.5" fill="#080806" stroke="${COLORS.gold}" stroke-width="1.5" vector-effect="non-scaling-stroke"/></g><rect class="margin-chart-hit" x="${left}" y="${balancePlot.top}" width="${right-left}" height="${netPlot.bottom-balancePlot.top}" fill="transparent" tabindex="0" aria-label="两融每日数据，可点击或滑动查看"/></svg><div class="margin-chart-tooltip" role="status" aria-live="polite" hidden></div><p class="margin-chart-hint">点按或在图上滑动，查看每个交易日的融资余额、买入、偿还与净额</p>`;
    const svg=$("svg",target),hit=$(".margin-chart-hit",target),cursor=$(".margin-chart-cursor",target),tooltip=$(".margin-chart-tooltip",target);
    let pinned=false;
    const formatMoney=(value)=>Number.isFinite(Number(value))?money(Number(value)):"--";
    const showAt=(clientX)=>{
      const bounds=svg.getBoundingClientRect();
      const viewX=(clientX-bounds.left)/Math.max(1,bounds.width)*width;
      const index=Math.max(0,Math.min(rows.length-1,Math.round((viewX-left)/(right-left)*(rows.length-1))));
      const row=rows[index],cursorX=x(index),netValue=Number(row.financingNetBuy);
      cursor.setAttribute("opacity","1");
      cursor.querySelector("line").setAttribute("x1",cursorX);cursor.querySelector("line").setAttribute("x2",cursorX);
      const balancePoint=cursor.querySelector(".margin-cursor-balance"),netPoint=cursor.querySelector(".margin-cursor-net");
      balancePoint.setAttribute("cx",cursorX);balancePoint.setAttribute("cy",balanceY(row.financingBalance));
      netPoint.setAttribute("cx",cursorX);netPoint.setAttribute("cy",netY(Number.isFinite(netValue)?netValue:0));
      tooltip.hidden=false;
      tooltip.innerHTML=`<strong>${escapeHTML(row.date)}</strong><dl><div><dt>融资余额</dt><dd>${formatMoney(row.financingBalance)}</dd></div><div><dt>融资余额变化</dt><dd class="${Number(row.financingBalanceChange)>=0?"positive":"negative"}">${Number.isFinite(Number(row.financingBalanceChange))?signedMoney(row.financingBalanceChange):"--"}</dd></div><div><dt>融资买入</dt><dd>${formatMoney(row.financingBuy)}</dd></div><div><dt>融资偿还</dt><dd>${formatMoney(row.financingRepay)}</dd></div><div><dt>融资净买入</dt><dd class="${netValue>=0?"positive":"negative"}">${Number.isFinite(netValue)?signedMoney(netValue):"--"}</dd></div><div><dt>融券余额</dt><dd>${formatMoney(row.securitiesLendingBalance)}</dd></div><div><dt>两融合计</dt><dd>${formatMoney(row.totalBalance)}</dd></div><div><dt>融资/流通市值</dt><dd>${Number.isFinite(Number(row.financingBalanceToFloatMarketCapPct))?pct(row.financingBalanceToFloatMarketCapPct):"--"}</dd></div></dl>`;
    };
    hit.addEventListener("pointermove",(event)=>showAt(event.clientX));
    hit.addEventListener("pointerdown",(event)=>{pinned=event.pointerType!=="mouse";showAt(event.clientX);});
    hit.addEventListener("pointerleave",()=>{if(!pinned){tooltip.hidden=true;cursor.setAttribute("opacity","0");}});
    hit.addEventListener("keydown",(event)=>{if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight"&&event.key!=="Enter"&&event.key!==" ")return;event.preventDefault();const current=Number(hit.dataset.index||rows.length-1),next=event.key==="ArrowLeft"?Math.max(0,current-1):event.key==="ArrowRight"?Math.min(rows.length-1,current+1):current;hit.dataset.index=String(next);const bounds=svg.getBoundingClientRect();showAt(bounds.left+x(next)/width*bounds.width);});
  }

  function marginTradingStatus(summary) {
    if(!summary)return "未取得两融数据";
    const value=summary.financingNetBuy5d;
    if(!Number.isFinite(Number(value)))return "近5日数据不足";
    if(value>0)return `近5日净买入 ${signedMoney(value)}`;
    if(value<0)return `近5日净偿还 ${money(Math.abs(value))}`;
    return "近5日融资净额持平";
  }

  function indicatorState(latest, kind) {
    if (kind === "macd") return latest.histogram == null ? "样本不足" : latest.histogram >= 0 && latest.dif > latest.dea ? "多头动量" : latest.histogram >= 0 ? "正柱" : latest.dif > latest.dea ? "动量修复" : "空头动量";
    if (kind === "rsi") return latest.rsi == null ? "样本不足" : latest.rsi > 70 ? "偏热" : latest.rsi < 30 ? "偏弱" : "中性区间";
    if (kind === "boll") return latest.bollUpper == null ? "样本不足" : latest.close > latest.bollUpper ? "突破上轨" : latest.close < latest.bollLower ? "跌破下轨" : "轨道内";
    if (kind === "atr") return latest.atrPercent == null ? "样本不足" : latest.atrPercent >= 4 ? "波动较高" : latest.atrPercent >= 2 ? "波动中等" : "波动较低";
    return "--";
  }

  function renderIndicatorLaunchers(latest) {
    const margin=state.research?.marginTrading,marginLatest=margin?.latest,marginSummary=margin?.summary;
    const items=[
      ["macd","MACD","动量",n(latest.histogram,3),indicatorState(latest,"macd")],
      ["rsi","RSI14","强弱",n(latest.rsi,1),indicatorState(latest,"rsi")],
      ["boll","BOLL","波动通道",latest.bollWidth==null?"--":pct(latest.bollWidth),indicatorState(latest,"boll")],
      ["atr","ATR14","真实波幅",price(latest.atr14),latest.atrPercent==null?"样本不足":`${indicatorState(latest,"atr")} · ${pct(latest.atrPercent)}`],
      ["margin","两融余额","杠杆资金",marginLatest?money(marginLatest.totalBalance):"--",marginSummary?`${marginSummary.latestDate} · ${marginTradingStatus(marginSummary)}`:(margin?.errors?.[0]||"联网后读取公开数据")]
    ];
    $("#indicator-launchers").innerHTML=items.map(([kind,label,category,value,status])=>`<button class="indicator-launcher indicator-${kind}" type="button" data-indicator="${kind}" aria-haspopup="dialog"><span>${category}</span><strong>${label}</strong><b>${value}</b><small>${status}</small><i aria-hidden="true">查看图表 ↗</i></button>`).join("");
  }

  function renderIndicatorDialog(kind) {
    const rows=state.technicalRows;
    if(!rows.length)return;
    const latest=rows.at(-1),range=TECHNICAL_RANGES[state.technicalRange]||TECHNICAL_RANGES["10y"];
    const margin=state.research?.marginTrading||{},marginRows=margin.rows||[],marginLatest=marginRows.at(-1),marginSummary=margin.summary;
    const configs={
      macd:{title:"MACD 动量",value:n(latest.histogram,3),status:indicatorState(latest,"macd"),description:"观察快慢均线差与动量柱的方向。柱体转正或DIF上穿DEA只代表动量改善，不等同于买卖信号。",formula:"参数 12、26、9：DIF = EMA12 − EMA26；DEA = DIF的EMA9；柱体 = 2 × (DIF − DEA)。",legend:'<span class="legend-gold">DIF</span><span class="legend-cyan">DEA</span><span class="legend-red">正柱</span><span class="legend-green">负柱</span>',render:renderMacdChart},
      rsi:{title:"RSI14 强弱",value:n(latest.rsi,1),status:indicatorState(latest,"rsi"),description:"衡量近14日上涨与下跌动能的相对强弱。70以上称为偏热、30以下称为偏弱，但趋势行情中可能长期停留在极端区。",formula:"RSI14采用14日平均涨幅与平均跌幅计算，范围0–100；30和70仅为观察线。",legend:'<span class="legend-magenta">RSI14</span><span class="legend-red legend-dashed">70偏热线</span><span class="legend-green legend-dashed">30偏弱线</span>',render:renderRsiChart},
      boll:{title:"BOLL 布林线",value:latest.bollUpper==null?"--":`${price(latest.bollLower)}–${price(latest.bollUpper)}`,status:`${indicatorState(latest,"boll")}${latest.bollWidth==null?"":` · 宽${pct(latest.bollWidth)}`}`,description:"把价格与20日波动通道分开观察。轨道扩张表示波动增加，收窄表示波动压缩；触及上下轨本身不能单独判断反转。",formula:"BOLL(20,2σ)：中轨为MA20，上下轨为中轨 ± 2倍20日收盘价总体标准差。",legend:'<span class="legend-white">收盘价</span><span class="legend-cyan">中轨MA20</span><span class="legend-violet legend-dashed">上下轨</span>',render:renderBollChart},
      atr:{title:"ATR14 真实波幅",value:latest.atr14==null?"--":`${price(latest.atr14)} · ${pct(latest.atrPercent)}`,status:indicatorState(latest,"atr"),description:"衡量价格每天实际波动的幅度，不判断涨跌方向。ATR占收盘价比例越高，通常意味着止损距离和仓位波动需要更保守。",formula:"TR取“高低差、最高价与前收差、最低价与前收差”的最大值；ATR14使用Wilder平滑。",legend:'<span class="legend-orange">ATR14</span>',render:renderAtrChart},
      margin:{title:"融资融券与杠杆资金",value:marginLatest?money(marginLatest.totalBalance):"--",status:marginTradingStatus(marginSummary),description:marginLatest?`截至${marginLatest.date}，融资余额${money(marginLatest.financingBalance)}，融券余额${money(marginLatest.securitiesLendingBalance)}，两融合计${money(marginLatest.totalBalance)}；融资余额占流通市值${pct(marginLatest.financingBalanceToFloatMarketCapPct)}。当日融资净买入${signedMoney(marginLatest.financingNetBuy)}，近5日融资净额${signedMoney(marginSummary?.financingNetBuy5d)}。`:"当前股票没有取得公开融资融券记录；可能不是两融标的，也可能是免费来源暂时缺失。",formula:`融资净买入＝融资买入额－融资偿还额。数据源：${margin.source||"东方财富融资融券数据中心"}；两融数据通常晚于行情，不代表机构持仓，也不能单独作为买卖信号，重要判断以交易所披露为准。`,legend:'<span class="legend-green">融资余额</span><span class="legend-red">融资净买入</span><span class="legend-green">融资净偿还</span>',render:renderMarginTradingChart,rows:marginRows,kicker:"MARKET PARTICIPATION",period:marginRows.length?`两融日频 · ${marginRows[0].date} 至 ${marginLatest.date} · ${marginRows.length}个交易日 · 取得时间 ${dateTime(margin.fetchedAt)}`:"融资融券历史数据暂缺"}
    };
    const config=configs[kind];
    if(!config)return;
    state.activeIndicator=kind;
    $("#indicator-dialog-kicker").textContent=config.kicker||"TECHNICAL INDICATOR";
    $("#indicator-dialog-title").textContent=config.title;
    $("#indicator-dialog-value").textContent=config.value;
    $("#indicator-dialog-status").textContent=config.status;
    $("#indicator-dialog-description").textContent=config.description;
    $("#indicator-dialog-period").textContent=config.period||`${range.label} · ${rows[0]?.date||"--"} 至 ${latest.date||"--"} · 指标按日线计算${range.interval==="day"?"":"、期末取样"}`;
    $("#indicator-dialog-legend").innerHTML=config.legend;
    $("#indicator-dialog-formula").textContent=config.formula;
    config.render(config.rows||rows);
  }

  function openIndicatorDialog(kind) {
    renderIndicatorDialog(kind);
    const dialog=$("#indicator-dialog");
    if(!dialog.open)dialog.showModal();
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

  function answerList(value) {
    return Array.isArray(value) ? value.filter(Boolean) : value ? [value] : [];
  }

  function renderAnswerSection(title, eyebrow, items, className = "") {
    const list = answerList(items);
    if (!list.length) return "";
    const rows = list.map((item) => {
      if (typeof item === "string") return `<li>${escapeHTML(item)}</li>`;
      const label = item.label || item.title || "要点";
      const value = item.value ?? item.text ?? item.reason ?? "";
      const note = item.source || item.formula || item.citation || "";
      return `<li><strong>${escapeHTML(label)}</strong>${value ? `<span>${escapeHTML(value)}</span>` : ""}${note ? `<small>${escapeHTML(note)}</small>` : ""}</li>`;
    }).join("");
    return `<section class="answer-analysis-section ${className}"><header><small>${escapeHTML(eyebrow)}</small><h4>${escapeHTML(title)}</h4></header><ul>${rows}</ul></section>`;
  }

  function renderAnswerCitations(items) {
    const list = answerList(items);
    if (!list.length) return "";
    return `<section class="answer-analysis-section answer-citations"><header><small>EVIDENCE</small><h4>证据与出处</h4></header><ol>${list.map((item) => {
      if (typeof item === "string") return `<li>${escapeHTML(item)}</li>`;
      return `<li><strong>${escapeHTML(item.label || "证据")}</strong><small>${escapeHTML(item.citation || item.source || "")}</small>${item.excerpt ? `<p>${escapeHTML(item.excerpt)}</p>` : ""}</li>`;
    }).join("")}</ol></section>`;
  }

  function renderFiveAnswer(item, index) {
    const verdict = item.verdict || item.answer || "证据不足";
    const detailSections = [
      renderAnswerSection("披露事实", "FACTS", item.facts, "facts"),
      renderAnswerSection("规则计算", "CALCULATION", item.calculations, "calculations"),
      renderAnswerSection("分析判断", "JUDGMENT", item.judgments, "judgments"),
      renderAnswerSection("另一种解释", "ALTERNATIVE", item.alternatives, "alternatives"),
      renderAnswerSection("主要风险", "RISKS", item.risks, "risks"),
      renderAnswerSection("证据缺口", "GAPS", item.gaps, "gaps"),
      renderAnswerSection("什么情况会证伪", "FALSIFICATION", item.falsification, "falsification"),
      renderAnswerSection("下一期跟踪", "TRACKING", item.tracking, "tracking"),
      renderAnswerCitations(item.citations)
    ].filter(Boolean).join("");
    return `<article class="answer-card" data-answer-index="${index}">
      <div class="answer-card-top"><span>0${index + 1}</span><b class="status-tag ${evidenceStatusClass(item.status)}">${escapeHTML(item.statusLabel || item.status)}</b></div>
      <h3>${escapeHTML(item.question)}</h3>
      <p class="answer-verdict">${escapeHTML(verdict)}</p>
      ${item.confidence ? `<p class="answer-confidence"><b>证据强度</b>${escapeHTML(item.confidence)}</p>` : ""}
      <small class="answer-evidence-line">${escapeHTML(item.evidence || "结构化三表")}</small>
      ${detailSections ? `<details class="answer-deep-details"><summary><span>展开完整分析</span><small>事实 · 计算 · 判断 · 反证 · 跟踪</small></summary><div class="answer-analysis-grid">${detailSections}</div></details>` : ""}
    </article>`;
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
    $("#five-answer-grid").innerHTML = (filingAnalysis?.fiveAnswers || analysis.fiveAnswers || []).map(renderFiveAnswer).join("") || '<div class="empty-state">五个核心问题暂无足够数据</div>';
    $("#lens-grid").innerHTML = (analysis.lenses || []).map((item) => `<article class="lens-card"><div><span>${escapeHTML(item.name)}</span><strong>${escapeHTML(item.stance)}</strong></div><p>${escapeHTML(item.basis)}</p></article>`).join("");
    $("#cycle-grid").innerHTML = (analysis.cycles || []).map((item) => `<article class="cycle-card ${item.stage === "证据不足" ? "missing" : ""}"><span>${escapeHTML(item.name)}</span><strong>${escapeHTML(item.stage)}</strong><p>${escapeHTML(item.evidence)}</p></article>`).join("");
    $("#falsification-list").innerHTML = (analysis.falsification || []).map((item) => `<article class="falsification-item"><div><strong>${escapeHTML(item.thesis)}</strong><small>${escapeHTML(item.frequency)}</small></div><p><b>软降级</b>${escapeHTML(item.soft)}</p><p><b>硬证伪</b>${escapeHTML(item.hard)}</p></article>`).join("");
  }

  function uniqueFinancialRecords(records = []) {
    const fields=["revenue","netProfit","deductedNetProfit","operatingCash","cash","totalAssets"];
    const selected=new Map();
    records.forEach((row)=>{
      const score=fields.reduce((sum,key)=>sum+(Number.isFinite(Number(row[key]))?1:0),0),existing=selected.get(row.period);
      if(!existing||score>existing.score)selected.set(row.period,{row,score});
    });
    return [...selected.values()].map((item)=>item.row).sort((a,b)=>b.period.localeCompare(a.period));
  }

  function trailingFinancialValue(records,key) {
    const rows=uniqueFinancialRecords(records),current=rows[0];
    if(!current||!Number.isFinite(Number(current[key])))return null;
    if(current.period.slice(5)==="12-31")return Number(current[key]);
    const year=Number(current.period.slice(0,4)),suffix=current.period.slice(4);
    const annual=rows.find((row)=>row.period===`${year-1}-12-31`),comparable=rows.find((row)=>row.period===`${year-1}${suffix}`);
    return Number.isFinite(Number(annual?.[key]))&&Number.isFinite(Number(comparable?.[key]))?Number(current[key])+Number(annual[key])-Number(comparable[key]):null;
  }

  function quarterlyProfitSeries(records = []) {
    const rows=uniqueFinancialRecords(records),byPeriod=new Map(rows.map((row)=>[row.period,row])),result=[];
    rows.forEach((row)=>{
      const month=Number(row.period.slice(5,7));
      if(![3,6,9,12].includes(month)||!Number.isFinite(Number(row.netProfit)))return;
      let value=Number(row.netProfit);
      if(month>3){const previous=byPeriod.get(`${row.period.slice(0,4)}-${String(month-3).padStart(2,"0")}-${month===6?"31":"30"}`);if(!Number.isFinite(Number(previous?.netProfit)))return;value-=Number(previous.netProfit);}
      result.push({period:row.period,label:`${row.period.slice(2,4)}Q${month/3}`,value});
    });
    return result.sort((a,b)=>a.period.localeCompare(b.period)).slice(-10);
  }

  function renderQuarterProfitChart(series) {
    const target=$("#overview-quarter-profit-chart");
    if(!series.length){target.innerHTML='<div class="empty-state">单季度利润数据不足</div>';return;}
    const width=360,height=210,plot=chartScaffold(width,height,{left:chartLeftMargin(),right:10,top:12,bottom:34});
    const values=series.map((item)=>item.value/1e8),min=Math.min(0,...values),max=Math.max(0,...values),span=max-min||1;
    const y=(value)=>plot.bottom-(value-min)/span*plot.height,zero=y(0),slot=plot.width/series.length,barWidth=Math.max(8,slot*.58);
    const years=[...new Set(series.map((item)=>item.period.slice(0,4)))].map((year)=>{const indexes=series.map((item,index)=>item.period.startsWith(year)?index:null).filter((index)=>index!=null),center=indexes.reduce((sum,index)=>sum+index,0)/indexes.length;return {year,center};});
    target.innerHTML=`<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="最近单季度归母净利润趋势">${gridMarkup(plot,min,max,(value)=>n(value,1))}<line x1="${plot.left}" y1="${zero}" x2="${plot.right}" y2="${zero}" stroke="${COLORS.muted}"/>${series.map((item,index)=>{const value=item.value/1e8,x=plot.left+slot*(index+.5),yy=y(value);return `<g class="quarter-profit-bar ${value>=0?"positive":"negative"}" aria-label="${escapeHTML(item.period)} 归母净利润 ${money(item.value)}"><title>${escapeHTML(item.period)} 归母净利润 ${money(item.value)}</title><rect x="${x-barWidth/2}" y="${Math.min(zero,yy)}" width="${barWidth}" height="${Math.max(1,Math.abs(zero-yy))}" rx="1.5" fill="${value>=0?COLORS.red:COLORS.green}" fill-opacity=".86"/></g>`;}).join("")}${years.map((item)=>`<text class="quarter-year-label" x="${plot.left+slot*(item.center+.5)}" y="${height-9}" fill="${COLORS.muted}" font-size="${chartLabelSize()}" text-anchor="middle">${item.year}</text>`).join("")}</svg>`;
  }

  function marketReturn(bars,lookback) {
    if(!bars?.length||bars.length<=lookback)return null;
    const latest=Number(bars.at(-1).close),base=Number(bars.at(-(lookback+1)).close);
    return latest>0&&base>0?(latest/base-1)*100:null;
  }

  function renderOverviewSnapshot(research) {
    const fundamentals=research.fundamentals||{},records=uniqueFinancialRecords(fundamentals.records||[]),current=records[0]||{},q=research.quote||{},bars=research.bars?.bars||[];
    const ttmRevenue=trailingFinancialValue(records,"revenue"),ttmProfit=trailingFinancialValue(records,"netProfit"),nonRecurring=Number.isFinite(Number(current.netProfit))&&Number.isFinite(Number(current.deductedNetProfit))?Number(current.netProfit)-Number(current.deductedNetProfit):null;
    const peg=q.pe>0&&current.profitYoY>0?q.pe/current.profitYoY:null,ps=q.marketCap>0&&ttmRevenue>0?q.marketCap/ttmRevenue:null;
    const latestBar=bars.at(-1),currentYear=latestBar?.date?.slice(0,4),yearBars=bars.filter((row)=>row.date.startsWith(currentYear||"--"));
    const previousYearBar=[...bars].reverse().find((row)=>row.date<(currentYear?`${currentYear}-01-01`:"")),ytd=latestBar&&previousYearBar&&Number(previousYearBar.close)>0?(Number(latestBar.close)/Number(previousYearBar.close)-1)*100:null;
    const yearHigh=yearBars.length?Math.max(...yearBars.map((row)=>Number(row.high)).filter(Number.isFinite)):null,yearLow=yearBars.length?Math.min(...yearBars.map((row)=>Number(row.low)).filter(Number.isFinite)):null;
    const shareholder=fundamentals.shareholders?.[0],previousShareholder=fundamentals.shareholders?.[1],dividend=fundamentals.dividends?.[0];
    const dividendProfit=dividend?records.find((row)=>row.period===dividend.reportDate)?.netProfit:null;
    const dividendPayout=dividend?.estimatedCashDividend!=null&&Number(dividendProfit)>0?dividend.estimatedCashDividend/Number(dividendProfit)*100:null;
    const implementedDividends=(fundamentals.dividends||[]).filter((row)=>/实施/.test(row.progress)&&Number.isFinite(Number(row.estimatedCashDividend)));
    const totalImplementedDividends=implementedDividends.reduce((sum,row)=>sum+Number(row.estimatedCashDividend),0);
    const dividendCoverage=implementedDividends.length?`${implementedDividends.at(-1).reportDate.slice(0,4)}–${implementedDividends[0].reportDate.slice(0,4)}`:"无已实施记录";
    const annualFinanceRecords=records.filter((row)=>row.period.slice(5)==="12-31"),latestFinanceRecord=records[0];
    const financingRecords=[...annualFinanceRecords,...(latestFinanceRecord&&latestFinanceRecord.period.slice(5)!=="12-31"?[latestFinanceRecord]:[])].sort((a,b)=>a.period.localeCompare(b.period));
    const totalLoans=financingRecords.reduce((sum,row)=>sum+(Number(row.loanProceeds)||0),0),totalBonds=financingRecords.reduce((sum,row)=>sum+(Number(row.bondIssueProceeds)||0),0);
    const financingCoverage=financingRecords.length?`${financingRecords[0].period}–${financingRecords.at(-1).period}`:"财报记录不足";
    const equityFinancing=fundamentals.equityFinancing||[],equityAmount=(row)=>Number.isFinite(Number(row.netAmount))?Number(row.netAmount):Number.isFinite(Number(row.grossAmount))?Number(row.grossAmount):null;
    const totalEquityRaised=equityFinancing.reduce((sum,row)=>sum+(equityAmount(row)||0),0),totalIpoRaised=equityFinancing.filter((row)=>row.type==="IPO").reduce((sum,row)=>sum+(equityAmount(row)||0),0),totalRefinancingRaised=equityFinancing.filter((row)=>row.type!=="IPO").reduce((sum,row)=>sum+(equityAmount(row)||0),0);
    const equityCoverage=equityFinancing.length?`${equityFinancing.at(-1).date.slice(0,4)}–${equityFinancing[0].date.slice(0,4)}`:"未取得股权募资记录";
    const signedPct=(value)=>Number.isFinite(Number(value))?`${Number(value)>0?"+":""}${Number(value).toFixed(1)}%`:"未取得";
    const countValue=(value)=>Number.isFinite(Number(value))?`${(Number(value)/1e4).toFixed(2)}万户`:"未取得";
    const valueTone=(value,inverse=false)=>!Number.isFinite(Number(value))?"missing":(Number(value)>=0)!==inverse?"positive":"negative";
    const primary=[
      ["营业收入",money(current.revenue),`同比 ${pct(current.revenueYoY)}`],
      ["归母净利润",money(current.netProfit),`同比 ${pct(current.profitYoY)}`],
      ["扣非净利润",money(current.deductedNetProfit),`同比 ${pct(current.deductedProfitYoY)}`],
      ["经营现金流",money(current.operatingCash),current.reportType||"最新披露"]
    ];
    $("#overview-primary-metrics").innerHTML=primary.map(([label,value,note])=>`<article><span>${label}</span><strong>${value}</strong><small>${escapeHTML(note)}</small></article>`).join("");
    renderQuarterProfitChart(quarterlyProfitSeries(records));
    const groups=[
      ["利润与费用","最新累计利润表",[
        ["非经常损益代理",money(nonRecurring),"归母－扣非"],["销售费用",money(current.salesExpense),"合并利润表"],["管理费用",money(current.managementExpense),"合并利润表"],["财务费用",money(current.financeExpense),"合并利润表"],["毛利率",pct(current.grossMargin),"披露口径"],["净利率",pct(current.netMargin),"披露口径"],["ROE",pct(current.roe),"加权口径"],["扣非/归母",current.netProfit?`${n(current.deductedNetProfit/current.netProfit*100,1)}%`:"未取得","盈利持续性代理"]
      ]],
      ["资产与现金","最新期末合并口径",[
        ["货币资金",money(current.cash),"资产负债表"],["应收账款",money(current.accountsReceivable),"资产负债表"],["应付账款",money(current.accountsPayable),"资产负债表"],["预付款项",money(current.prepayments),"资产负债表"],["未分配利润",money(current.unassignedProfit),"资产负债表"],["合同负债",money(current.contractLiabilities),"资产负债表"],["非流动资产",money(current.nonCurrentAssets),"资产负债表"],["商誉",money(current.goodwill),"资产负债表"],["资产负债率",pct(current.debtRatio),"期末口径"]
      ]],
      ["分红与融资","总额先看 · 点击查看明细",null],
      ["估值","行情＋规则计算",[
        ["PE TTM",q.pe>0?`${n(q.pe,2)}x`:"不适用",q.peSource||"公开估值字段"],["PB",q.pb!=null?`${n(q.pb,2)}x`:"未取得",q.pbSource||"公开估值字段"],["PEG代理",peg!=null?`${n(peg,2)}x`:"不适用","PE÷最新归母同比"],["PS TTM",ps!=null?`${n(ps,2)}x`:"未取得","总市值÷TTM营收"],["TTM营收",money(ttmRevenue),"规则滚动计算"],["TTM归母",money(ttmProfit),"规则滚动计算"],["总市值",money(q.marketCap),"行情字段"],["流通市值",money(q.floatMarketCap),"行情字段"]
      ]],
      ["市场表现","前复权日线计算",[
        ["20日",signedPct(marketReturn(bars,20)),"20个交易日",valueTone(marketReturn(bars,20))],["60日",signedPct(marketReturn(bars,60)),"60个交易日",valueTone(marketReturn(bars,60))],["今年以来",signedPct(ytd),"以前一年度末为基准",valueTone(ytd)],["年内最高",price(yearHigh),currentYear||"--"],["年内最低",price(yearLow),currentYear||"--"],["Beta", "未取得","需要同口径基准指数", "missing"]
      ]],
      ["股东户数","公开股东户数数据",[
        ["本期户数",countValue(shareholder?.holderCount),shareholder?.date||"未取得"],["上期户数",countValue(shareholder?.previousHolderCount??previousShareholder?.holderCount),shareholder?.previousDate||previousShareholder?.date||"未取得"],["较上期",signedPct(shareholder?.holderCountChangePct),"户数变化率",valueTone(shareholder?.holderCountChangePct,true)],["户均持股",Number.isFinite(Number(shareholder?.averageHolding))?`${n(shareholder.averageHolding,0)}股`:"未取得","公开字段"],["股权质押比", "未取得","需可靠质押明细来源", "missing"]
      ]]
    ];
    const renderField=([label,value,note,tone=""])=>`<div class="snapshot-data-row ${tone}"><span>${escapeHTML(label)}<small>${escapeHTML(note)}</small></span><strong>${escapeHTML(value)}</strong></div>`;
    const capitalSummary=`<article class="snapshot-group capital-summary-group"><header><strong>分红与股权募资</strong><small>总额先看 · 点击查看明细</small></header><div class="capital-total-grid"><button class="capital-total-card dividend" type="button" data-capital-detail="dividend" aria-haspopup="dialog" aria-controls="capital-dialog"><span>累计已实施现金分红</span><strong>${implementedDividends.length?money(totalImplementedDividends):"未取得"}</strong><small>${escapeHTML(dividendCoverage)} · ${implementedDividends.length}次记录</small><b>查看分红明细 ↗</b></button><button class="capital-total-card financing" type="button" data-capital-detail="financing" aria-haspopup="dialog" aria-controls="capital-dialog"><span>累计股权募资（净额优先）</span><strong>${equityFinancing.length?money(totalEquityRaised):"未取得"}</strong><small>${escapeHTML(equityCoverage)} · IPO、增发与配股</small><b>查看股权募资明细 ↗</b></button></div></article>`;
    $("#overview-field-groups").innerHTML=groups.map(([title,note,items])=>items?`<article class="snapshot-group"><header><strong>${title}</strong><small>${note}</small></header><div>${items.map(renderField).join("")}</div></article>`:capitalSummary).join("");
    const dividendMetrics=[["最新分红方案",dividend?.plan||"未取得",dividend?.reportDate||"未取得"],["方案进度",dividend?.progress||"未取得",dividend?.noticeDate?`公告 ${dividend.noticeDate}`:"公开分红记录"],["每10股派息",Number.isFinite(Number(dividend?.cashPer10))?`${n(dividend.cashPer10,2)}元`:"未取得","税前方案"],["预计现金分红",money(dividend?.estimatedCashDividend),"每10股派息×总股本"],["分红支付率",dividendPayout==null?"未取得":pct(dividendPayout),"计划分红÷同年度归母"],["除权除息日",dividend?.exDividendDate||"尚未披露","实施日期"],["方案股息率",pct(dividend?.dividendYieldPct),"公开分红字段"]];
    const dividendHistory=(fundamentals.dividends||[]).map((row)=>`<article class="capital-history-item"><header><strong>${escapeHTML(row.reportDate)}</strong><span>${escapeHTML(row.progress||"进度未取得")}</span></header><p>${escapeHTML(row.plan||"方案未取得")}</p><div><span>预计现金额 <b>${money(row.estimatedCashDividend)}</b></span><span>除权日 <b>${escapeHTML(row.exDividendDate||"未披露")}</b></span></div></article>`).join("")||'<div class="empty-state">暂无分红记录</div>';
    const shares=(value)=>Number.isFinite(Number(value))?(Number(value)>=1e8?`${n(Number(value)/1e8,2)}亿股`:`${n(Number(value)/1e4,2)}万股`):"未取得";
    const equityHistory=equityFinancing.map((row)=>`<article class="capital-history-item equity"><header><strong>${escapeHTML(row.date)} · ${escapeHTML(row.type)}</strong><span>${money(equityAmount(row))}</span></header><p>${escapeHTML(row.issueWay||row.type)}</p><div class="capital-flow-grid"><span>净募资<b>${money(row.netAmount)}</b></span><span>募集总额<b>${money(row.grossAmount)}</b></span><span>发行数量<b>${shares(row.issueShares)}</b></span><span>发行价格<b>${Number.isFinite(Number(row.issuePrice))?`${n(row.issuePrice,2)}元`:"未取得"}</b></span><span>上市日期<b>${escapeHTML(row.listingDate||"未取得")}</b></span><span>采用口径<b>${row.netAmount!=null?"实际净额":"募集总额"}</b></span></div></article>`).join("")||'<div class="empty-state">暂无可核验的IPO、增发或配股募资记录</div>';
    const financeHistory=[...financingRecords].reverse().map((row)=>{const debtInflow=(Number(row.loanProceeds)||0)+(Number(row.bondIssueProceeds)||0);return `<article class="capital-history-item finance"><header><strong>${escapeHTML(row.period)}</strong><span>债务融资流入 ${money(debtInflow)}</span></header><div class="capital-flow-grid"><span>借款<b>${money(row.loanProceeds)}</b></span><span>发债<b>${money(row.bondIssueProceeds)}</b></span><span>借款＋发债<b>${money(debtInflow)}</b></span><span>偿债<b>${money(row.debtRepayment)}</b></span><span>股利/利息<b>${money(row.dividendsPaid)}</b></span><span>融资净额<b>${money(row.financingCash)}</b></span></div></article>`;}).join("")||'<div class="empty-state">暂无债务融资现金流记录</div>';
    $("#capital-dialog-body").innerHTML=`<div class="capital-dialog-totals"><article><span>累计已实施分红</span><strong>${implementedDividends.length?money(totalImplementedDividends):"未取得"}</strong><small>${escapeHTML(dividendCoverage)}</small></article><article><span>累计股权募资</span><strong>${equityFinancing.length?money(totalEquityRaised):"未取得"}</strong><small>净额优先 · ${escapeHTML(equityCoverage)}</small></article></div><section id="capital-dividend-detail"><div class="section-subhead"><strong>分红明细</strong><small>${escapeHTML(fundamentals.dividendSource||"来源未取得")}</small></div><div class="capital-detail-grid">${dividendMetrics.map(renderField).join("")}</div><div class="capital-history-list">${dividendHistory}</div></section><section id="capital-financing-detail"><div class="section-subhead"><strong>股权募资明细</strong><small>${escapeHTML(fundamentals.equityFinancingSource||"IPO、增发与配股公开记录")}</small></div><div class="capital-dialog-totals compact"><article><span>IPO净募资</span><strong>${equityFinancing.some((row)=>row.type==="IPO")?money(totalIpoRaised):"未取得"}</strong></article><article><span>增发＋配股净募资</span><strong>${equityFinancing.some((row)=>row.type!=="IPO")?money(totalRefinancingRaised):"未取得"}</strong></article></div><div class="capital-history-list">${equityHistory}</div><div class="capital-debt-head"><strong>债务融资现金流</strong><small>${escapeHTML(financingCoverage)} · 与股权募资分开</small></div><div class="capital-dialog-totals compact"><article><span>借款累计</span><strong>${money(totalLoans)}</strong></article><article><span>发债累计</span><strong>${money(totalBonds)}</strong></article></div><details class="capital-debt-details"><summary>查看各期借款、发债与偿债明细</summary><div class="capital-history-list">${financeHistory}</div></details></section><p class="capital-dialog-note">股权募资只汇总IPO、已实施增发和配股，优先采用扣除发行费用后的净募资额；吸收合并、换股及发行股份购买资产不视为现金募资。借款和普通债券单列为债务融资，不计入股权募资。</p>`;
    $$('[data-capital-detail]',$("#overview-field-groups")).forEach((button)=>button.addEventListener("click",()=>{const dialog=$("#capital-dialog");if(!dialog.open)dialog.showModal();requestAnimationFrame(()=>$(button.dataset.capitalDetail==="dividend"?"#capital-dividend-detail":"#capital-financing-detail")?.scrollIntoView({block:"start"}));}));
    $("#overview-snapshot-period").textContent=`${current.period||"--"} · ${current.reportType||"报告"}`;
    $("#overview-snapshot-source").textContent=`财务：${fundamentals.source||"未取得"} · 分红：${dividend?fundamentals.dividendSource:"未取得"} · 股权募资：${equityFinancing.length?fundamentals.equityFinancingSource:"未取得"} · 行情：${q.source||"未取得"} · 股东：${shareholder?fundamentals.shareholderSource:"未取得"} · 获取 ${dateTime(fundamentals.fetchedAt||q.fetchedAt)}`;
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
    renderOverviewSnapshot(research);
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
    $("#view-technical .intro-block p").textContent = adjusted ? "主图展示约十年真实前复权K线、成交量与MA5/10/20/60；MACD、RSI14、BOLL、ATR14及融资融券在下方点击弹窗查看，技术指标按日线计算，两融数据单列截止日。" : "当前数据源未提供前复权，主图按原始日线及其周/月聚合显示；技术指标与融资融券在独立弹窗中展示并明确数据口径，不代表未来走势。";
    const latest = tech.latest, range = TECHNICAL_RANGES[state.technicalRange] || TECHNICAL_RANGES["10y"];
    const cutoff = new Date(`${latest.date}T00:00:00Z`); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - range.years);
    const cutoffDate = cutoff.toISOString().slice(0, 10);
    const selectedRows = tech.bars.filter((row) => row.date >= cutoffDate);
    const dailyRows = selectedRows.length ? selectedRows : tech.bars, rows = Core.aggregateBars(dailyRows, range.interval);
    state.technicalRows = rows;
    const limitedHistory = tech.bars[0]?.date > cutoffDate;
    $("#technical-focus-date").textContent = latest.date;
    $("#technical-focus-value").textContent = `开 ${price(latest.open)} · 高 ${price(latest.high)} · 低 ${price(latest.low)} · 收 ${price(latest.close)} · 量 ${money(latest.volume)}`;
    $("#technical-period-note").textContent = `${range.label} · ${dailyRows[0]?.date || "--"} 至 ${dailyRows.at(-1)?.date || "--"} · ${dailyRows.length}个交易日${limitedHistory ? " · 上市历史不足所选区间，已展示全部可用数据" : ""}${range.interval === "day" ? "" : " · 指标按日线计算、期末取样"}`;
    const maTrend = [latest.ma5,latest.ma10,latest.ma20,latest.ma60].some((value)=>value==null) ? "样本不足" : latest.ma5>latest.ma10&&latest.ma10>latest.ma20&&latest.ma20>latest.ma60 ? "多头排列" : latest.ma5<latest.ma10&&latest.ma10<latest.ma20&&latest.ma20<latest.ma60 ? "空头排列" : "均线交错";
    const metrics=[["最新收盘",price(latest.close),latest.date],["均线结构",maTrend,`MA5 ${price(latest.ma5)} · MA60 ${price(latest.ma60)}`],["120日位置",pct(tech.rangePosition),"区间相对位置"],["近一年波动",pct(tech.volatility),`最大回撤 ${pct(tech.drawdown)}`]];
    $("#technical-metrics").innerHTML=metrics.map(([label,value,note])=>`<article class="metric-tile"><span>${label}</span><strong>${value}</strong><small>${note}</small></article>`).join("");
    renderPriceChart(rows);
    renderIndicatorLaunchers(latest);
    if($("#indicator-dialog")?.open&&state.activeIndicator)renderIndicatorDialog(state.activeIndicator);
    $("#level-grid").innerHTML=`<article class="level-card support"><span>20日规则支撑</span><strong>${price(tech.support)}</strong></article><article class="level-card resistance"><span>20日规则压力</span><strong>${price(tech.resistance)}</strong></article>`;
  }

  const informationItemKey = (item) => item?.id || `${item?.type || "item"}-${item?.date || ""}-${item?.title || ""}`;

  function resolveInformationPdfItem(item) {
    return Core.matchOfficialInformationItem(item, state.research?.information?.items || []);
  }

  function localHttpInformationLink(item) {
    const params = new URLSearchParams({ symbol: state.symbol, information: informationItemKey(item) });
    return `http://127.0.0.1:4173/index.html?${params.toString()}`;
  }

  function setInformationDeepProgress(update) {
    const progress=$("#information-deep-progress"),bar=$("#information-deep-progress-bar");
    progress.hidden=false;
    const percent=update.stage==="loading"?5:update.total?Math.min(96,10+update.current/update.total*86):10;
    bar.value=percent;
    $("#information-deep-progress-title").textContent=update.stage==="extracting"?"正在逐页读取":"正在加载公告";
    $("#information-deep-progress-detail").textContent=update.message||"请稍候";
  }

  function renderInformationDeepAnalysis(analysis) {
    state.activeInformationAnalysis=analysis;
    $("#information-deep-result").hidden=false;
    $("#information-deep-progress").hidden=true;
    const documentMismatch=analysis.documentCheck?.status==="mismatch";
    $("#information-deep-status").textContent=documentMismatch?"文档不匹配":`正文已读 · ${analysis.pageCount}页`;
    $("#information-deep-status").className=documentMismatch?"warning":"complete";
    const sourceDocument = analysis.sourceDocument?.title ? ` · 正文来源《${analysis.sourceDocument.title}》` : "";
    $("#information-deep-message").textContent=`${analysis.evidenceScope}${sourceDocument} · ${dateTime(analysis.analyzedAt)} · 结果已保存在当前设备`;
    const scopeTag=$("#information-dialog-meta span:last-child");if(scopeTag)scopeTag.textContent=documentMismatch?"PDF与事项不匹配":"公告PDF全文已读";
    $("#interpretation-boundary").textContent=`标题级初筛与正文深读分开显示。上方深读已覆盖${analysis.pageCount}页PDF文字层并保留页码证据；表格错位、单位和否定词语境仍需人工复核，结果不会自动修改基本面评分。`;
    $("#information-deep-summary").innerHTML=analysis.summary.map((item)=>`<div><span>${escapeHTML(item.label)}</span><strong>${escapeHTML(item.value)}</strong></div>`).join("");
    const documentCheck=$("#information-document-check");
    documentCheck.hidden=!analysis.documentCheck;
    if(analysis.documentCheck){documentCheck.className=`information-document-check ${escapeHTML(analysis.documentCheck.status)}`;documentCheck.innerHTML=`<strong>${escapeHTML(analysis.documentCheck.label)}</strong><p>${escapeHTML(analysis.documentCheck.reason)}</p>`;}
    const reader=analysis.readerView||{verdict:analysis.conclusion?.text||"正文已读取，请按模块核对结论与页码证据。",facts:[`已读取${analysis.pageCount}页PDF正文。`],judgments:["旧版缓存只有证据定位，建议重新读取以生成新版结论。"],risks:analysis.gaps?.slice(0,2)||[],next:["重新读取官方PDF，生成结论优先的阅读版。"]};
    $("#information-reader-verdict").textContent=reader.verdict||"--";
    [["#information-reader-facts",reader.facts],["#information-reader-judgments",reader.judgments],["#information-reader-risks",reader.risks],["#information-reader-next",reader.next]].forEach(([selector,items])=>{$(selector).innerHTML=(items||[]).map((item)=>`<li>${escapeHTML(item)}</li>`).join("")||"<li>当前没有可验证内容。</li>";});
    const conclusion=$("#information-deep-conclusion");
    conclusion.className=`information-deep-conclusion ${escapeHTML(analysis.conclusion.tone)}`;
    conclusion.innerHTML=`<span>综合核查结论</span><h4>${escapeHTML(analysis.conclusion.label)}</h4><p>${escapeHTML(analysis.conclusion.text)}</p><small>${escapeHTML(analysis.policy)}</small>`;
    const pageTextMap=new Map((analysis.pageTexts||[]).map((page)=>[Number(page.pageNumber),page]));
    $("#information-deep-modules").innerHTML=analysis.modules.map((module)=>{const seenPages=new Set();const citations=module.citations.filter((citation)=>{const pageNumber=Number(citation.pageNumber);if(seenPages.has(pageNumber))return false;seenPages.add(pageNumber);return true;}).slice(0,3);return `<article class="information-deep-module ${module.status}"><div><h4>${escapeHTML(module.title)}</h4><span>${module.status==="found"?`已定位${citations.length}页`:"正文未定位"}</span></div><p>${escapeHTML(module.verdict)}</p>${citations.length?`<details class="module-page-evidence"><summary>查看完整页码证据（${citations.length}页）</summary>${citations.map((citation)=>{const page=pageTextMap.get(Number(citation.pageNumber));const rawSection=String(citation.section||"").trim();const section=rawSection&&rawSection.length<=56&&!/证券代码|证券简称|公告编号|股票代码|公司代码/.test(rawSection)?rawSection:module.title;const completeText=page?.text||String(citation.excerpt||"");return `<blockquote><b>p.${citation.pageNumber} · ${escapeHTML(section)}</b><pre class="citation-page-text">${escapeHTML(completeText)}</pre></blockquote>`;}).join("")}</details>`:""}</article>`;}).join("");
    $("#information-deep-evidence").innerHTML=analysis.evidence.length?analysis.evidence.map((evidence)=>`<article><div><strong>${escapeHTML(evidence.label)}</strong><span>p.${evidence.pageNumber}</span></div><p>${escapeHTML(evidence.excerpt)}</p>${evidence.numericCandidates.length?`<small>数值候选：${escapeHTML(evidence.numericCandidates.join("、"))}</small>`:""}</article>`).join(""):'<div class="empty-state">当前PDF文字层没有提取到可引用证据。</div>';
    $("#information-deep-gaps").innerHTML=analysis.gaps.length?`<h4>仍需人工复核</h4><ul>${analysis.gaps.map((gap)=>`<li>${escapeHTML(gap)}</li>`).join("")}</ul>`:'<p>七个核查模块均已定位正文线索，但金额、单位和否定词语境仍需逐页复核。</p>';
  }

  async function runInformationDeepRead(file = null) {
    const item=state.activeInformationItem;
    if(!item)return;
    const documentItem=state.activeInformationPdfItem||resolveInformationPdfItem(item)||item;
    const source=file||documentItem.pdfUrl;
    if(!file&&location.protocol==="file:"){
      $("#information-deep-status").textContent="正在切换";
      $("#information-deep-status").className="loading";
      $("#information-deep-message").textContent="正在切换到本地 HTTP 版本；切换后会重新打开本条资讯并读取官方公告正文。";
      $("#start-information-deep-read").disabled=true;
      location.assign(localHttpInformationLink(item));
      return;
    }
    if(!source){
      $("#information-deep-status").textContent="需要PDF";
      $("#information-deep-status").className="warning";
      $("#information-deep-message").textContent="尚未匹配到对应的官方公告PDF，请选择已经下载的公告PDF。";
      $("#information-pdf-input").click();
      return;
    }
    state.informationDeepAbortController?.abort();
    const controller=new AbortController();state.informationDeepAbortController=controller;
    $("#information-deep-result").hidden=true;
    $("#start-information-deep-read").disabled=true;
    $("#cancel-information-deep-read").hidden=false;
    $("#information-deep-status").textContent="正在读取正文";
    $("#information-deep-status").className="loading";
    try{
      const ref={id:`information-${informationItemKey(item)}`,symbol:state.symbol,title:documentItem.title,automaticUrl:documentItem.pdfUrl||"",reportDate:documentItem.date,period:documentItem.date};
      const parsed=await Filings.readPdfPages(source,ref,setInformationDeepProgress,{signal:controller.signal});
      const analysis=Filings.analyzeInformationDocument(item,parsed.pages,Core.interpretInformationItem(item));
      analysis.sourceDocument=file
        ? {id:`local-${file.name}`,title:file.name,date:documentItem.date,source:"本机选择PDF",url:""}
        : {id:informationItemKey(documentItem),title:documentItem.title,date:documentItem.date,source:documentItem.source,url:documentItem.url||documentItem.pdfUrl||""};
      if(documentItem!==item)analysis.evidenceScope="匹配官方公告PDF全文文字层";
      await Data.saveInformationDeepAnalysis(state.symbol,informationItemKey(item),analysis);
      renderInformationDeepAnalysis(analysis);
    }catch(error){
      if(error?.name==="AbortError"){$("#information-deep-message").textContent="公告解析已取消，可稍后继续。";$("#information-deep-status").textContent="解析已取消";$("#information-deep-status").className="";}
      else{$("#information-deep-message").textContent=`自动读取失败：${error.message||error}。可打开原文下载PDF后使用“选择已下载PDF”。`;$("#information-deep-status").textContent="需要PDF回退";$("#information-deep-status").className="warning";}
      $("#information-deep-progress").hidden=true;
    }finally{
      $("#start-information-deep-read").disabled=false;
      $("#cancel-information-deep-read").hidden=true;
      state.informationDeepAbortController=null;
    }
  }

  async function openInformationInterpretation(index, startDeep = false) {
    const item=state.visibleInformationItems[index];
    if(!item)return;
    const interpretation=Core.interpretInformationItem(item);
    state.activeInformationItem=item;
    state.activeInformationPdfItem=resolveInformationPdfItem(item);
    state.activeInformationAnalysis=null;
    $("#information-dialog-title").textContent=interpretation.eventType;
    $("#information-dialog-meta").innerHTML=`<span>${escapeHTML(item.type)}</span><span>${escapeHTML(item.date||"日期未知")}</span><span>${escapeHTML(item.source||"来源未知")}</span><span>${escapeHTML(interpretation.evidenceScope)}</span>`;
    $("#information-source-title").textContent=item.title||"无标题";
    $("#interpretation-priority").innerHTML=`<span class="priority-${interpretation.priority}">${escapeHTML(interpretation.priorityLabel)}</span><strong>${escapeHTML(interpretation.eventType)}</strong>${interpretation.matchedKeywords.length?`<small>触发词：${escapeHTML(interpretation.matchedKeywords.join("、"))}</small>`:""}`;
    $("#interpretation-fact").textContent=interpretation.fact;
    $("#interpretation-rule").textContent=interpretation.interpretation;
    $("#interpretation-financial-link").textContent=interpretation.financialLink;
    $("#interpretation-dimensions").innerHTML=interpretation.dimensions.map((dimension)=>`<span>${escapeHTML(dimension)}</span>`).join("");
    $("#interpretation-questions").innerHTML=interpretation.questions.map((question)=>`<li>${escapeHTML(question)}</li>`).join("");
    $("#interpretation-boundary").textContent=`证据边界：${interpretation.evidenceScope}。这是透明关键词规则生成的研究提示，不代表已阅读完整原文，也不会据此自动修改基本面评分。`;
    const source=$("#open-information-source");
    source.href=item.url||item.pdfUrl||"#";
    source.hidden=!(item.url||item.pdfUrl);
    const deepPanel=$("#information-deep-panel");
    deepPanel.hidden=interpretation.priority!=="high";
    $("#information-deep-result").hidden=true;
    $("#information-deep-progress").hidden=true;
    $("#information-deep-status").textContent="正文未读取";
    $("#information-deep-status").className="";
    const matchedDocument=state.activeInformationPdfItem;
    const deepButton=$("#start-information-deep-read");
    if(location.protocol==="file:"){
      deepButton.textContent="用本地HTTP读取正文";
      $("#information-deep-message").textContent=matchedDocument&&matchedDocument!==item?`已匹配官方公告《${matchedDocument.title}》。点击后切换到本地 HTTP 版本并读取PDF全文。`:"file:// 无法运行PDF解析器。点击后切换到本地 HTTP 版本；若仍无官方PDF，将立即打开文件选择器。";
    }else if(matchedDocument?.pdfUrl){
      deepButton.textContent="读取公告正文";
      $("#information-deep-message").textContent=matchedDocument!==item?`已从公告列表匹配到官方公告《${matchedDocument.title}》，可以读取PDF全文。`:"已取得官方公告PDF地址，可以开始逐页读取和详细核查。";
    }else{
      deepButton.textContent="选择公告PDF";
      $("#information-deep-message").textContent="当前媒体或研报线索尚未匹配到官方公告PDF。点击后将立即打开本机PDF选择器。";
    }
    deepButton.disabled=false;
    const dialog=$("#information-dialog");
    if(!dialog.open)dialog.showModal();
    if(interpretation.priority==="high"){
      const cached=await Data.getInformationDeepAnalysis(state.symbol,informationItemKey(item));
      if(cached?.engine===Filings.INFORMATION_ANALYSIS_VERSION)renderInformationDeepAnalysis(cached);
      else{
        if(cached){renderInformationDeepAnalysis(cached);$("#start-information-deep-read").textContent="重新生成阅读版";$("#information-deep-message").textContent="当前是旧版证据定位结果；重新读取后将增加文档匹配校验、结论优先阅读版和折叠页码证据。";}
        if(startDeep&&location.protocol!=="file:")runInformationDeepRead();
      }
    }
  }

  function renderInformation(research) {
    const info=research.information, items=(info?.items||[]).filter((item)=>state.infoFilter==="全部"||item.type===state.infoFilter);
    state.visibleInformationItems=items;
    const analysis=research.analysis||{};
    const filingAnalysis=state.filingState?.analysis;
    $("#information-source").textContent=`${info?.source||"--"} · ${info?.reportDate||"--"}`;
    $("#information-list").innerHTML=items.length?items.map((item,index)=>{const interpretation=Core.interpretInformationItem(item);return `<article class="news-item"><div class="news-meta"><b class="${escapeHTML(item.type)}">${escapeHTML(item.type)}</b><span>${escapeHTML(item.date)}</span><span>${escapeHTML(item.source)}</span></div><h3>${escapeHTML(item.title)}</h3>${item.summary?`<p>${escapeHTML(item.summary)}</p>`:""}<div class="news-interpret-preview"><span class="priority-${interpretation.priority}">${escapeHTML(interpretation.priorityLabel)}</span><p><b>${escapeHTML(interpretation.eventType)}</b>${escapeHTML(interpretation.interpretation)}</p></div><div class="news-actions"><button type="button" data-information-index="${index}" data-information-deep="${interpretation.priority==="high"}" data-has-pdf="${Boolean(item.pdfUrl)}">${interpretation.priority==="high"?"深度解读":"查看解读"}</button><a href="${escapeHTML(item.url||item.pdfUrl||"#")}" target="_blank" rel="noopener noreferrer">打开原文 ↗</a></div></article>`;}).join(""):'<div class="empty-state">当前分类暂无可用条目</div>';
    $("#risk-list").innerHTML=(research.signals||[]).map((item)=>`<article class="risk-item"><i></i><div><strong>${escapeHTML(item.title)}</strong><p>${escapeHTML(item.text)}</p></div><small>${escapeHTML(item.source)}</small></article>`).join("");
    $("#tracking-list").innerHTML=(analysis.tracking||[]).map((item)=>`<li>${escapeHTML(item)}</li>`).join("");
    const gaps=filingAnalysis?.gaps||analysis.evidenceGaps||[];
    $("#evidence-gap-list").innerHTML=gaps.map((item)=>`<article class="gap-item"><div><strong>${escapeHTML(item.title)}</strong>${item.status?`<span class="status-tag ${evidenceStatusClass(item.status)}">${escapeHTML(Filings.statusLabel(item.status))}</span>`:""}</div><p>${escapeHTML(item.reason)}</p><small><b>取得路径</b>${escapeHTML(item.route)}</small></article>`).join("");
    const checklist=filingAnalysis?.modules?.map((item)=>({module:item.title,status:item.status,statusLabel:item.statusLabel,note:item.verdict}))||analysis.checklist||[];
    $("#analysis-checklist").innerHTML=checklist.map((item)=>`<article class="check-item"><div><strong>${escapeHTML(item.module)}</strong><span class="status-tag ${item.statusLabel ? evidenceStatusClass(item.status) : item.status === "已覆盖" ? "covered" : item.status === "证据不足" ? "missing" : "partial"}">${escapeHTML(item.statusLabel||item.status)}</span></div><p>${escapeHTML(item.note)}</p></article>`).join("");
    maybeOpenPendingInformation();
  }

  function maybeOpenPendingInformation() {
    if(!state.pendingInformationItemKey||state.handledInformationDeepLink)return;
    const index=state.visibleInformationItems.findIndex((item)=>informationItemKey(item)===state.pendingInformationItemKey);
    if(index<0)return;
    state.handledInformationDeepLink=true;
    switchView("information");
    setTimeout(()=>openInformationInterpretation(index,true),0);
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
    const rows=[["研究标的",`${research.quote?.name||"--"} ${research.symbol}`],["行情",`${research.quote?.source||"--"} · ${research.quote?.tradeDate||"--"}`],["两融",research.marginTrading?.reportDate?`${research.marginTrading.source||"公开来源"} · ${research.marginTrading.reportDate}${research.marginTrading.isStale?" · 缓存/过期":""}`:"未取得或非两融标的"],["财务",`${research.fundamentals?.source||"--"} · ${research.fundamentals?.reportDate||"--"}`],["三表覆盖",statementText],["穿透分析",filingAnalysis?`${filingAnalysis.reportScope} · 原文证据${filingAnalysis.evidenceCoverage}%`:`${research.analysis?.level||"证据不足"} · 三表字段${research.analysis?.evidenceCompleteness||0}%`],["财报原文",`${state.filingState?.filings?.length||0}份 · ${state.filingState?.evidence?.length||0}条逐页证据`],["资讯",`${research.information?.source||"--"} · ${research.information?.items?.length||0}条`],["辅助评分",research.scores?.overall==null?`证据不足 ${research.scores?.completeness||0}%`:`${research.scores.overall}分 · 完整度${research.scores.completeness}%`],["本地数据库",`${Data.DB_NAME} · v4`],["离线缓存",$("#offline-state")?.textContent||"应用外壳缓存"]];
    $("#status-details").innerHTML=rows.map(([key,value])=>`<div><dt>${escapeHTML(key)}</dt><dd>${escapeHTML(value)}</dd></div>`).join("");
  }

  function exportResearchSnapshot() {
    if (!state.research) { showToast("当前没有可导出的研究数据"); return; }
    const filingState=state.filingState||{};
    const payload={schemaVersion:4,exportedAt:new Date().toISOString(),scope:filingState.analysis?.hasAnnual?"完整财报逐页证据＋结构化三表＋两融":"结构化三表＋本机财报证据＋两融",research:state.research,filingDeepRead:{filings:(filingState.filings||[]).map(({blob,...item})=>item),evidence:filingState.evidence||[],analysis:filingState.analysis||null}};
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
    try{
        navigator.serviceWorker.addEventListener("controllerchange",()=>{const key="ashareResearchPwa.swControllerVersion";if(sessionStorage.getItem(key)==="app-v33")return;sessionStorage.setItem(key,"app-v33");location.reload();});
      const registration=await navigator.serviceWorker.register("./service-worker.js",{scope:"./"});
      await registration.update();
      await navigator.serviceWorker.ready;
    }catch(error){console.error("Service Worker registration failed",error);showToast("离线缓存注册失败，仍可在线使用");}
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
    $("#indicator-launchers").addEventListener("click",(event)=>{const button=event.target.closest("[data-indicator]");if(button)openIndicatorDialog(button.dataset.indicator);});
    $$("#info-filters button").forEach((button)=>button.addEventListener("click",()=>{state.infoFilter=button.dataset.info;$$("#info-filters button").forEach((item)=>item.classList.toggle("active",item===button));if(state.research)renderInformation(state.research);}));
    $("#information-list").addEventListener("click",(event)=>{const button=event.target.closest("[data-information-index]");if(button)openInformationInterpretation(Number(button.dataset.informationIndex),button.dataset.informationDeep==="true");});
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
    const indicatorDialog=$("#indicator-dialog");$("#close-indicator").addEventListener("click",()=>indicatorDialog.close());indicatorDialog.addEventListener("click",(event)=>{if(event.target===indicatorDialog)indicatorDialog.close();});indicatorDialog.addEventListener("close",()=>{state.activeIndicator=null;});
    const capitalDialog=$("#capital-dialog");$("#close-capital-dialog").addEventListener("click",()=>capitalDialog.close());capitalDialog.addEventListener("click",(event)=>{if(event.target===capitalDialog)capitalDialog.close();});
    $("#start-information-deep-read").addEventListener("click",()=>runInformationDeepRead());
    $("#information-pdf-input").addEventListener("change",(event)=>{const file=event.target.files?.[0];if(file)runInformationDeepRead(file);event.target.value="";});
    $("#cancel-information-deep-read").addEventListener("click",()=>state.informationDeepAbortController?.abort());
    const informationDialog=$("#information-dialog");$("#close-information-dialog").addEventListener("click",()=>informationDialog.close());informationDialog.addEventListener("click",(event)=>{if(event.target===informationDialog)informationDialog.close();});informationDialog.addEventListener("close",()=>{state.informationDeepAbortController?.abort();state.activeInformationItem=null;state.activeInformationPdfItem=null;state.activeInformationAnalysis=null;});
    window.addEventListener("online",()=>{showToast("网络已恢复");if(state.research&&Data.shouldRefresh(state.research))loadSymbol(state.symbol,true);});
    window.addEventListener("offline",()=>setDataBanner("warning","当前离线，继续显示设备缓存"));
  }

  async function init() {
    applyFontScale(document.documentElement.dataset.fontScale);setupEvents();setupServiceWorker();await renderQuickLists();await loadSymbol(state.symbol);
  }

  init().catch((error)=>{console.error(error);setDataBanner("error",`初始化失败：${error.message||error}`);setLoading(false);});
})();

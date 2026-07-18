(() => {
  "use strict";

  const Data = window.ResearchData;
  const Core = window.ResearchCore;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const COLORS = { grid: "#2d291d", muted: "#8e8879", gold: "#f4cd69", magenta: "#ff4fa3", cyan: "#39d6d0", red: "#ff4967", green: "#34d399", white: "#f6f1df", base: "#080806" };
  const state = { symbol: Core.normalizeSymbol(new URLSearchParams(location.search).get("symbol")) || "000792.SZ", research: null, technicalRange: 120, infoFilter: "全部", searching: false };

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
  const dateTime = (value) => value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "--";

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
      return `<line x1="${plot.left}" y1="${y}" x2="${plot.right}" y2="${y}" stroke="${COLORS.grid}"/><text x="${plot.left - 4}" y="${y + 3}" fill="${COLORS.muted}" font-size="8" text-anchor="end">${formatter(value)}</text>`;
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
    const plot = chartScaffold(width, height, { left: 37, right: 9, top: 12, bottom: 26 });
    const all = series.flatMap((item) => item.values).filter((value) => value != null && Number.isFinite(value));
    let min = options.zeroBase === false ? Math.min(...all) : Math.min(0, ...all);
    let max = Math.max(...all);
    if (max === min) { max += 1; min -= 1; }
    const pad = (max - min) * .08; max += pad; if (options.zeroBase === false) min -= pad;
    const x = (index) => plot.left + plot.width * index / Math.max(1, labels.length - 1);
    const y = (value) => plot.bottom - (value - min) / (max - min) * plot.height;
    target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${gridMarkup(plot,min,max,options.formatter)}${series.map((item) => `<path d="${linePath(item.values,x,y)}" fill="none" stroke="${item.color}" stroke-width="${item.width || 2}" vector-effect="non-scaling-stroke"/>${item.values.map((value,index) => value == null ? "" : `<circle cx="${x(index)}" cy="${y(value)}" r="2.2" fill="${item.color}"/>`).join("")}`).join("")}${labels.map((label,index) => `<text x="${x(index)}" y="${height - 7}" fill="${COLORS.muted}" font-size="8" text-anchor="middle">${escapeHTML(label)}</text>`).join("")}</svg>`;
  }

  function renderPriceChart(rows) {
    const width = 360, height = 270;
    const plot = chartScaffold(width, height, { left: 37, right: 9, top: 12, bottom: 27 });
    const values = rows.flatMap((row) => [row.close, row.ma20, row.ma60]).filter((value) => value != null);
    if (!values.length) return;
    const min = Math.min(...values) * .985, max = Math.max(...values) * 1.015;
    const x = (index) => plot.left + plot.width * index / Math.max(1, rows.length - 1);
    const y = (value) => plot.bottom - (value - min) / (max - min || 1) * plot.height;
    const target = $("#price-chart");
    target.innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${gridMarkup(plot,min,max,(value)=>price(value))}<path d="${linePath(rows.map((row)=>row.close),x,y)}" fill="none" stroke="${COLORS.white}" stroke-width="2" vector-effect="non-scaling-stroke"/><path d="${linePath(rows.map((row)=>row.ma20),x,y)}" fill="none" stroke="${COLORS.gold}" stroke-width="1.7" vector-effect="non-scaling-stroke"/><path d="${linePath(rows.map((row)=>row.ma60),x,y)}" fill="none" stroke="${COLORS.cyan}" stroke-width="1.5" vector-effect="non-scaling-stroke"/><g id="price-cursor" opacity="0"><line y1="${plot.top}" y2="${plot.bottom}" stroke="${COLORS.magenta}" stroke-dasharray="3 3"/><circle r="4" fill="${COLORS.magenta}" stroke="#fff" stroke-width="1.2"/></g><text x="${plot.left}" y="${height-7}" fill="${COLORS.muted}" font-size="8">${rows[0].date.slice(5)}</text><text x="${plot.right}" y="${height-7}" fill="${COLORS.muted}" font-size="8" text-anchor="end">${rows.at(-1).date.slice(5)}</text><rect x="${plot.left}" y="${plot.top}" width="${plot.width}" height="${plot.height}" fill="transparent" id="price-hit"/></svg>`;
    const svg = $("svg", target), hit = $("#price-hit", target), cursor = $("#price-cursor", target);
    const showAt = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (((clientX - rect.left) / rect.width * width) - plot.left) / plot.width));
      const index = Math.round(ratio * (rows.length - 1)), row = rows[index], pointX = x(index), pointY = y(row.close);
      $("line", cursor).setAttribute("x1", pointX); $("line", cursor).setAttribute("x2", pointX); $("circle", cursor).setAttribute("cx", pointX); $("circle", cursor).setAttribute("cy", pointY); cursor.setAttribute("opacity", "1");
      $("#technical-focus-date").textContent = row.date;
      $("#technical-focus-value").textContent = `收盘 ${price(row.close)} · MA20 ${price(row.ma20)}`;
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
    const width=360,height=130,plot=chartScaffold(width,height,{left:37,right:9,top:8,bottom:18}),x=(index)=>plot.left+plot.width*index/Math.max(1,rows.length-1),y=(value)=>plot.bottom-value/100*plot.height;
    $("#rsi-chart").innerHTML=`<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><rect x="${plot.left}" y="${y(70)}" width="${plot.width}" height="${y(30)-y(70)}" fill="${COLORS.gold}" fill-opacity=".035"/><line x1="${plot.left}" y1="${y(70)}" x2="${plot.right}" y2="${y(70)}" stroke="${COLORS.red}" stroke-dasharray="3 3"/><line x1="${plot.left}" y1="${y(30)}" x2="${plot.right}" y2="${y(30)}" stroke="${COLORS.green}" stroke-dasharray="3 3"/><path d="${linePath(rows.map((row)=>row.rsi),x,y)}" fill="none" stroke="${COLORS.magenta}" stroke-width="1.8"/><text x="${plot.left-4}" y="${y(70)+3}" fill="${COLORS.muted}" font-size="8" text-anchor="end">70</text><text x="${plot.left-4}" y="${y(30)+3}" fill="${COLORS.muted}" font-size="8" text-anchor="end">30</text></svg>`;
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

  function renderOverview(research) {
    const scores = research.scores;
    const overall = scores?.overall;
    $("#overall-score").textContent = overall == null ? "--" : overall;
    $("#overall-ring").style.setProperty("--score-angle", `${(overall || 0) * 3.6}deg`);
    const label = overall == null ? "证据不足" : overall >= 80 ? "质量突出" : overall >= 70 ? "稳健观察" : overall >= 60 ? "中性跟踪" : "谨慎验证";
    $("#overall-label").textContent = label;
    $("#overall-summary").textContent = overall == null ? `必要指标完整度 ${scores?.completeness || 0}%，不足时不输出综合分。` : "综合分由真实财务、估值、日线技术与风险规则计算；风险分采用反向权重。";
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

  function renderFundamentals(research) {
    const financials = research.fundamentals;
    const records = financials?.records || [];
    const current = records[0] || {}, annual = records.filter((row) => /年报/.test(row.reportType)).slice(0,5).reverse();
    $("#fundamental-source").textContent = `${financials?.source || "--"} · 最近报告期 ${financials?.reportDate || "--"} · 获取 ${dateTime(financials?.fetchedAt)}`;
    const metrics = [["营业收入",money(current.revenue),`同比 ${pct(current.revenueYoY)}`],["归母利润",money(current.netProfit),`同比 ${pct(current.profitYoY)}`],["经营现金流",money(current.operatingCash),current.reportType || "--"],["ROE",pct(current.roe),"加权口径"],["毛利率",pct(current.grossMargin),"披露口径"],["负债率",pct(current.debtRatio),"期末口径"]];
    $("#fundamental-metrics").innerHTML = metrics.map(([label,value,note])=>`<article class="metric-tile"><span>${label}</span><strong>${value}</strong><small>${escapeHTML(note)}</small></article>`).join("");
    const labels = annual.map((row)=>row.period.slice(0,4));
    renderMultiLineChart("#profit-chart",labels,[{values:annual.map((row)=>row.revenue/1e8),color:COLORS.gold},{values:annual.map((row)=>row.netProfit/1e8),color:COLORS.magenta}],{formatter:(value)=>n(value,0)});
    renderMultiLineChart("#cash-chart",labels,[{values:annual.map((row)=>row.operatingCash==null?null:row.operatingCash/1e8),color:COLORS.cyan},{values:annual.map((row)=>row.netProfit/1e8),color:COLORS.magenta}],{formatter:(value)=>n(value,0)});
    renderMultiLineChart("#ratio-chart",labels,[{values:annual.map((row)=>row.grossMargin),color:COLORS.red},{values:annual.map((row)=>row.roe),color:COLORS.gold},{values:annual.map((row)=>row.debtRatio),color:COLORS.green}],{zeroBase:false,formatter:(value)=>n(value,0)});
    $("#period-table-body").innerHTML = records.slice(0,12).map((row)=>`<tr><td>${escapeHTML(row.period)}</td><td>${escapeHTML(row.reportType)}</td><td>${money(row.revenue)}</td><td>${money(row.netProfit)}</td><td>${pct(row.roe)}</td></tr>`).join("");
  }

  function renderTechnicals(research) {
    const tech = research.scores?.technical;
    if (!tech?.bars?.length) return;
    const adjusted = research.bars?.adjustment !== "raw";
    $("#view-technical .intro-block h2").textContent = adjusted ? "前复权日线研究" : "日线研究（原始口径）";
    $("#view-technical .intro-block p").textContent = adjusted ? "技术指标由浏览器基于真实前复权日K计算，不代表未来走势。" : "当前数据源未提供前复权，以下指标按原始日线计算并明确标记，不代表未来走势。";
    const latest = tech.latest, rows = tech.bars.slice(-state.technicalRange);
    $("#technical-focus-date").textContent = latest.date;
    $("#technical-focus-value").textContent = `收盘 ${price(latest.close)} · MA20 ${price(latest.ma20)}`;
    const metrics=[["MA5",price(latest.ma5),latest.close>=latest.ma5?"价格在上":"价格在下"],["MA20",price(latest.ma20),latest.close>=latest.ma20?"价格在上":"价格在下"],["MA60",price(latest.ma60),latest.close>=latest.ma60?"价格在上":"价格在下"],["MACD",n(latest.histogram,3),latest.histogram>=0?"红柱":"绿柱"],["RSI14",n(latest.rsi,1),latest.rsi>70?"偏热":latest.rsi<30?"偏弱":"中性"],["波动率",pct(tech.volatility),"年化估算"]];
    $("#technical-metrics").innerHTML=metrics.map(([label,value,note])=>`<article class="metric-tile"><span>${label}</span><strong>${value}</strong><small>${note}</small></article>`).join("");
    renderPriceChart(rows); renderMacdChart(rows); renderRsiChart(rows);
    $("#level-grid").innerHTML=`<article class="level-card support"><span>20日规则支撑</span><strong>${price(tech.support)}</strong></article><article class="level-card resistance"><span>20日规则压力</span><strong>${price(tech.resistance)}</strong></article>`;
  }

  function renderInformation(research) {
    const info=research.information, items=(info?.items||[]).filter((item)=>state.infoFilter==="全部"||item.type===state.infoFilter);
    $("#information-source").textContent=`${info?.source||"--"} · ${info?.reportDate||"--"}`;
    $("#information-list").innerHTML=items.length?items.map((item)=>`<a class="news-item" href="${escapeHTML(item.url)}" target="_blank" rel="noopener noreferrer"><div class="news-meta"><b class="${escapeHTML(item.type)}">${escapeHTML(item.type)}</b><span>${escapeHTML(item.date)}</span><span>${escapeHTML(item.source)}</span></div><h3>${escapeHTML(item.title)}</h3>${item.summary?`<p>${escapeHTML(item.summary)}</p>`:""}<small>${escapeHTML(item.category||"查看原文")} ↗</small></a>`).join(""):'<div class="empty-state">当前分类暂无可用条目</div>';
    $("#risk-list").innerHTML=(research.signals||[]).map((item)=>`<article class="risk-item"><i></i><div><strong>${escapeHTML(item.title)}</strong><p>${escapeHTML(item.text)}</p></div><small>${escapeHTML(item.source)}</small></article>`).join("");
  }

  async function renderResearch(research) {
    state.research=research;
    renderHeader(research); renderOverview(research); renderFundamentals(research); renderTechnicals(research); renderInformation(research);
    const watched=await Data.isWatched(research.symbol),button=$("#watch-toggle");
    button.classList.toggle("active",watched);button.setAttribute("aria-pressed",String(watched));button.textContent=watched?"★ 已自选":"＋ 自选";
    const stale=research.stale||research.cached||research.quote?.isStale;
    setDataBanner(stale?"warning":"live",stale?`显示设备缓存 · ${research.quote?.tradeDate||"未知交易日"}`:`真实数据 · 交易日 ${research.bars?.reportDate||research.quote?.tradeDate||"--"} · ${research.quote?.source||"--"}`);
    updateStatusDialog(research,stale);
  }

  function updateStatusDialog(research,stale) {
    $("#dialog-status-title").textContent=stale?"正在使用缓存或部分降级":"真实数据已更新";
    const rows=[["研究标的",`${research.quote?.name||"--"} ${research.symbol}`],["行情",`${research.quote?.source||"--"} · ${research.quote?.tradeDate||"--"}`],["财务",`${research.fundamentals?.source||"--"} · ${research.fundamentals?.reportDate||"--"}`],["资讯",`${research.information?.source||"--"} · ${research.information?.items?.length||0}条`],["评分",research.scores?.overall==null?`证据不足 ${research.scores?.completeness||0}%`:`${research.scores.overall}分 · 完整度${research.scores.completeness}%`],["本地数据库",Data.DB_NAME],["离线缓存",$("#offline-state")?.textContent||"应用外壳缓存"]];
    $("#status-details").innerHTML=rows.map(([key,value])=>`<div><dt>${escapeHTML(key)}</dt><dd>${escapeHTML(value)}</dd></div>`).join("");
  }

  async function loadSymbol(symbol, force=false) {
    const normalized=Core.normalizeSymbol(symbol);
    if(!normalized){showToast("请输入有效的六位A股代码");return;}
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
    $$(".range-control button").forEach((button)=>button.addEventListener("click",()=>{state.technicalRange=Number(button.dataset.range);$$(".range-control button").forEach((item)=>item.classList.toggle("active",item===button));if(state.research)renderTechnicals(state.research);}));
    $$("#info-filters button").forEach((button)=>button.addEventListener("click",()=>{state.infoFilter=button.dataset.info;$$("#info-filters button").forEach((item)=>item.classList.toggle("active",item===button));if(state.research)renderInformation(state.research);}));
    const dialog=$("#status-dialog");$("#open-status").addEventListener("click",()=>dialog.showModal());$("#close-status").addEventListener("click",()=>dialog.close());dialog.addEventListener("click",(event)=>{if(event.target===dialog)dialog.close();});
    window.addEventListener("online",()=>{showToast("网络已恢复");if(state.research&&Data.shouldRefresh(state.research))loadSymbol(state.symbol,true);});
    window.addEventListener("offline",()=>setDataBanner("warning","当前离线，继续显示设备缓存"));
  }

  async function init() {
    setupEvents();setupServiceWorker();await renderQuickLists();await loadSymbol(state.symbol);
  }

  init().catch((error)=>{console.error(error);setDataBanner("error",`初始化失败：${error.message||error}`);setLoading(false);});
})();

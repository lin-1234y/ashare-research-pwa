const fs = require("node:fs");
const assert = require("node:assert/strict");

const html = fs.readFileSync("index.html", "utf8");
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
assert.deepEqual(duplicates, [], `duplicate ids: ${duplicates.join(", ")}`);

const resources = [...html.matchAll(/(?:src|href)="\.\/([^"?#]+)[^"]*"/g)].map((match) => match[1]);
resources.forEach((resource) => assert.ok(fs.existsSync(resource), `missing resource: ${resource}`));
JSON.parse(fs.readFileSync("manifest.webmanifest", "utf8"));

const serviceWorker = fs.readFileSync("service-worker.js", "utf8");
const app = fs.readFileSync("app.js", "utf8");
const data = fs.readFileSync("data.js", "utf8");
assert.match(serviceWorker, /ashare-research-[\s\S]*app-v33/);
assert.match(html, /id="information-reader-view"/);
assert.match(html, /id="information-document-check"/);
assert.match(app, /module-page-evidence/);
assert.match(app, /citation-page-text/);
assert.match(html, /app\.js\?v=33/);
assert.match(serviceWorker, /\.\/filings\.js/);
assert.match(serviceWorker, /\.\/vendor\/pdfjs\/pdf\.min\.mjs/);
assert.match(serviceWorker, /\.\/vendor\/pdfjs\/pdf\.worker\.min\.mjs/);
assert.doesNotMatch(serviceWorker, /pdf\.dfcfw\.com|H2_[A-Z0-9]+_1\.pdf/, "财报PDF不得进入应用壳缓存");
assert.match(data, /matchOfficialInformationItem/);
assert.match(data, /marginTrading/);
assert.match(data, /RPTA_WEB_RZRQ_GGMX/);
assert.match(data, /fetchMarginTrading\(symbol, count = 250\)/);
assert.match(app, /renderMarginTradingChart/);
assert.match(app, /margin-chart-tooltip/);
assert.match(html, /id="overview-quarter-profit-chart"/);
assert.match(html, /id="view-overview"[\s\S]*?class="section-block overview-terminal"[\s\S]*?class="research-hero laser-frame"/);
assert.match(html, /class="search-panel-head"/);
assert.match(html, /id="capital-dialog"/);
assert.match(app, /renderOverviewSnapshot/);
assert.match(app, /capital-total-card/);
assert.match(data, /RPT_HOLDERNUM_DET/);
assert.match(data, /RPT_SHAREBONUS_DET/);
assert.match(data, /RPTA_APP_IPOAPPLY/);
assert.match(data, /RPT_SEO_DETAIL/);
assert.match(data, /RPT_IPO_ALLOTMENT/);
assert.match(app, /location\.assign\(localHttpInformationLink\(item\)\)/);
assert.match(app, /information-pdf-input"\)\.click\(\)/);
assert.match(app, /用本地HTTP读取正文/);
[...serviceWorker.matchAll(/"\.\/([^"?#]*)"/g)].map((match) => match[1]).filter(Boolean)
  .forEach((resource) => assert.ok(fs.existsSync(resource), `missing service worker resource: ${resource}`));

console.log(`static check ok: ${ids.length} ids, ${resources.length} local resources`);

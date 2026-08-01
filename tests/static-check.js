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
assert.match(serviceWorker, /ashare-research-[\s\S]*app-v12/);
assert.match(serviceWorker, /\.\/filings\.js/);
assert.match(serviceWorker, /\.\/vendor\/pdfjs\/pdf\.min\.mjs/);
assert.match(serviceWorker, /\.\/vendor\/pdfjs\/pdf\.worker\.min\.mjs/);
assert.doesNotMatch(serviceWorker, /pdf\.dfcfw\.com|H2_[A-Z0-9]+_1\.pdf/, "财报PDF不得进入应用壳缓存");
[...serviceWorker.matchAll(/"\.\/([^"?#]*)"/g)].map((match) => match[1]).filter(Boolean)
  .forEach((resource) => assert.ok(fs.existsSync(resource), `missing service worker resource: ${resource}`));

console.log(`static check ok: ${ids.length} ids, ${resources.length} local resources`);

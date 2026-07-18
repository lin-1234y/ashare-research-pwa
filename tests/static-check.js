const fs = require("node:fs");
const assert = require("node:assert/strict");

const html = fs.readFileSync("index.html", "utf8");
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
assert.deepEqual(duplicates, [], `duplicate ids: ${duplicates.join(", ")}`);

const resources = [...html.matchAll(/(?:src|href)="\.\/([^"?#]+)[^"]*"/g)].map((match) => match[1]);
resources.forEach((resource) => assert.ok(fs.existsSync(resource), `missing resource: ${resource}`));
JSON.parse(fs.readFileSync("manifest.webmanifest", "utf8"));

console.log(`static check ok: ${ids.length} ids, ${resources.length} local resources`);

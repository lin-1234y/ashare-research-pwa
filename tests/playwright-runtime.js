const fs = require("node:fs");
const path = require("node:path");

function loadPlaywright() {
  const candidates = ["playwright", process.env.CODEX_PLAYWRIGHT_PATH].filter(Boolean);
  if (process.env.USERPROFILE) {
    const pnpmRoot = path.join(process.env.USERPROFILE, ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies", "node", "node_modules", ".pnpm");
    if (fs.existsSync(pnpmRoot)) {
      const bundled = fs.readdirSync(pnpmRoot).filter((name) => name.startsWith("playwright@")).sort().at(-1);
      if (bundled) candidates.push(path.join(pnpmRoot, bundled, "node_modules", "playwright"));
    }
  }
  for (const candidate of candidates) {
    try { return require(candidate); } catch { /* try the next configured runtime */ }
  }
  throw new Error("Playwright is not installed. Run npm install --save-dev playwright or set CODEX_PLAYWRIGHT_PATH.");
}

function browserExecutable() {
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(Boolean);
  const candidates = roots.flatMap((root) => [
    path.join(root, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(root, "Microsoft", "Edge", "Application", "msedge.exe")
  ]);
  return candidates.find((candidate) => fs.existsSync(candidate));
}

module.exports = { loadPlaywright, browserExecutable };

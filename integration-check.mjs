// Runs the SDK's tests with the newest version of each service's package, and writes what it found to a file.
// For .github/workflows/integrations.yml; node integration-check.mjs <report.json> [package ...] also works by hand.
// It changes node_modules only: run `npm ci` afterwards.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = import.meta.dirname;
const [out, ...only] = process.argv.slice(2);
if (!out) throw new Error("Where should the report go?");
const json = (f) => JSON.parse(readFileSync(f, "utf8"));
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
const temp = mkdtempSync(path.join(tmpdir(), "integration-check-"));

const dev = json(path.join(root, "package.json")).devDependencies;
const list = json(path.join(root, "guide/services.json"));
/** The AI SDK's packages belong together and are tried together. Each other service's package is tried by itself. */
const aiSdk = Object.keys(dev).filter((p) => p === "ai" || p.startsWith("@ai-sdk/") || p === "@openrouter/ai-sdk-provider");
const groups = new Map([["ai", aiSdk], ["@anthropic-ai/sdk", ["@anthropic-ai/sdk"]], ["openai", ["openai"]], ["@xdevplatform/xdk", ["@xdevplatform/xdk"]],
  ["@langchain/openai", ["@langchain/openai", "@langchain/core"]], ["@langchain/anthropic", ["@langchain/anthropic", "@langchain/core"]]]);
for (const s of list.services) if (s.wrap) groups.set(s.wrap.package, [s.wrap.package]);
for (const g of groups.keys()) if (only.length && !only.includes(g)) groups.delete(g);

/** The version the SDK's tests would load. */
function installed(name) {
  const f = path.join(root, "node_modules", name, "package.json");
  return existsSync(f) ? json(f).version : null;
}
const newest = new Map();
for (const name of new Set([...groups.values()].flat())) {
  try { newest.set(name, JSON.parse(run("npm", ["view", name, "version", "--json"]))); } catch { newest.set(name, null); }
}
const before = new Map([...newest.keys()].map((n) => [n, installed(n)]));

/** Nothing of a package runs while it's installed. --no-save also puts back what an earlier round changed. */
const install = (names) => run("npm", ["install", "--no-save", "--ignore-scripts", "--no-audit", "--no-fund", ...names.map((n) => `${n}@${newest.get(n)}`)]);

let round = 0;
/** Titles of failed tests with their first line; empty if all pass. Null if the tests didn't run. */
function failures() {
  const file = path.join(temp, `${++round}.json`);
  try { run("npx", ["vitest", "run", "--reporter=json", `--outputFile=${file}`]); } catch { /* the file says what failed */ }
  if (!existsSync(file)) return null;
  const r = json(file);
  if (!r.numTotalTests) return null;
  const first = (m) => String(m ?? "").replace(/\u001b\[[0-9;]*m/g, "").split("\n")[0].slice(0, 180);
  const found = [];
  for (const f of r.testResults) {
    const failed = f.assertionResults.filter((a) => a.status === "failed");
    for (const a of failed) found.push(`${a.fullName}: ${first(a.failureMessages[0])}`);
    if (f.status === "failed" && !failed.length) found.push(`${path.basename(f.name)} doesn't load: ${first(f.message)}`);
  }
  return found.length || r.success ? found : null;
}

const changed = [...groups].filter(([, names]) => names.every((n) => newest.get(n)) && names.some((n) => newest.get(n) !== before.get(n)));
const result = new Map();
const version = (g) => newest.get(g) ?? before.get(g) ?? null;
const say = (g, r, details = []) => { result.set(g, { name: g, version: version(g), result: r, details: details.slice(0, 8) }); console.log(`${g} ${version(g)}: ${r}`, ...details.slice(0, 8)); };

// Everything newest at once; in most weeks that is all there is to do.
let together = null;
try { if (changed.length) install(changed.flatMap(([, names]) => names)); if (changed.every(([g]) => installed(g) === newest.get(g))) together = failures(); } catch (err) { console.log("All at once couldn't be installed", String(err.stderr ?? err).slice(0, 500)); }
if (together?.length === 0) for (const g of groups.keys()) say(g, newest.get(g) ? "ok" : "unknown", newest.get(g) ? [] : ["npm didn't say which version is the newest"]);
else {
  // Something fails, so each is tried alone. First without any: if that fails too, it isn't the packages.
  console.log(`Trying ${changed.length} one by one`, together ?? "");
  run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
  const lock = new Map([...newest.keys()].map((n) => [n, installed(n)]));
  const usual = failures();
  for (const [g, names] of groups) {
    if (!names.every((n) => newest.get(n))) { say(g, "unknown", ["npm didn't say which version is the newest"]); continue; }
    if (usual === null || usual.length) { say(g, "unknown", ["The tests fail without any new package"]); continue; }
    // Compared again: "npm ci" may have put back an older version than was there at the start.
    if (names.every((n) => newest.get(n) === lock.get(n))) { say(g, "ok"); continue; }
    try { install(names); } catch (err) { say(g, "unknown", [`It couldn't be installed: ${/npm error (?!code)(.+)/.exec(String(err.stderr))?.[1] ?? "npm failed"}`]); continue; }
    if (installed(g) !== newest.get(g)) { say(g, "unknown", [`npm installed ${installed(g)} instead`]); continue; }
    const f = failures();
    if (f === null) say(g, "unknown", ["The tests didn't run"]);
    else say(g, f.length ? "problem" : "ok", f);
  }
}
writeFileSync(out, JSON.stringify({ packages: [...result.values()] }));
if (![...result.values()].some((r) => r.result !== "unknown")) {
  console.error("Nothing could be tested");
  process.exitCode = 1;
}
// GitHub tells the maintainers only about a run that fails.
if ([...result.values()].some((r) => r.result === "problem")) process.exitCode = 1;

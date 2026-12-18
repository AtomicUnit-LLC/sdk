// Refuses to publish until the decisions a release depends on have been made.
import { readFileSync } from "node:fs";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const { SDK_VERSION, DEFAULT_ENDPOINT } = await import("./dist/version.js");
const problems = [];
if (!DEFAULT_ENDPOINT?.startsWith("https://")) problems.push("DEFAULT_ENDPOINT in src/version.ts is not set to the production address");
if (SDK_VERSION !== pkg.version) problems.push(`src/version.ts says ${SDK_VERSION}, package.json says ${pkg.version}`);
if (!readFileSync("CHANGELOG.md", "utf8").includes(`## ${pkg.version}`)) problems.push(`CHANGELOG.md has no entry for ${pkg.version}`);
const skill = readFileSync("guide/SKILL.md", "utf8");
if (!skill.includes(`version: "${pkg.version}"`)) problems.push("SKILL.md is for a different version");
for (const p of problems) console.error(`- ${p}`);
process.exitCode = problems.length ? 1 : 0;

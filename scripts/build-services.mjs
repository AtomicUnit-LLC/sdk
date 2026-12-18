import { readFileSync, writeFileSync } from "node:fs";
import { servicesMarkdown } from "./services.mjs";

const at = (f) => new URL(`../guide/${f}`, import.meta.url);
writeFileSync(at("references/services.md"), servicesMarkdown(JSON.parse(readFileSync(at("services.json"), "utf8"))));
console.log("Wrote guide/references/services.md");

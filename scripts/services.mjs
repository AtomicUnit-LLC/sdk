// references/services.md in the guide, made from guide/services.json. `npm run services:build` writes it; a test checks it is current.

const RECORD_HEADINGS = [
  ["adapter", "Measured by the SDK", "Wrap the client where it is created. Nothing else to record."],
  ["usage", "Record with `recordUsage`", "After each successful call, in the app's own wrapper for the service. Use the id as `provider`, and only the metrics listed. Take quantities from the response, never from the text. If the response doesn't say, record `status: \"unknown\"` with `usage: []`."],
  ["cost", "Record with `recordCost`", "The service reports the price of each call. Record it once, with a `sourceId`, and never also with `recordUsage`."],
  ["revenue", "Payments", "Nothing to record: AtomicUnit observes what an app uses and spends, not what its customers pay."],
  ["fixed", "Fixed costs: nothing in code", "Billed as a monthly plan or for the whole account. The owner enters the bill under Fixed costs in AtomicUnit. List it in `atomicunit.json` as `\"fixed cost\"`."],
];

const cell = (s) => s.replaceAll("|", "\\|").replaceAll("\n", " ");
const code = (s) => `\`${s}\``;

/** references/services.md, made from the list. */
export function servicesMarkdown(list) {
  const out = [
    "# Services",
    "",
    `<!-- Made from services.json by \`npm run services:build\`. Don't edit. -->`,
    "",
    `The paid services AtomicUnit knows, checked on ${list.checked_on}. The same list is in \`services.json\` next to \`SKILL.md\`.`,
    "",
    "For each paid service the app uses, find it here by package or name, and record it under its id with the metrics shown, so every app reports it the same way. Name it by that id in `atomicunit.json` under `services`. A service that isn't here can still be recorded: choose a short lowercase id and metric names, and say so in `atomicunit.json`.",
    "",
    "Prices aren't in this list. AtomicUnit has list prices for some services; the owner adds a price once for the rest, and until then costs show as \"not priced\", never as zero.",
  ];
  for (const [record, heading, how] of RECORD_HEADINGS) {
    const services = list.services.filter((s) => s.record === record);
    if (!services.length) continue;
    if (record === "usage") {
      out.push("", "## Measured with `wrap`", "", "Wrap the official client where it is created, such as `atomicunit.wrap(\"groq\", new Groq())`, and don't record its calls by hand as well: they would count twice. Calls under \"Shown as not measured\" appear in AtomicUnit without a cost. Those under \"Not shown\" don't appear at all: if the app uses them, or calls the service without this package, record them by hand under the same id, as the sections below say. `openai` as the package means the service is called with OpenAI's client, pointed at its address.");
      out.push("", "| Service | Id | Wrap | Package | Measured calls | What is counted | Shown as not measured | Not shown |", "|---|---|---|---|---|---|---|---|");
      for (const s of list.services) if (s.wrap) out.push(`| ${cell(s.name)} | ${code(s.id)} | ${code(`wrap("${s.wrap.as}", client)`)} | ${code(s.wrap.package)} | ${cell(s.wrap.calls)} | ${cell(s.wrap.counts)} | ${cell(s.wrap.gaps ?? "—")} | ${cell(s.wrap.unseen ?? "—")} |`);
    }
    out.push("", `## ${heading}`, "", how);
    if (record === "usage") {
      for (const s of services) {
        out.push("", `### ${s.name}: ${code(s.id)}`, "");
        out.push(`${s.packages.length ? `Packages: ${s.packages.map(code).join(", ")}. ` : ""}${s.pricing_url ? `[Prices](${s.pricing_url})` : "No pricing page found"}.`);
        out.push("", "| Metric | Unit | `modelId` | Quantity |", "|---|---|---|---|");
        for (const u of s.usage ?? []) out.push(`| ${code(u.metric)} | ${cell(u.unit)} | ${cell(u.model_id)} | ${cell(u.quantity)} |`);
        if (s.note) out.push("", s.note);
      }
    } else {
      const extra = record === "cost" ? "Amount" : "Note";
      out.push("", `| Service | Id | Packages | ${extra} |`, "|---|---|---|---|");
      for (const s of services) {
        const text = record === "cost" ? [s.cost, s.note].filter(Boolean).join(". ") : (s.note ?? "");
        out.push(`| ${s.pricing_url ? `[${cell(s.name)}](${s.pricing_url})` : cell(s.name)} | ${code(s.id)} | ${s.packages.map(code).join(", ") || "—"} | ${cell(text)} |`);
      }
    }
  }
  out.push("", "## Frameworks", "", "| Package | What to do |", "|---|---|");
  for (const f of list.frameworks) out.push(`| ${code(f.package)} (${cell(f.name)}) | ${cell(f.note)} |`);
  return `${out.join("\n")}\n`;
}

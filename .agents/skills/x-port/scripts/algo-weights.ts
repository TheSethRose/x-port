#!/usr/bin/env bun
// Re-reads the For You ranking parameters from xai-org/x-algorithm and prints what changed
// against the saved snapshot (weights.json, next to this file).
//
//   bun algo-weights.ts            show changes since the snapshot
//   bun algo-weights.ts --update   show changes, then save the new snapshot
//   bun algo-weights.ts --list     print the values cited in references/algorithm.md

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "xai-org/x-algorithm";
const FILES = ["home-mixer/params/param.rs", "vm-ranker/params.rs"];
const HEADERS = { "User-Agent": "x-port-skill" };
const SNAPSHOT = join(dirname(fileURLToPath(import.meta.url)), "weights.json");

// Parameters that references/algorithm.md quotes. Changes to these are printed first.
const CITED = /Weight(Boost)?$|^ColdStart|^AuthorDiversity|^EnableAuthorDiversity$|OonWeightFactor$|^EnablePhoenixOonReplies$/;

type Params = Record<string, string>;
type Snapshot = { commit: string | null; checked: string; files: Record<string, Params> };

function parse(source: string): Params {
  const out: Params = {};
  const re = /param!\(\s*(\w+)\s*,\s*[^,]+?\s*,\s*"[^"]*"\s*,\s*([\s\S]*?)\s*,?\s*\);/g;
  for (const m of source.matchAll(re)) out[m[1]] = m[2].replace(/\s+/g, " ");
  return out;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

async function headCommit(): Promise<string | null> {
  try {
    const body = JSON.parse(await fetchText(`https://api.github.com/repos/${REPO}/commits/main`));
    return typeof body.sha === "string" ? body.sha.slice(0, 7) : null;
  } catch {
    return null;
  }
}

const args = new Set(process.argv.slice(2));
const files: Record<string, Params> = {};
for (const f of FILES) {
  files[f] = parse(await fetchText(`https://raw.githubusercontent.com/${REPO}/main/${f}`));
  if (Object.keys(files[f]).length === 0) {
    console.error(`no parameters parsed from ${f}: the file moved or its format changed`);
    process.exit(1);
  }
}
const now: Snapshot = { commit: await headCommit(), checked: new Date().toLocaleDateString("en-CA"), files };

if (args.has("--list")) {
  for (const f of FILES)
    for (const [k, v] of Object.entries(files[f])) if (CITED.test(k)) console.log(`${k} = ${v}  (${f})`);
  process.exit(0);
}

if (!existsSync(SNAPSHOT)) {
  writeFileSync(SNAPSHOT, JSON.stringify(now, null, 2) + "\n");
  console.log(`no snapshot yet; saved one at commit ${now.commit ?? "unknown"}`);
  process.exit(0);
}

const old = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as Snapshot;
const lines: { cited: boolean; text: string }[] = [];
for (const f of FILES) {
  const a = old.files[f] ?? {}, b = files[f];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[k] === b[k]) continue;
    const text = !(k in a) ? `added   ${k} = ${b[k]}` : !(k in b) ? `removed ${k} (was ${a[k]})` : `changed ${k}: ${a[k]} -> ${b[k]}`;
    lines.push({ cited: CITED.test(k), text: `${text}  (${f})` });
  }
}

console.log(`snapshot ${old.commit ?? "unknown"} (${old.checked}) -> main ${now.commit ?? "unknown"} (${now.checked})`);
if (!lines.length) console.log("no parameter changes");
const cited = lines.filter((l) => l.cited), rest = lines.filter((l) => !l.cited);
if (cited.length) console.log(`cited in algorithm.md:\n${cited.map((l) => "  " + l.text).join("\n")}`);
if (rest.length) console.log(`other:\n${rest.map((l) => "  " + l.text).join("\n")}`);

if (args.has("--update")) {
  writeFileSync(SNAPSHOT, JSON.stringify(now, null, 2) + "\n");
  console.log("snapshot saved");
} else if (lines.length) {
  console.log("run with --update to save, then edit references/algorithm.md to match");
}

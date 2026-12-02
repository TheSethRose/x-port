// X-Port self-update: a daily look at the latest GitHub release, and a signed swap of the program
// and the unpacked extension folder in place. State lives in update.json next to the database:
// checked_at, latest, error, off. A repo checkout never applies an update.

import { createHash, createPublicKey, verify } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { VERSION, dbPath, versionAtLeast } from "./sync.ts";

// Raw Ed25519 public key, base64. Its private half signs every release zip in CI.
export const PUBLIC_KEY = "/KIGMDkq67NPGjeSuswdWs5c/Z2Vc4eNj0ze4NcgC3Q=";
const RELEASE_URL = "https://api.github.com/repos/TheSethRose/x-port/releases/latest";
// Generic on purpose: the check sends nothing about this machine or its user.
const USER_AGENT = "x-port-updater";
const CHECK_EVERY = 86400, LOCK_STALE_MS = 600_000;
const MAX_ZIP = 300 * 1024 * 1024, MAX_UNZIPPED = 600 * 1024 * 1024;
const VERSION_RE = /^\d+(\.\d+)*$/;
// The fixed DER header that turns a raw Ed25519 key into the SPKI form node:crypto reads.
const SPKI = Buffer.from("302a300506032b6570032100", "hex");
const now = () => Math.floor(Date.now() / 1000);

export type UpdateState = { checked_at: number; latest: string | null; error: string | null; off: boolean };
export type Release = { version: string; assets: Record<string, string> };
export type Applied = { ok: true; updated: boolean; from: string; version: string };
// Everything a test replaces. The command line and the host pass none of it.
export type Options = { key?: string; api?: string; installDir?: string; current?: string; platform?: string;
  arch?: string; rename?: typeof renameSync };

// ---------- state ----------

export function statePath(): string {
  return join(dirname(dbPath()), "update.json");
}
export function readState(): UpdateState {
  let s: any = {};
  try { s = JSON.parse(readFileSync(statePath(), "utf8")) ?? {}; } catch { /* no file yet */ }
  return { checked_at: Number(s.checked_at) || 0,
    latest: typeof s.latest === "string" && VERSION_RE.test(s.latest) ? s.latest : null,
    error: typeof s.error === "string" ? s.error : null, off: s.off === true };
}
export function writeState(patch: Partial<UpdateState>): UpdateState {
  const s = { ...readState(), ...patch };
  mkdirSync(dirname(statePath()), { recursive: true });
  writeFileSync(statePath(), JSON.stringify(s) + "\n");
  return s;
}

export const newer = (v: unknown, than: string) => versionAtLeast(v, than) && !versionAtLeast(than, v as string);
export const updateDue = (s = readState(), t = now()) => !s.off && t - s.checked_at >= CHECK_EVERY;
export const isRepo = () => /\.(ts|tsx|js|mjs|cjs)$/.test(String(Bun.main ?? ""));
const programName = (platform: string) => (platform === "win32" ? "xport.exe" : "xport");
const oldName = (program: string) => program.replace(/^xport/, "xport.old");

// The installers put the program and extension/ in one folder, which is where the program runs from.
function installDir(): string {
  return dirname(realpathSync(process.execPath));
}
function canApply(): boolean {
  try { return !isRepo() && existsSync(join(installDir(), "extension", "manifest.json")); } catch { return false; }
}
// What a panel reply carries. Reads update.json only, never the network.
export function updateInfo() {
  return { current: VERSION, latest: readState().latest, can_apply: canApply() };
}

// ---------- release lookup ----------

export function assetName(platform: string, arch: string): string {
  const os = ({ darwin: "mac", linux: "linux", win32: "windows" } as Record<string, string>)[platform];
  const name = `xport-${os}-${arch}.zip`;
  if (!["xport-mac-arm64.zip", "xport-mac-x64.zip", "xport-linux-x64.zip", "xport-windows-x64.zip"].includes(name)) {
    throw new Error(`no release is built for ${platform} ${arch}`);
  }
  return name;
}

async function fetchRelease(api: string): Promise<Release> {
  const r = await fetch(api, { headers: { "User-Agent": USER_AGENT, Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(10_000) });
  if (r.status === 404) throw new Error("no release is published yet");
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  const j: any = await r.json();
  const version = String(j?.tag_name ?? "").replace(/^v/, "");
  if (!VERSION_RE.test(version)) throw new Error("the latest release has no version tag");
  const assets: Record<string, string> = {};
  for (const a of Array.isArray(j?.assets) ? j.assets : []) {
    if (typeof a?.name === "string" && typeof a?.browser_download_url === "string") assets[a.name] = a.browser_download_url;
  }
  return { version, assets };
}

// Records the result either way, so a failure is not retried on every message.
export async function checkUpdate(api = RELEASE_URL): Promise<Release> {
  try {
    const rel = await fetchRelease(api);
    writeState({ checked_at: now(), latest: rel.version, error: null });
    return rel;
  } catch (e: any) {
    writeState({ checked_at: now(), error: String(e?.message ?? e).slice(0, 200) });
    throw e;
  }
}

async function download(url: string, max: number): Promise<Uint8Array> {
  const r = await fetch(url, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(600_000) });
  const name = url.split("/").pop();
  if (!r.ok) throw new Error(`download failed (${r.status}): ${name}`);
  if (Number(r.headers.get("content-length") ?? 0) > max) throw new Error(`download is too large: ${name}`);
  const body = new Uint8Array(await r.arrayBuffer());
  if (body.length > max) throw new Error(`download is too large: ${name}`);
  return body;
}

// ---------- signature ----------

// The exact text CI signs for one zip. The version and the name are inside it, so a signature
// cannot be moved to another release or another system's zip.
export const signedText = (version: string, zipname: string, sha256: string) =>
  `x-port\n${version}\n${zipname}\n${sha256}\n`;

// Throws unless the key signed exactly this zip, under the name asked for, for this release, and
// the release is newer than the installed one. An old or renamed zip therefore never passes.
export function verifyRelease(x: { version: string; zipname: string; zip: Uint8Array; sig: string;
  current?: string; key?: string }) {
  const current = x.current ?? VERSION;
  if (!newer(x.version, current)) throw new Error(`release ${x.version} is not newer than ${current}`);
  const sig = Buffer.from(x.sig.trim(), "base64"), raw = Buffer.from(x.key ?? PUBLIC_KEY, "base64");
  if (sig.length !== 64 || raw.length !== 32) throw new Error("bad signature");
  const key = createPublicKey({ key: Buffer.concat([SPKI, raw]), format: "der", type: "spki" });
  const sha = createHash("sha256").update(x.zip).digest("hex");
  if (!verify(null, Buffer.from(signedText(x.version, x.zipname, sha)), key, sig)) {
    throw new Error("the signature does not match this release");
  }
}

// ---------- zip ----------

// A small reader for the release zips: stored and deflated entries only. Anything that could
// write outside the target folder is refused, as are symlinks, encryption and zip64.
export function unzip(zip: Uint8Array): { name: string; data: Buffer | null }[] {
  const b = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (b.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error("not a zip file");
  const count = b.readUInt16LE(end + 10);
  let p = b.readUInt32LE(end + 16), total = 0;
  if (count === 0xffff || p === 0xffffffff) throw new Error("zip64 is not supported");
  const out: { name: string; data: Buffer | null }[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw new Error("bad zip directory");
    const flags = b.readUInt16LE(p + 8), method = b.readUInt16LE(p + 10);
    const csize = b.readUInt32LE(p + 20), usize = b.readUInt32LE(p + 24), nameLen = b.readUInt16LE(p + 28);
    const mode = b.readUInt32LE(p + 38) >>> 16, local = b.readUInt32LE(p + 42);
    // Windows tools may write backslashes.
    const name = b.toString("utf8", p + 46, p + 46 + nameLen).replace(/\\/g, "/");
    p += 46 + nameLen + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    const parts = name.replace(/\/$/, "").split("/");
    if (!name || /^\/|[:\0]/.test(name) || parts.some((s) => !s || s === "." || s === "..")) {
      throw new Error(`unsafe path in zip: ${name}`);
    }
    if ((mode & 0o170000) === 0o120000) throw new Error(`symlink in zip: ${name}`);
    if (name.endsWith("/")) { out.push({ name: parts.join("/"), data: null }); continue; }
    if (flags & 1 || (method !== 0 && method !== 8)) throw new Error(`unsupported zip entry: ${name}`);
    if (csize === 0xffffffff || usize === 0xffffffff || local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50) {
      throw new Error(`bad zip entry: ${name}`);
    }
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    total += usize;
    if (start + csize > b.length || total > MAX_UNZIPPED) throw new Error(`bad zip entry: ${name}`);
    const raw = b.subarray(start, start + csize);
    const data = method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1) });
    if (data.length !== usize) throw new Error(`bad zip entry: ${name}`);
    out.push({ name, data });
  }
  return out;
}

function extract(zip: Uint8Array, dir: string) {
  for (const e of unzip(zip)) {
    const path = join(dir, ...e.name.split("/"));
    mkdirSync(e.data ? dirname(path) : path, { recursive: true });
    if (e.data) writeFileSync(path, e.data);
  }
}

// ---------- swap ----------

// One update at a time. A lock left by a killed run is taken over after ten minutes.
function lock(dir: string): () => void {
  const path = join(dir, "update.lock");
  for (let attempt = 0; ; attempt++) {
    try {
      closeSync(openSync(path, "wx"));
      return () => { try { rmSync(path, { force: true }); } catch { /* the next run takes it over */ } };
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
      let stale = true;
      try { stale = Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS; } catch { /* gone already */ }
      if (attempt || !stale) throw new Error("another update is running");
      rmSync(path, { force: true });
    }
  }
}

// The old program cannot be deleted on Windows while it still runs, so a later run removes it.
function cleanLeftovers(dir: string, program: string) {
  const names = ["extension.old", oldName(program)];
  try { names.push(...readdirSync(dir).filter((n) => n.startsWith(".update-"))); } catch { /* nothing to list */ }
  for (const n of names) {
    try { rmSync(join(dir, n), { recursive: true, force: true }); } catch { /* still in use */ }
  }
}

// Renames only, all on one volume. The running program is renamed, never overwritten: Windows
// refuses to overwrite a running program but lets it be renamed. Any failure undoes every step.
export function swapInstall(dir: string, staged: string, program: string, rename: typeof renameSync = renameSync) {
  const moves: [string, string][] = [
    [join(dir, "extension"), join(dir, "extension.old")],
    [join(staged, "extension"), join(dir, "extension")],
    [join(dir, program), join(dir, oldName(program))],
    [join(staged, program), join(dir, program)],
  ];
  const done: [string, string][] = [];
  try {
    if (process.platform !== "win32") chmodSync(join(staged, program), 0o755);
    for (const m of moves) { rename(m[0], m[1]); done.push(m); }
  } catch (e: any) {
    for (const [from, to] of done.reverse()) {
      try { renameSync(to, from); } catch { /* keep undoing the rest */ }
    }
    throw new Error(`could not replace the installed files (${e?.message ?? e}). Nothing was changed.`
      + (process.platform === "win32" ? " Close the browser, then run: xport update" : ""));
  }
}

// Downloads, verifies and swaps. `release` skips the lookup when the caller already has it.
export async function applyUpdate(o: Options = {}, release?: Release): Promise<Applied> {
  if (!o.installDir && isRepo()) throw new Error("this is a repo checkout; update it with git pull");
  const dir = o.installDir ?? installDir(), current = o.current ?? VERSION;
  const platform = o.platform ?? process.platform, program = programName(platform);
  if (!existsSync(join(dir, "extension", "manifest.json")) || !existsSync(join(dir, program))) {
    throw new Error(`X-Port is not installed in ${dir}; run the installer from the release zip`);
  }
  const unlock = lock(dir);
  let tmp = "";
  try {
    cleanLeftovers(dir, program);
    const rel = release ?? await checkUpdate(o.api);
    if (!newer(rel.version, current)) return { ok: true, updated: false, from: current, version: current };
    const zipname = assetName(platform, o.arch ?? process.arch);
    const zipUrl = rel.assets[zipname], sigUrl = rel.assets[`${zipname}.sig`];
    if (!zipUrl) throw new Error(`release ${rel.version} has no ${zipname}`);
    if (!sigUrl) throw new Error(`release ${rel.version} is not signed (${zipname}.sig is missing)`);
    const zip = await download(zipUrl, MAX_ZIP);
    const sig = new TextDecoder().decode(await download(sigUrl, 1024));
    verifyRelease({ version: rel.version, zipname, zip, sig, current, key: o.key });
    // Staged inside the install folder, so the swap is a set of renames on one volume.
    tmp = mkdtempSync(join(dir, ".update-"));
    extract(zip, tmp);
    let staged: unknown = null;
    try { staged = JSON.parse(readFileSync(join(tmp, "extension", "manifest.json"), "utf8"))?.version; } catch { /* reported below */ }
    if (staged !== rel.version || !existsSync(join(tmp, program))) {
      throw new Error(`release ${rel.version} does not hold a matching program and extension`);
    }
    swapInstall(dir, tmp, program, o.rename);
    cleanLeftovers(dir, program);
    return { ok: true, updated: true, from: current, version: rel.version };
  } finally {
    if (tmp) { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* the next run removes it */ } }
    unlock();
  }
}

// ---------- command ----------

// xport update [--check] [--yes] [--json] [--quiet] | --off | --on
export async function cmdUpdate(x: any, o: Options = {}) {
  const f = x.flags, quiet = !!f.quiet;
  if (f.off || f.on) {
    writeState({ off: !!f.off });
    return console.log(`daily update check: ${f.off ? "off" : "on"}`);
  }
  const repo = !o.installDir && isRepo(), current = o.current ?? VERSION;
  if (f.check && !repo) {
    // The daily check is also when a finished update's leftovers are removed.
    try { const dir = o.installDir ?? installDir(), unlock = lock(dir); cleanLeftovers(dir, programName(process.platform)); unlock(); } catch { /* an update is running */ }
  }
  let rel: Release;
  try { rel = await checkUpdate(o.api); } catch (e) { if (quiet) return; throw e; }
  const available = newer(rel.version, current);
  // Like prune: --json without --yes reports and changes nothing.
  if (f.check || !available || repo || (f.json && !f.yes)) {
    if (quiet) return;
    if (f.json) return console.log(JSON.stringify({ current, latest: rel.version, available, can_apply: !repo }));
    if (!available) return console.log(`xport ${current} is up to date`);
    return console.log(`update available: ${current} -> ${rel.version} (${repo ? "git pull" : "run: xport update"})`);
  }
  if (!f.yes) {
    const ok = prompt(`update ${current} -> ${rel.version}? y/N`);
    if (!ok || !ok.trim().toLowerCase().startsWith("y")) return console.log("aborted");
  }
  const r = await applyUpdate(o, rel);
  if (f.json) return console.log(JSON.stringify(r));
  console.log(`updated ${r.from} -> ${r.version}. Open the X-Port panel to reload the extension, then refresh open X tabs.`);
}

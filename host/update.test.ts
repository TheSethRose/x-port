// Self-update tests. No network: releases are served from this process, signed with a throwaway key.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { VERSION } from "./sync.ts";
import { removeTemp } from "./testkit.ts";
import { applyUpdate, assetName, newer, readState, signedText, swapInstall, unzip, updateDue, verifyRelease,
  writeState } from "./update.ts";

const BUN = process.execPath, SCRIPT = join(import.meta.dir, "xport.ts");
const PROGRAM = process.platform === "win32" ? "xport.exe" : "xport";
const ZIP = assetName(process.platform, process.arch);

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = (publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(12).toString("base64");
  const signZip = (version: string, name: string, zip: Uint8Array) =>
    sign(null, Buffer.from(signedText(version, name, createHash("sha256").update(zip).digest("hex"))), privateKey).toString("base64");
  return { key, signZip };
}
const KEY = keypair();

type Entry = { name: string; data?: string; method?: number; mode?: number };
function makeZip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), raw = Buffer.from(e.data ?? ""), method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(method, 10);
    head.writeUInt32LE(body.length, 20); head.writeUInt32LE(raw.length, 24); head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(((e.mode ?? 0o100644) << 16) >>> 0, 38); head.writeUInt32LE(offset, 42);
    locals.push(local, name, body); central.push(head, name);
    offset += 30 + name.length + body.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
const releaseZip = (version: string, extra: Entry[] = []) => makeZip([
  { name: PROGRAM, data: `program ${version}` }, { name: "extension/" },
  { name: "extension/manifest.json", data: JSON.stringify({ version }) },
  { name: "extension/panel.js", data: `panel ${version}`, method: 0 }, ...extra]);

const temps: string[] = [];
afterEach(async () => { for (const t of temps.splice(0)) await removeTemp(t); });
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "xport-update-"));
  temps.push(dir);
  process.env.XPORT_DB = join(dir, "xport.db");
  return dir;
}
// An installed copy at `version`: the program and the extension in one folder.
function install(version = "1.0.0"): string {
  const dir = join(temp(), "install");
  mkdirSync(join(dir, "extension"), { recursive: true });
  writeFileSync(join(dir, PROGRAM), `program ${version}`);
  writeFileSync(join(dir, "extension", "manifest.json"), JSON.stringify({ version }));
  return dir;
}
const installed = (dir: string) => ({ program: readFileSync(join(dir, PROGRAM), "utf8"),
  extension: JSON.parse(readFileSync(join(dir, "extension", "manifest.json"), "utf8")).version,
  files: readdirSync(dir).sort() });

// A stand-in for GitHub: the latest release and its files.
let server: ReturnType<typeof Bun.serve>;
let release: { tag: string; files: Record<string, Uint8Array | string> } = { tag: "v2.0.0", files: {} };
beforeAll(() => {
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
    const path = new URL(req.url).pathname, base = `http://127.0.0.1:${server.port}`;
    if (path === "/latest") {
      return Response.json({ tag_name: release.tag,
        assets: Object.keys(release.files).map((name) => ({ name, browser_download_url: `${base}/dl/${name}` })) });
    }
    const file = release.files[path.replace("/dl/", "")];
    return file === undefined ? new Response("no", { status: 404 }) : new Response(file);
  } });
});
afterAll(() => server.stop(true));
function publish(version: string, zip: Uint8Array, sig: string | null = KEY.signZip(version, ZIP, zip)) {
  release = { tag: `v${version}`, files: sig === null ? { [ZIP]: zip } : { [ZIP]: zip, [`${ZIP}.sig`]: sig + "\n" } };
  return { api: `http://127.0.0.1:${server.port}/latest`, key: KEY.key, current: "1.0.0" };
}

describe("versions and files", () => {
  test("newer is strict", () => {
    expect(newer("1.2.0", "1.1.9")).toBe(true);
    expect(newer("1.10.0", "1.9.0")).toBe(true);
    expect(newer("1.1.0", "1.1.0")).toBe(false);
    expect(newer("1.1", "1.1.0")).toBe(false);
    expect(newer("1.0.9", "1.1.0")).toBe(false);
    expect(newer("v2", "1.0.0")).toBe(false);
    expect(newer(null, "1.0.0")).toBe(false);
  });

  test("each system gets its own zip", () => {
    expect(assetName("darwin", "arm64")).toBe("xport-mac-arm64.zip");
    expect(assetName("darwin", "x64")).toBe("xport-mac-x64.zip");
    expect(assetName("linux", "x64")).toBe("xport-linux-x64.zip");
    expect(assetName("win32", "x64")).toBe("xport-windows-x64.zip");
    expect(() => assetName("linux", "arm64")).toThrow(/no release/);
    expect(() => assetName("freebsd", "x64")).toThrow(/no release/);
  });
});

describe("signature", () => {
  const zip = releaseZip("2.0.0"), sig = KEY.signZip("2.0.0", ZIP, zip);
  const base = { version: "2.0.0", zipname: ZIP, zip, sig, current: "1.0.0", key: KEY.key };

  test("a signed, newer release passes", () => {
    expect(() => verifyRelease(base)).not.toThrow();
  });
  test("another key, a changed zip, another name or another version fail", () => {
    expect(() => verifyRelease({ ...base, key: keypair().key })).toThrow(/signature/);
    expect(() => verifyRelease({ ...base, key: undefined })).toThrow(/signature/);
    const changed = Buffer.from(zip); changed[40] ^= 1;
    expect(() => verifyRelease({ ...base, zip: changed })).toThrow(/signature/);
    expect(() => verifyRelease({ ...base, zipname: "xport-other.zip" })).toThrow(/signature/);
    // An old signed zip offered again under a newer tag.
    expect(() => verifyRelease({ ...base, version: "3.0.0" })).toThrow(/signature/);
    expect(() => verifyRelease({ ...base, sig: "" })).toThrow(/bad signature/);
    expect(() => verifyRelease({ ...base, sig: "not base64 at all" })).toThrow(/bad signature/);
  });
  test("an equal or older release is refused even when signed", () => {
    expect(() => verifyRelease({ ...base, current: "2.0.0" })).toThrow(/not newer/);
    expect(() => verifyRelease({ ...base, current: "2.0.1" })).toThrow(/not newer/);
  });
});

describe("zip reader", () => {
  test("reads stored and deflated entries and folders", () => {
    const got = unzip(makeZip([{ name: "a/" }, { name: "a/b.txt", data: "hello ".repeat(500) },
      { name: "c\\d.txt", data: "stored", method: 0 }, { name: "empty" }]));
    expect(got.map((e) => e.name)).toEqual(["a", "a/b.txt", "c/d.txt", "empty"]);
    expect(got[0].data).toBeNull();
    expect(got[1].data!.toString()).toBe("hello ".repeat(500));
    expect(got[2].data!.toString()).toBe("stored");
    expect(got[3].data!.length).toBe(0);
  });
  test("refuses paths that leave the folder, symlinks and other formats", () => {
    for (const name of ["../x", "a/../../x", "/etc/x", "C:/x", "a\\..\\x", "a//x", "./x"]) {
      expect(() => unzip(makeZip([{ name, data: "x" }]))).toThrow(/unsafe path/);
    }
    expect(() => unzip(makeZip([{ name: "link", data: "/etc/passwd", mode: 0o120777 }]))).toThrow(/symlink/);
    expect(() => unzip(makeZip([{ name: "x", data: "x", method: 12 }]))).toThrow(/unsupported/);
    expect(() => unzip(Buffer.from("this is not a zip file at all"))).toThrow(/not a zip/);
  });
});

describe("swap", () => {
  function staged(dir: string, withProgram = true): string {
    const stage = join(dir, ".update-test");
    mkdirSync(join(stage, "extension"), { recursive: true });
    writeFileSync(join(stage, "extension", "manifest.json"), JSON.stringify({ version: "2.0.0" }));
    if (withProgram) writeFileSync(join(stage, PROGRAM), "program 2.0.0");
    return stage;
  }
  test("moves the new files in and keeps the old ones beside them", () => {
    const dir = install();
    swapInstall(dir, staged(dir), PROGRAM);
    expect(installed(dir)).toMatchObject({ program: "program 2.0.0", extension: "2.0.0" });
    expect(readFileSync(join(dir, PROGRAM.replace("xport", "xport.old")), "utf8")).toBe("program 1.0.0");
    expect(existsSync(join(dir, "extension.old", "manifest.json"))).toBe(true);
  });
  test("a failure at any step puts everything back", () => {
    for (let failAt = 0; failAt < 4; failAt++) {
      const dir = install(), before = installed(dir);
      let n = 0;
      const rename = ((a: string, b: string) => {
        if (n++ === failAt) throw new Error("file is in use");
        renameSync(a, b);
      }) as typeof renameSync;
      expect(() => swapInstall(dir, staged(dir), PROGRAM, rename)).toThrow(/Nothing was changed/);
      expect(installed(dir)).toEqual({ ...before, files: [...before.files, ".update-test"].sort() });
    }
    const dir = install();
    expect(() => swapInstall(dir, staged(dir, false), PROGRAM)).toThrow(/Nothing was changed/);
    expect(installed(dir)).toMatchObject({ program: "program 1.0.0", extension: "1.0.0" });
  });
});

describe("daily check", () => {
  test("due after a day, never when off", () => {
    const s = { checked_at: 1000, latest: null, error: null, off: false };
    expect(updateDue(s, 1000 + 86399)).toBe(false);
    expect(updateDue(s, 1000 + 86400)).toBe(true);
    expect(updateDue({ ...s, off: true }, 1000 + 999999)).toBe(false);
    expect(updateDue({ ...s, checked_at: 0 }, 2_000_000_000)).toBe(true);
  });
  test("update.json keeps what it is not told to change", () => {
    temp();
    expect(readState()).toEqual({ checked_at: 0, latest: null, error: null, off: false });
    writeState({ checked_at: 5, latest: "2.0.0" });
    expect(writeState({ off: true })).toEqual({ checked_at: 5, latest: "2.0.0", error: null, off: true });
    writeState({ latest: "not a version" as any });
    expect(readState().latest).toBeNull();
  });
});

describe("apply", () => {
  test("installs a signed release and leaves nothing behind", async () => {
    const dir = install();
    mkdirSync(join(dir, ".update-old"));
    mkdirSync(join(dir, "extension.old"));
    const r = await applyUpdate({ ...publish("2.0.0", releaseZip("2.0.0")), installDir: dir });
    expect(r).toEqual({ ok: true, updated: true, from: "1.0.0", version: "2.0.0" });
    expect(installed(dir)).toEqual({ program: "program 2.0.0", extension: "2.0.0", files: ["extension", PROGRAM].sort() });
    expect(readFileSync(join(dir, "extension", "panel.js"), "utf8")).toBe("panel 2.0.0");
    expect(readState()).toMatchObject({ latest: "2.0.0", error: null });
    // The same release again is not an update.
    expect(await applyUpdate({ ...publish("2.0.0", releaseZip("2.0.0")), installDir: dir, current: "2.0.0" }))
      .toMatchObject({ updated: false, version: "2.0.0" });
  });

  test("refuses anything unsigned, tampered or mismatched, and changes nothing", async () => {
    const zip = releaseZip("2.0.0");
    // Each case in turn, with its own release on the server.
    const run = async (make: () => ReturnType<typeof publish>, error: RegExp) => {
      const dir = install(), before = installed(dir);
      await expect(applyUpdate({ ...make(), installDir: dir })).rejects.toThrow(error);
      expect(installed(dir)).toEqual(before);
    };
    await run(() => publish("2.0.0", zip, null), /not signed/);
    await run(() => publish("2.0.0", zip, KEY.signZip("2.0.0", ZIP, releaseZip("2.0.1"))), /signature/);
    await run(() => publish("2.0.0", zip, keypair().signZip("2.0.0", ZIP, zip)), /signature/);
    await run(() => publish("3.0.0", zip, KEY.signZip("2.0.0", ZIP, zip)), /signature/);
    await run(() => publish("2.5.0", zip), /matching program and extension/);
    await run(() => publish("2.0.0", makeZip([{ name: "../evil", data: "x" }])), /unsafe path/);
  });

  test("rolls back when a file cannot be replaced, and refuses a second run", async () => {
    const dir = install(), before = installed(dir);
    let n = 0, second: Promise<unknown> | null = null;
    const rename = ((a: string, b: string) => {
      // While this run holds the lock, another one is turned away.
      second ??= applyUpdate({ ...opts, installDir: dir }).catch((e) => e);
      if (n++ === 2) throw new Error("file is in use");
      renameSync(a, b);
    }) as typeof renameSync;
    const opts = publish("2.0.0", releaseZip("2.0.0"));
    await expect(applyUpdate({ ...opts, installDir: dir, rename })).rejects.toThrow(/Nothing was changed/);
    expect(String(await second)).toMatch(/another update is running/);
    expect(installed(dir)).toEqual(before);
    // The lock is gone, so the next run works.
    expect(await applyUpdate({ ...opts, installDir: dir })).toMatchObject({ updated: true });
  });

  test("a folder that is not an install is left alone", async () => {
    const dir = temp();
    await expect(applyUpdate({ ...publish("2.0.0", releaseZip("2.0.0")), installDir: dir })).rejects.toThrow(/not installed/);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("host and command line", () => {
  function frame(obj: any): Uint8Array {
    const body = new TextEncoder().encode(JSON.stringify(obj));
    const out = new Uint8Array(4 + body.length);
    new DataView(out.buffer).setUint32(0, body.length, true);
    out.set(body, 4);
    return out;
  }
  function run(args: string[], stdin?: Uint8Array) {
    const r = Bun.spawnSync([BUN, SCRIPT, ...args], { env: { ...process.env }, stdin: stdin ?? "ignore", stdout: "pipe", stderr: "pipe" });
    return Buffer.from(r.stdout as Uint8Array);
  }
  const host = (msg: any) => { const out = run(["host"], frame(msg)); return JSON.parse(out.subarray(4, 4 + out.readUInt32LE(0)).toString()); };

  test("every panel reply says which version runs and which is the latest", () => {
    temp();
    for (const name of ["panel", "overview", "posts", "trends", "capture", "post"]) {
      expect(host({ type: "query", name }).update).toEqual({ current: VERSION, latest: null, can_apply: false });
    }
    writeState({ checked_at: 1, latest: "9.9.9" });
    expect(host({ type: "query", name: "overview" }).update).toEqual({ current: VERSION, latest: "9.9.9", can_apply: false });
    // A query never checks: the file is as it was written.
    expect(readState().checked_at).toBe(1);
  });

  test("a repo checkout never applies an update", () => {
    temp();
    expect(host({ type: "update" })).toMatchObject({ ok: false, error: expect.stringMatching(/git pull/) });
  });

  test("--off and --on set the daily check", () => {
    temp();
    expect(run(["update", "--off"]).toString().trim()).toBe("daily update check: off");
    expect(readState().off).toBe(true);
    expect(updateDue()).toBe(false);
    run(["update", "--on"]);
    expect(readState().off).toBe(false);
  });
});

// The updater compares releases against VERSION. If it lags the extension, an updated install
// still reports the old version and is offered the same update forever.
test("VERSION matches the extension manifest", () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "extension", "manifest.json"), "utf8"));
  expect(VERSION).toBe(manifest.version);
});

// Signs one release zip for the self-updater: writes <zip>.sig next to it.
// usage: bun scripts/sign-release.ts <version> <zip>, with the PKCS8 PEM private key in XPORT_SIGNING_KEY.
import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { signedText, verifyRelease } from "../host/update.ts";

const [version, zipPath] = process.argv.slice(2);
const pem = process.env.XPORT_SIGNING_KEY?.trim();
if (!version || !zipPath) throw new Error("usage: bun scripts/sign-release.ts <version> <zip>");
if (!pem) throw new Error("XPORT_SIGNING_KEY is not set; a release must be signed");

const zip = readFileSync(zipPath), zipname = basename(zipPath);
const sha = createHash("sha256").update(zip).digest("hex");
const sig = sign(null, Buffer.from(signedText(version, zipname, sha)), createPrivateKey(pem)).toString("base64");
// Checked against the key built into the updater, so a wrong secret fails here and not on users' machines.
verifyRelease({ version, zipname, zip, sig, current: "0" });
writeFileSync(`${zipPath}.sig`, sig + "\n");
console.log(`signed ${zipname} ${version} sha256=${sha}`);

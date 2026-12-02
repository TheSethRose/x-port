// X-Port data folder per system. Shared by the local host and the server.
import { homedir } from "node:os";
import { join } from "node:path";

export function dataDir(): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "X-Port");
  if (process.platform === "win32") {
    return join(process.env.APPDATA?.trim() || join(homedir(), "AppData", "Roaming"), "X-Port");
  }
  return join(process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share"), "x-port");
}

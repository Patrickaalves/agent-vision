import os from "node:os";
import path from "node:path";

/** Pasta compartilhada com o token do daemon; AV_DB aponta para o banco. */
export function tokenDirectory(): string {
  if (process.env.AV_DB) return path.dirname(path.resolve(process.env.AV_DB));
  const data = process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support")
    : process.platform === "win32"
      ? (process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"))
      : (process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"));
  return path.join(data, "agent-vision");
}

export function tokenFile(): string {
  return path.join(tokenDirectory(), "token");
}

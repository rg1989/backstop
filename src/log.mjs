import fs from "node:fs";
import path from "node:path";
import { dir } from "./config.mjs";

const file = () => path.join(dir(), "log.jsonl");

export function readLog() {
  if (!fs.existsSync(file())) return [];
  return fs.readFileSync(file(), "utf8").split("\n").flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
}

export function log(entry) {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  fs.appendFileSync(file(), JSON.stringify(entry) + "\n", { mode: 0o600 });
  const all = readLog();
  if (all.length > 400) fs.writeFileSync(file(), all.slice(-200).map(e => JSON.stringify(e) + "\n").join(""), { mode: 0o600 });
}

export const clearLog = () => fs.rmSync(file(), { force: true });

// API keys typed into the page or the terminal. On a Mac they go into the Keychain, elsewhere into a
// file only this user can read. The settings file notes which keys are saved, never the keys.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { dir, usesClaudeLogin, find } from "./config.mjs";

const keychain = () => process.platform === "darwin" && process.env.BACKSTOP_KEYS !== "file";
const file = () => path.join(dir(), "keys.json");
const security = (args, input) => execFileSync("/usr/bin/security", args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] });
const readFile = () => fs.existsSync(file()) ? JSON.parse(fs.readFileSync(file(), "utf8")) : {};

export const place = () => keychain() ? "macOS Keychain" : file().replace(os.homedir(), "~");

function read(name) {
  if (!keychain()) return readFile()[name] ?? null;
  try { return security(["find-generic-password", "-s", "backstop", "-a", name, "-w"]).trimEnd(); } catch { return null; }
}

function write(name, value) {
  if (!keychain()) {
    const { [name]: _, ...rest } = readFile();
    fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
    const tmp = `${file()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value ? { ...rest, [name]: value } : rest), { mode: 0o600 });
    return fs.renameSync(tmp, file());
  }
  if (!value) { try { security(["delete-generic-password", "-s", "backstop", "-a", name]); } catch { /* already gone */ } return; }
  // Through stdin, because other programs can see a command's arguments.
  security(["-i"], `add-generic-password -U -s backstop -a ${name} -w "${value}"\n`);
  if (read(name) !== value) throw new Error("The Keychain did not accept the key. Is it locked?");
}

// value null forgets the saved key.
export function setKey(config, modelName, value) {
  const i = find(config, modelName), model = config.models[i];
  if (usesClaudeLogin(model)) throw new Error(`${modelName} uses your Claude sign-in, so it needs no key`);
  const name = model.key ?? `${modelName.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^(?=\d)/, "_")}_API_KEY`;
  const { [name]: _, ...saved } = config.saved ?? {};
  if (value !== null) {
    value = String(value).trim();
    if (!/^[\x21-\x7e]{8,2000}$/.test(value) || /["'\\]/.test(value)) throw new Error("That doesn't look like an API key. Paste the key alone, without spaces or quotes");
    saved[name] = Date.now() + Math.random(); // a new mark makes open sessions read the key again
  }
  write(name, value);
  return { ...config, saved, models: config.models.map((m, j) => j === i ? { ...m, key: name } : m) };
}

// Deletes saved keys that no model on the list uses any more.
export function forgetUnused(config) {
  const used = new Set(config.models.map(m => m.key)), saved = { ...config.saved };
  for (const name of Object.keys(saved)) if (!used.has(name)) { write(name, null); delete saved[name]; }
  return { ...config, saved };
}

const cache = new Map();

// The environment with saved keys on top: a key typed into backstop wins over one from the shell.
export function withSaved(config, env = process.env) {
  const all = { ...env };
  for (const [name, mark] of Object.entries(config.saved ?? {})) {
    if (cache.get(name)?.mark !== mark || !cache.get(name).value) cache.set(name, { mark, value: read(name) });
    const { value } = cache.get(name);
    if (value) all[name] = value;
  }
  return all;
}

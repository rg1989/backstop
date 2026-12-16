// The list of models. The page and the terminal both use this file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const dir = () => process.env.BACKSTOP_HOME || path.join(os.homedir(), ".config", "backstop");
const configFile = () => path.join(dir(), "config.json");

export const defaults = () => ({
  judge: null,
  models: [
    { name: "claude", format: "claude", url: "https://api.anthropic.com", model: null, key: null, on: true },
    { name: "deepseek", format: "claude", url: "https://api.deepseek.com/anthropic", model: "deepseek-v4-pro", key: "DEEPSEEK_API_KEY", on: true },
    { name: "glm", format: "claude", url: "https://api.z.ai/api/anthropic", model: "glm-5.4", key: "ZAI_API_KEY", on: true },
  ],
});

// `backstop add gemini` is enough for these. `keys` is the page where you create a key.
export const presets = {
  gemini: { label: "Gemini", format: "openai", url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-pro-latest", key: "GEMINI_API_KEY", keys: "https://aistudio.google.com/apikey" },
  openai: { label: "OpenAI", format: "openai", url: "https://api.openai.com/v1", model: "gpt-6.1-sol", key: "OPENAI_API_KEY", keys: "https://platform.openai.com/api-keys" },
  openrouter: { label: "OpenRouter", format: "openai", url: "https://openrouter.ai/api/v1", model: "openrouter/auto", key: "OPENROUTER_API_KEY", keys: "https://openrouter.ai/settings/keys" },
  deepseek: { label: "DeepSeek", format: "claude", url: "https://api.deepseek.com/anthropic", model: "deepseek-v4-pro", key: "DEEPSEEK_API_KEY", keys: "https://platform.deepseek.com/api_keys" },
  glm: { label: "GLM (Z.ai)", format: "claude", url: "https://api.z.ai/api/anthropic", model: "glm-5.4", key: "ZAI_API_KEY", keys: "https://z.ai/manage-apikey/apikey-list" },
  ollama: { label: "Ollama (local)", format: "openai", url: "http://localhost:11434/v1" },
};

export function load(file = configFile()) {
  if (!fs.existsSync(file)) return defaults();
  try {
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(config.models)) throw new Error("it has no list of models");
    return config;
  } catch (e) { throw new Error(`Can't read ${file}: ${e.message}`); }
}

export function save(config, file = configFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  return config;
}

export function find(config, name) {
  const i = config.models.findIndex(m => m.name === name);
  if (i < 0) throw new Error(`There is no model called ${name}. You have: ${config.models.map(m => m.name).join(", ")}`);
  return i;
}

export function move(config, name, place) {
  if (!Number.isInteger(place) || place < 1) throw new Error("Give the new place as a number, 1 for first");
  const models = [...config.models];
  const [m] = models.splice(find(config, name), 1);
  models.splice(place - 1, 0, m);
  return { ...config, models };
}

export function order(config, names) {
  const models = names.map(n => config.models[find(config, n)]);
  if (new Set(names).size !== config.models.length || names.length !== config.models.length) throw new Error("The new order must name every model once");
  return { ...config, models };
}

export function setOn(config, name, on) {
  const i = find(config, name);
  return { ...config, models: config.models.map((m, j) => j === i ? { ...m, on } : m) };
}

export function remove(config, name) {
  const i = find(config, name);
  return { ...config, judge: config.judge === name ? null : config.judge, models: config.models.filter((_, j) => j !== i) };
}

export function setJudge(config, name) {
  if (name && !config.models[find(config, name)].model) throw new Error(`${name} can't be the judge, because it has no fixed model. Pick another one`);
  return { ...config, judge: name || null };
}

function check(m) {
  if (!/^[a-z0-9][a-z0-9._-]{0,39}$/i.test(m.name ?? "")) throw new Error("Give the model a short name made of letters, numbers, dots and dashes");
  if (!/^https?:\/\//.test(m.url ?? "") || !URL.canParse(m.url)) throw new Error("The address must start with http:// or https://");
  if (!m.model) throw new Error("Say which model to ask for, for example --model gpt-5");
  if (!["claude", "openai"].includes(m.format)) throw new Error("The format is claude or openai");
  if (m.key && !/^[A-Z_][A-Z0-9_]*$/.test(m.key)) throw new Error("--key takes the name of an environment variable, such as OPENAI_API_KEY, not the key itself");
  if (m.context && !(Number.isInteger(m.context) && m.context > 0)) throw new Error("The context size is a number of tokens");
  const { context, ...rest } = m;
  return { ...rest, url: m.url.replace(/\/+$/, ""), ...(context && { context }) };
}

const unique = (config, name) => { if (config.models.some(m => m.name === name)) throw new Error(`There is already a model called ${name}`); };

export function add(config, { name, url, model, key = null, format = "openai", context = null }) {
  unique(config, name);
  return { ...config, models: [...config.models, check({ name, format, url, model, key, on: true, context })] };
}

export function addClaude(config) {
  unique(config, "claude");
  return { ...config, models: [...config.models, defaults().models[0]] };
}

export function update(config, name, changes) {
  const i = find(config, name), old = config.models[i];
  if (usesClaudeLogin(old)) throw new Error(`${name} uses your Claude sign-in, so there is nothing to edit`);
  const allowed = Object.fromEntries(["name", "url", "model", "format", "context"].filter(k => k in changes).map(k => [k, changes[k]]));
  const next = check({ ...old, ...allowed });
  if (next.name !== name) unique(config, next.name);
  return { ...config, judge: config.judge === name ? next.name : config.judge, models: config.models.map((m, j) => j === i ? next : m) };
}

export const state = (model, env = process.env) =>
  !model.on ? "off" : model.key && !env[model.key] ? `needs ${model.key}` : "ready";

// Claude itself, with whatever sign-in Claude Code already has.
export const usesClaudeLogin = m => m.format === "claude" && !m.key && new URL(m.url).hostname === "api.anthropic.com";

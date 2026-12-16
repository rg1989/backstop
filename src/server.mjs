// The local server: sends each request down the list until a model gives a real answer.
import http from "node:http";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readReply, verdict, toSse } from "./reply.mjs";
import { toOpenai, fromOpenai } from "./openai.mjs";
import { politeNo } from "./judge.mjs";
import { add, addClaude, find, move, order, presets, remove, setOn, setJudge, state, update, usesClaudeLogin } from "./config.mjs";
import { forgetUnused, place, setKey, withSaved } from "./keys.mjs";

const NOTICE = "↪ backstop: ";
const REFUSED = new Set(["refusal", "unknown", "empty"]); // about the request, so the session moves for good
const KEPT = new Set(["text", "image", "document", "tool_use", "tool_result", "thinking"]);
const page = new URL("./page.html", import.meta.url);
const pause = ms => new Promise(r => setTimeout(r, ms));

const listOf = content => typeof content === "string" ? [{ type: "text", text: content }] : content;

// What one model gets to see of the conversation.
function fit(request, model, { noThinking = false } = {}) {
  const login = usesClaudeLogin(model), tag = `backstop:${model.name}:`;
  const messages = request.messages.map(m => {
    if (typeof m.content === "string") return m;
    const content = m.content.flatMap(b => {
      if (b.type === "text" && m.role === "assistant" && b.text.startsWith(NOTICE)) return [];
      if (b.type === "redacted_thinking") return login && !noThinking ? [b] : [];
      if (b.type === "thinking") {
        if (noThinking) return [];
        if (b.signature?.startsWith("backstop:")) return b.signature.startsWith(tag) ? [{ ...b, signature: b.signature.slice(tag.length) }] : [];
        return login ? [b] : [];
      }
      return login || KEPT.has(b.type) ? [b] : [];
    });
    return { ...m, content };
  }).filter(m => m.content.length);
  if (login) {
    const { thinking, ...rest } = request;
    return { ...rest, ...(thinking && !noThinking && { thinking }), messages };
  }
  // Only the plain parts of the request. Account ids, betas and Anthropic's own tools stay behind.
  const { max_tokens, stream, temperature, top_p, stop_sequences, tool_choice } = request;
  const tools = request.tools?.filter(t => !t.type || t.type === "custom").map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  const system = request.system && listOf(request.system).filter(b => !b.text.startsWith("x-anthropic-")).map(({ type, text }) => ({ type, text }));
  const thinking = noThinking ? { type: "disabled" }
    : request.thinking?.type === "adaptive" ? { type: "enabled", budget_tokens: Math.max(1024, Math.min(16000, Math.floor(max_tokens / 2))) } : request.thinking;
  const all = { model: model.model, max_tokens, stream, temperature, top_p, stop_sequences, system, thinking,
    ...(tools?.length && { tools, tool_choice }),
    messages: messages.map(m => m.role === "system" ? { ...m, role: "user" } : m) };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined));
}

function headersFor(model, env, incoming) {
  if (usesClaudeLogin(model)) {
    const { host, connection, "content-length": _, "accept-encoding": __, "transfer-encoding": ___, ...rest } = incoming;
    return rest;
  }
  const key = model.key && env[model.key];
  return { "content-type": "application/json", "anthropic-version": "2023-06-01",
    ...(key && (new URL(model.url).hostname === "api.anthropic.com" ? { "x-api-key": key } : { authorization: `Bearer ${key}` })) };
}

async function send(model, request, { env, headers, query = "", signal }) {
  const openai = model.format === "openai";
  const url = model.url + (openai ? "/chat/completions" : `/v1/messages${usesClaudeLogin(model) ? query : ""}`);
  try {
    // ponytail: OpenAI-style models are asked without streaming, since replies are held anyway.
    // Node gives up after 5 silent minutes; stream here if that is ever hit.
    const res = await fetch(url, { method: "POST", redirect: "error", headers: headersFor(model, env, headers), body: JSON.stringify(openai ? toOpenai(request, model) : request), signal });
    const body = await res.text();
    return Object.assign(openai ? fromOpenai(res.status, body) : readReply(res.status, body), { headers: res.headers });
  } catch (e) {
    if (signal?.aborted) throw e;
    return { status: 502, error: { type: "no_connection", message: `${model.name} could not be reached` }, headers: new Headers() };
  }
}

function restUntil(kind, headers) {
  if (kind !== "quota") return Date.now() + 60_000;
  const reset = Number(headers.get("anthropic-ratelimit-unified-reset")) * 1000;
  const after = Number(headers.get("retry-after")) * 1000;
  return Math.min(reset > Date.now() ? reset : Date.now() + (after || 60_000), Date.now() + 8 * 86_400_000);
}

const errorBody = (type, message) => JSON.stringify({ type: "error", error: { type, message } });

export function createServer({ load, save, env: shell = process.env, log, readLog, clearLog = () => {}, pingMs = 10_000, retryMs = 1000 }) {
  const sessions = new Map(), resting = new Map();
  let lastList = "";

  function currentConfig() {
    const config = load(), list = JSON.stringify([config.models, config.saved]);
    if (list !== lastList) { sessions.clear(); resting.clear(); lastList = list; } // the user changed the list: start from the top
    return config;
  }

  async function walk(request, incoming) {
    const config = currentConfig(), env = withSaved(config, shell), ctx = { ...incoming, env };
    const id = ctx.headers["x-claude-code-session-id"] ?? request.metadata?.user_id ?? "";
    if (!sessions.has(id)) sessions.set(id, { stay: null, refused: new Set(), last: null });
    const session = sessions.get(id);
    const isResting = m => resting.get(m.name) > Date.now();
    const rank = m => isResting(m) ? 3 : m.name === session.stay ? 0 : session.refused.has(m.name) ? 2 : 1;
    const ready = config.models.filter(m => state(m, env) === "ready");
    const order = ready.map(m => [rank(m), m]).sort((a, b) => a[0] - b[0]).map(([, m]) => m);
    const judge = config.models.find(m => m.name === config.judge && state(m, env) === "ready");
    const askJudge = judge && (async prompt => {
      const r = await send(judge, { model: judge.model, max_tokens: 2000, thinking: { type: "disabled" }, messages: [{ role: "user", content: prompt }] }, { ...ctx, signal: AbortSignal.timeout(20_000) });
      if (!verdict(r).ok) throw new Error("no verdict");
      return r.message.content.filter(b => b.type === "text").map(b => b.text).join("");
    });
    const afterTool = Array.isArray(request.messages.at(-1)?.content) && request.messages.at(-1).content.some(b => b.type === "tool_result");
    const size = Math.ceil(JSON.stringify(request).length / 4);
    const failures = [];

    for (const [i, model] of order.entries()) {
      let reply, v, noThinking = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (model.context && size > model.context) {
          reply = { status: 400, error: { type: "invalid_request_error", message: `prompt is too long: ${size} tokens > ${model.context} maximum` }, headers: new Headers() };
        } else reply = await send(model, fit(request, model, { noThinking }), ctx);
        v = verdict(reply, { afterTool });
        if (v.ok && await politeNo(reply.message, request, askJudge)) v = { ok: false, kind: "refusal", why: "polite no" };
        if (v.ok) break;
        const aboutThinking = reply.status === 400 && /thinking|signature/i.test(reply.error?.message ?? "");
        if (aboutThinking) noThinking = true;
        else if (v.kind === "empty" || v.kind === "down" || /malformed/i.test(v.why)) await pause(retryMs); // often passes the second time
        else break;
      }
      if (v.ok) {
        if (failures.some(f => REFUSED.has(f.kind))) session.stay = model.name;
        const before = session.last ?? order[0].name;
        const notice = request.tools?.length && before !== model.name
          ? `${NOTICE}${before} ${failures.length ? `stopped (${failures.at(-1).why})` : "is resting"} → ${model.name}` : null;
        if (request.tools?.length) session.last = model.name;
        return { model, reply, notice };
      }
      if (v.kind === "toolong" && i === 0) return { model, reply };
      if (REFUSED.has(v.kind)) session.refused.add(model.name);
      else if (v.kind !== "toolong") resting.set(model.name, restUntil(v.kind, reply.headers));
      failures.push({ model: model.name, ...v, reply });
      log({ time: new Date().toISOString(), model: model.name, kind: v.kind, why: v.why, next: order[i + 1]?.name ?? null });
    }
    if (!failures.length) return { reply: { status: 400, error: { type: "invalid_request_error", message: "backstop has no model that is on and has its key. Run: backstop list" }, headers: new Headers() } };
    const clean = f => f.reply.error && f.kind !== "refusal"; // a plain provider error, safe to hand on
    if (failures.every(clean)) return { reply: failures[0].reply };
    const text = `${NOTICE}no model on your list gave an answer.\n\n${failures.map(f => `- ${f.model}: ${f.why}`).join("\n")}`;
    return { reply: { status: 200, headers: new Headers(), message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: "backstop", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 0, output_tokens: 0 } } } };
  }

  async function messages(req, res, request, query) {
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    let timer;
    if (request.stream) timer = setInterval(() => {
      if (!res.headersSent) res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write('event: ping\ndata: {"type":"ping"}\n\n');
    }, pingMs);
    let result;
    try { result = await walk(request, { headers: req.headers, query, signal: gone.signal }); }
    finally { clearInterval(timer); }
    const { model, reply, notice } = result;
    const limits = [...reply.headers].filter(([k]) => /^(anthropic-ratelimit|request-id|retry-after|x-should-retry)/.test(k));

    if (!reply.message || reply.error || reply.status >= 400) {
      const body = JSON.stringify({ type: "error", error: { ...reply.error, type: reply.error?.type ?? "api_error", message: reply.error?.message ?? "The provider sent an error" } });
      if (res.headersSent) return res.end(`event: error\ndata: ${body}\n\n`);
      return res.writeHead(reply.status >= 400 ? reply.status : 502, { "content-type": "application/json", ...Object.fromEntries(limits) }).end(body);
    }
    let body;
    if (model && usesClaudeLogin(model) && !notice && reply.complete) body = reply.body; // Claude's own answer, byte for byte
    else {
      const content = reply.message.content.map(b => b.type === "thinking" && model && !usesClaudeLogin(model) ? { ...b, signature: `backstop:${model.name}:${b.signature ?? ""}` } : b);
      const at = content.findIndex(b => !/thinking$/.test(b.type));
      if (notice) content.splice(at < 0 ? content.length : at, 0, { type: "text", text: notice + "\n\n" });
      const message = { ...reply.message, content };
      body = request.stream ? toSse(message) : JSON.stringify(message);
    }
    if (!res.headersSent) res.writeHead(200, { "content-type": request.stream ? "text/event-stream" : "application/json", ...Object.fromEntries(limits) });
    res.end(body);
  }

  // Each returns the new settings. A key is only saved once everything else about the model is accepted.
  const actions = {
    move: (c, b) => move(c, b.name, b.place),
    order: (c, b) => order(c, b.names),
    setup: (c, b) => ({ ...c, setup: b.done === true }),
    on: (c, b) => setOn(c, b.name, b.on === true),
    judge: (c, b) => setJudge(c, b.name),
    remove: (c, b) => forgetUnused(remove(c, b.name)),
    key: (c, b) => setKey(c, b.name, b.value ?? null),
    add: (c, b) => {
      if (b.preset === "claude") return addClaude(c);
      const known = Object.hasOwn(presets, b.preset ?? "") ? presets[b.preset] : {};
      const given = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== "" && v !== undefined));
      // A second account with the same provider gets a key of its own.
      const key = b.apiKey && c.models.some(m => m.key === known.key) ? null : known.key;
      const name = given.name ?? b.preset, next = add(c, { ...known, key, ...given, name });
      return b.apiKey ? setKey(next, name, b.apiKey) : next;
    },
    edit: (c, b) => {
      const next = update(c, b.name, b.changes ?? {});
      return b.apiKey ? setKey(next, b.changes?.name ?? b.name, b.apiKey) : next;
    },
  };

  // Asks one model for a word, so you know its key and address really work.
  async function tryOut(name) {
    const config = currentConfig(), model = config.models[find(config, name)], began = Date.now();
    if (usesClaudeLogin(model)) throw new Error("Claude's sign-in can only be tested from Claude Code");
    const reply = await send(model, { model: model.model, max_tokens: 2000, messages: [{ role: "user", content: "Reply with the word OK." }] }, { env: withSaved(config, shell), headers: {}, signal: AbortSignal.timeout(60_000) })
      .catch(() => ({ status: 504, error: { type: "no_answer", message: "No answer within a minute" } }));
    const { ok, why } = verdict(reply);
    return { ok, why, said: ok ? null : String(reply.error?.message ?? "").slice(0, 300), ms: Date.now() - began };
  }

  // Whether Claude Code is signed in. Only yes or no leaves this function.
  const claudeSignedIn = () => new Promise(ok => execFile("claude", ["auth", "status"], { timeout: 10_000 }, (_, out) => {
    try { ok(JSON.parse(out).loggedIn === true); } catch { ok(null); } // null: can't tell
  }));

  function overview() {
    const config = currentConfig(), env = withSaved(config, shell);
    const source = key => !key || !env[key] ? null : config.saved?.[key] ? "saved" : "shell";
    return {
      setup: config.setup === true, judge: config.judge, place: place(), log: readLog().slice(-50).reverse(),
      presets: Object.entries(presets).map(([name, p]) => ({ name, label: p.label, url: p.url, model: p.model ?? "", format: p.format, needsKey: Boolean(p.key), keys: p.keys ?? null, found: source(p.key) })),
      models: config.models.map(m => ({ name: m.name, model: m.model, url: m.url, format: m.format, context: m.context ?? null, on: m.on, state: state(m, env),
        login: usesClaudeLogin(m), key: m.key, keySource: source(m.key) })),
    };
  }

  // The page is one file. Its scripts are allowed by their fingerprints, so nothing else can run in it.
  function sendPage(res) {
    const html = fs.readFileSync(page, "utf8");
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(([, code]) => `'sha256-${createHash("sha256").update(code).digest("base64")}'`);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
      "content-security-policy": `default-src 'none'; script-src ${scripts.join(" ")}; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` }).end(html);
  }

  return http.createServer(async (req, res) => {
    const json = (status, value) => res.writeHead(status, { "content-type": "application/json" }).end(typeof value === "string" ? value : JSON.stringify(value));
    try {
      const { host = "", origin } = req.headers;
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) || (origin && origin !== `http://${host}`)) return json(403, errorBody("forbidden", "backstop only answers this computer"));
      const { pathname, search } = new URL(req.url, "http://localhost");
      if (req.method === "GET" && pathname === "/") return sendPage(res);
      if (req.method === "GET" && pathname === "/backstop/state") return json(200, overview());
      if (req.method !== "POST") return json(404, errorBody("not_found_error", "Not found"));
      let raw = ""; req.setEncoding("utf8"); for await (const chunk of req) raw += chunk;
      let body;
      try { body = JSON.parse(raw); } catch { return json(400, errorBody("invalid_request_error", "The body is not JSON")); }
      if (pathname === "/v1/messages") return await messages(req, res, body, search);
      const name = pathname.startsWith("/backstop/") ? pathname.slice(10) : "";
      try {
        if (name === "test") return json(200, await tryOut(body.name));
        if (name === "claude-status") return json(200, { signedIn: await claudeSignedIn() });
        if (name === "clear-log") { clearLog(); return json(200, { ok: true }); }
        if (!Object.hasOwn(actions, name)) return json(404, errorBody("not_found_error", "Not found")); // count_tokens too: Claude Code then estimates
        save(actions[name](currentConfig(), body));
      } catch (e) { return json(400, errorBody("invalid_request_error", e.message)); }
      json(200, { ok: true });
    } catch (e) {
      if (res.destroyed) return;
      if (res.headersSent) res.end(`event: error\ndata: ${errorBody("api_error", e.message)}\n\n`);
      else json(500, errorBody("api_error", e.message));
    }
  });
}

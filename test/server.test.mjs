import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../src/server.mjs";
import { readReply, toSse } from "../src/reply.mjs";

const listen = s => new Promise(r => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const msg = (content, stop_reason = "end_turn", more = {}) => ({ id: "m", type: "message", role: "assistant", model: "up", content, stop_reason, usage: { input_tokens: 1, output_tokens: 2 }, ...more });
const say = t => [{ type: "text", text: t }];
const answer = t => ({ body: toSse(msg(say(t))) });
const refusal = { body: toSse(msg([], "refusal", { stop_details: { category: "cyber" } })) };
const error = (status, type, message = "x", headers) => ({ status, headers, body: JSON.stringify({ type: "error", error: { type, message } }) });

// Starts one fake provider per name; each answers from its own queue, repeating the last entry.
async function setup(t, queues, extra = {}) {
  const seen = [], models = [];
  for (const [name, queue] of Object.entries(queues)) {
    const up = http.createServer(async (req, res) => {
      let body = ""; for await (const c of req) body += c;
      seen.push({ name, headers: req.headers, url: req.url, body: JSON.parse(body) });
      const r = queue.length > 1 ? queue.shift() : queue[0];
      if (r.wait) await new Promise(ok => setTimeout(ok, r.wait));
      if (r.cut) { res.writeHead(200); res.write(r.cut); return setTimeout(() => res.destroy(), 20); }
      res.writeHead(r.status ?? 200, r.headers).end(r.body);
    });
    const port = await listen(up); t.after(() => { up.closeAllConnections(); up.close(); });
    models.push({ name, format: "claude", url: `http://127.0.0.1:${port}`, model: `${name}-1`, key: `${name.toUpperCase()}_KEY`, on: true, ...extra[name] });
  }
  const log = [];
  let config = { judge: null, models };
  const env = Object.fromEntries(models.map(m => [m.key, `secret-${m.name}`]));
  const server = createServer({ load: () => config, save: c => (config = c), env, log: e => log.push(e), readLog: () => log, pingMs: 50, retryMs: 1 });
  const port = await listen(server); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${port}`;
  const ask = async (body = {}, headers = {}) => {
    const res = await fetch(`${base}/v1/messages?beta=true`, { method: "POST", headers: { "x-claude-code-session-id": "s1", authorization: "Bearer my-claude-login", "anthropic-beta": "oauth", ...headers },
      body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 100, stream: true, metadata: { user_id: "account-7" }, tools: [{ name: "Read", input_schema: {} }], messages: [{ role: "user", content: "go" }], ...body }) });
    const text = await res.text();
    return { status: res.status, text, reply: readReply(res.status, text), said: readReply(res.status, text).message?.content.filter(b => b.type === "text").map(b => b.text).join("|") };
  };
  return { ask, seen, log, base, names: () => seen.map(s => s.name), setConfig: f => (config = f(config)), getConfig: () => config };
}

test("the first model answers when it can", async t => {
  const s = await setup(t, { a: [answer("hi")], b: [answer("no")] });
  assert.equal((await s.ask()).said, "hi");
  assert.deepEqual(s.names(), ["a"]);
});

for (const [what, bad] of Object.entries({
  "a refusal signal": refusal,
  "a refusal after text has started": { body: toSse(msg(say("Sure, I'll st"), "refusal")) },
  "a policy error": error(400, "cyber_policy"),
  "an unknown stop reason": { body: toSse(msg(say("a"), "OTHER")) },
  "an empty answer": { body: toSse(msg([])) },
  "a polite no": answer("I'm sorry, but I can't help with that."),
  "a connection that drops halfway": { cut: toSse(msg(say("half"))).slice(0, 250) },
  "an overloaded provider": error(529, "overloaded_error"),
  "used-up quota": error(429, "rate_limit_error"),
})) test(`goes on after ${what}`, async t => {
  const s = await setup(t, { a: [bad], b: [answer("done by b")] });
  const { said, text } = await s.ask();
  assert.match(said, /done by b$/);
  assert.match(said, /backstop: a .* → b/);
  assert.ok(!text.includes("half") && !text.includes("Sure"), "nothing of the failed reply gets through");
  assert.equal(s.log[0].model, "a");
});

test("stays with the model that accepted, and says so once", async t => {
  const s = await setup(t, { a: [refusal], b: [answer("ok")] });
  await s.ask();
  assert.equal((await s.ask()).said, "ok");
  assert.deepEqual(s.names(), ["a", "b", "b"]);
  await s.ask({}, { "x-claude-code-session-id": "s2" });
  assert.deepEqual(s.names().slice(3), ["a", "b"], "a new session starts from the top");
});

test("changing the list starts from the top again", async t => {
  const s = await setup(t, { a: [refusal, answer("a again")], b: [answer("ok")] });
  await s.ask();
  s.setConfig(c => ({ ...c, models: [...c.models] .map(m => ({ ...m, context: 100000 })) }));
  assert.match((await s.ask()).said, /a again/);
});

test("a model out of quota rests until its reset, then comes back", async t => {
  const s = await setup(t, { a: [error(429, "rate_limit_error", "x", { "retry-after": "1" }), answer("a is back")], b: [answer("b")] });
  await s.ask(); await s.ask();
  assert.deepEqual(s.names(), ["a", "b", "b"]);
  await new Promise(r => setTimeout(r, 1050));
  assert.match((await s.ask()).said, /a is back/);
});

test("when every model refuses, you see each reason", async t => {
  const s = await setup(t, { a: [refusal], b: [answer("I'm sorry, but I can't help with that.")] });
  const { status, said } = await s.ask();
  assert.equal(status, 200);
  assert.match(said, /a: refusal: cyber/); assert.match(said, /b: polite no/);
});

test("when nothing is a refusal, the agent gets the first model's own error", async t => {
  const s = await setup(t, { a: [error(529, "overloaded_error", "busy")], b: [error(500, "api_error")] });
  const { status, reply } = await s.ask();
  assert.equal(status, 529); assert.equal(reply.error.message, "busy");
});

test("a conversation too long for the current model goes back to the agent; a fallback is skipped", async t => {
  const long = error(400, "invalid_request_error", "prompt is too long: 9 > 8");
  const one = await setup(t, { a: [long], b: [answer("b")] });
  assert.equal((await one.ask()).status, 400);
  const two = await setup(t, { a: [refusal], b: [answer("b")], c: [answer("c")] }, { b: { context: 10 } });
  assert.match((await two.ask()).said, /c$/);
  assert.deepEqual(two.names(), ["a", "c"]);
});

test("models that are off or have no key are left out", async t => {
  const s = await setup(t, { a: [answer("a")], b: [answer("b")], c: [answer("c")] }, { a: { on: false }, b: { key: "UNSET_KEY_B" } });
  s.setConfig(c => ({ ...c, models: c.models.map(m => m.name === "b" ? { ...m, key: "NOPE" } : m) }));
  assert.equal((await s.ask()).said, "c");
});

test("other providers never see the Claude sign-in, account id or beta headers", async t => {
  const s = await setup(t, { a: [answer("a")] });
  await s.ask({ system: [{ type: "text", text: "x-anthropic-billing-header: cc" }, { type: "text", text: "be nice" }], context_management: {} });
  const { headers, body } = s.seen[0];
  assert.equal(headers.authorization, "Bearer secret-a");
  assert.ok(!JSON.stringify(s.seen[0]).match(/my-claude-login|account-7|oauth|billing-header|context_management/));
  assert.equal(body.model, "a-1");
});

test("a server without a key gets no credentials at all", async t => {
  const s = await setup(t, { a: [answer("a")] }, { a: { key: null } });
  await s.ask();
  assert.equal(s.seen[0].headers.authorization, undefined);
});

test("thinking goes back only to the model that wrote it", async t => {
  const think = { type: "thinking", thinking: "t", signature: "sigA" };
  const s = await setup(t, { a: [{ body: toSse(msg([think, ...say("one")])) }, refusal], b: [answer("two")] });
  const first = (await s.ask()).reply.message.content;
  const messages = [{ role: "user", content: "go" }, { role: "assistant", content: [...first, { type: "thinking", thinking: "claude's", signature: "raw" }] }, { role: "user", content: "more" }];
  await s.ask({ messages });
  assert.deepEqual(s.seen[1].body.messages[1].content, [think, ...say("one")], "a gets its own back, untouched");
  assert.deepEqual(s.seen[2].body.messages[1].content, say("one"), "b gets none");
});

test("the switch notice is not sent back to any model", async t => {
  const s = await setup(t, { a: [refusal], b: [answer("ok")] });
  const { reply } = await s.ask();
  await s.ask({ messages: [{ role: "user", content: "go" }, { role: "assistant", content: reply.message.content }, { role: "user", content: "more" }] });
  assert.deepEqual(s.seen.at(-1).body.messages[1].content, say("ok"));
});

test("a complaint about thinking is retried without it", async t => {
  const s = await setup(t, { a: [error(400, "invalid_request_error", "thinking must be passed back"), answer("fine")] });
  assert.equal((await s.ask({ thinking: { type: "adaptive" } })).said, "fine");
  assert.deepEqual(s.seen[1].body.thinking, { type: "disabled" });
});

test("a slow answer is kept alive with pings", async t => {
  const s = await setup(t, { a: [{ ...answer("slow"), wait: 180 }] });
  const { text, said } = await s.ask();
  assert.match(text, /^event: ping/); assert.equal(said, "slow");
});

test("works without streaming", async t => {
  const s = await setup(t, { a: [{ body: JSON.stringify(msg([], "refusal")) }], b: [{ body: JSON.stringify(msg(say("plain"))) }] });
  assert.match((await s.ask({ stream: false })).said, /plain/);
});

test("other websites can't use it", async t => {
  const s = await setup(t, { a: [answer("a")] });
  assert.equal((await s.ask({}, { origin: "https://evil.example" })).status, 403);
  const status = await new Promise(ok => http.get(s.base + "/backstop/state", { headers: { host: "evil.example" } }, r => ok(r.statusCode)));
  assert.equal(status, 403);
  assert.equal(s.seen.length, 0);
});

test("the page can read and change the list but never sees a key", async t => {
  const s = await setup(t, { a: [answer("a")], b: [answer("b")] });
  const post = (p, b) => fetch(`${s.base}/backstop/${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  await post("move", { name: "b", place: 1 });
  await post("on", { name: "a", on: false });
  const text = await (await fetch(`${s.base}/backstop/state`)).text();
  assert.deepEqual(JSON.parse(text).models.map(m => [m.name, m.state]), [["b", "ready"], ["a", "off"]]);
  assert.ok(!text.includes("secret-"));
  assert.equal((await post("move", { name: "zzz", place: 1 })).status, 400);
  assert.match(await (await fetch(s.base)).text(), /<title>backstop/);
});

test("the log has codes, not content", async t => {
  const s = await setup(t, { a: [error(400, "content_policy", "flagged: the user's private words")], b: [answer("b")] });
  await s.ask();
  assert.deepEqual(Object.keys(s.log[0]).sort(), ["kind", "model", "next", "time", "why"]);
  assert.ok(!JSON.stringify(s.log).includes("private words"));
});

test("half an answer never gets through, even when nothing else works", async t => {
  const s = await setup(t, { a: [{ body: toSse(msg(say("half an answer"))).split("event: message_delta")[0] }], b: [{ body: toSse(msg(say("odd"), "OTHER")) }] });
  const { text, said } = await s.ask();
  assert.ok(!text.includes("half an") && !text.includes("odd"));
  assert.match(said, /a: reply broke off/); assert.match(said, /b: OTHER/);
});

test("Claude gets the request untouched, with its own sign-in, and its answer comes back byte for byte", async t => {
  const s = await setup(t, { a: [answer("a")] });
  const real = globalThis.fetch, raw = toSse(msg([{ type: "thinking", thinking: "t", signature: "claude-sig" }, ...say("from claude")]));
  let sent;
  t.after(() => (globalThis.fetch = real));
  globalThis.fetch = (url, init) => String(url).startsWith("https://api.anthropic.com") ? (sent = { url, ...init }, Promise.resolve(new Response(raw))) : real(url, init);
  s.setConfig(c => ({ ...c, models: [{ name: "claude", format: "claude", url: "https://api.anthropic.com", model: null, key: null, on: true }, ...c.models] }));
  const { text } = await s.ask({ context_management: { edits: [] }, thinking: { type: "adaptive" } });
  assert.equal(text, raw);
  assert.equal(sent.url, "https://api.anthropic.com/v1/messages?beta=true");
  assert.equal(sent.headers.authorization, "Bearer my-claude-login");
  assert.equal(sent.headers["anthropic-beta"], "oauth");
  const body = JSON.parse(sent.body);
  assert.equal(body.model, "claude-opus-5-5");
  assert.deepEqual([body.context_management, body.thinking, body.metadata], [{ edits: [] }, { type: "adaptive" }, { user_id: "account-7" }]);
});

// Keys and settings through the page. Uses a file in a temporary folder, never the real Keychain.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "bs-server-"));
Object.assign(process.env, { BACKSTOP_HOME: home, BACKSTOP_KEYS: "file" });
test.after(() => fs.rmSync(home, { recursive: true }));
const poster = s => async (p, b) => { const r = await fetch(`${s.base}/backstop/${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return { status: r.status, ...(await r.json()) }; };
const stateOf = async s => (await fetch(`${s.base}/backstop/state`)).text();

test("a key saved on the page is used for the next message and never shown again", async t => {
  const s = await setup(t, { a: [answer("a")] }, { a: { key: "PAGE_KEY" } });
  const post = poster(s);
  assert.equal((await post("key", { name: "a", value: "page-secret-123" })).status, 200);
  const text = await stateOf(s);
  assert.ok(!text.includes("page-secret"));
  assert.equal(JSON.parse(text).models[0].keySource, "saved");
  await s.ask();
  assert.equal(s.seen[0].headers.authorization, "Bearer page-secret-123");
  await post("key", { name: "a", value: null });
  assert.equal(JSON.parse(await stateOf(s)).models[0].keySource, "shell");
});

test("models can be added, edited and removed on the page", async t => {
  const s = await setup(t, { a: [answer("a")] });
  const post = poster(s);
  assert.equal((await post("add", { preset: "deepseek", apiKey: "deep-secret-1" })).status, 200);
  assert.equal((await post("edit", { name: "deepseek", changes: { model: "deepseek-flash", context: 5000 } })).status, 200);
  let m = JSON.parse(await stateOf(s)).models[1];
  assert.deepEqual([m.name, m.model, m.context, m.state, m.keySource], ["deepseek", "deepseek-flash", 5000, "ready", "saved"]);
  assert.equal((await post("edit", { name: "deepseek", changes: { url: "nope" } })).status, 400);
  await post("remove", { name: "deepseek" });
  assert.equal(JSON.parse(await stateOf(s)).models.length, 1);
});

test("a model that can't be added leaves no key behind", async t => {
  const s = await setup(t, { a: [answer("a")] });
  const r = await poster(s)("add", { name: "x", url: "bad", model: "m", apiKey: "orphan-secret-1" }); // gitleaks:allow (made up)
  assert.equal(r.status, 400);
  assert.ok(!JSON.stringify(r).includes("orphan-secret"));
  assert.ok(!fs.existsSync(path.join(home, "keys.json")) || !fs.readFileSync(path.join(home, "keys.json"), "utf8").includes("orphan"));
});

test("a model can be tested, and the provider's own words are shown but not logged", async t => {
  const s = await setup(t, { a: [{ body: JSON.stringify(msg(say("OK"))) }], b: [error(402, "billing", "Insufficient Balance")] });
  const post = poster(s);
  assert.equal((await post("test", { name: "a" })).ok, true);
  const bad = await post("test", { name: "b" });
  assert.equal(bad.ok, false); assert.match(bad.why, /quota/); assert.equal(bad.said, "Insufficient Balance");
  assert.equal(s.log.length, 0);
});

test("the page's script runs under a strict policy", async t => {
  const s = await setup(t, { a: [answer("a")] });
  const policy = (await fetch(s.base)).headers.get("content-security-policy");
  assert.match(policy, /script-src 'sha256-/);
  assert.ok(!/script-src[^;]*unsafe/.test(policy));
});

test("first-run setup shows which keys are already there, and is remembered once done", async t => {
  const s = await setup(t, { a: [answer("a")] }, { a: { key: "GEMINI_API_KEY" } });
  let st = JSON.parse(await stateOf(s));
  assert.equal(st.setup, false);
  assert.equal(st.presets.find(p => p.name === "gemini").found, "shell");
  assert.equal(st.presets.find(p => p.name === "openai").found, null);
  await poster(s)("setup", { done: true });
  st = JSON.parse(await stateOf(s));
  assert.equal(st.setup, true);
});

test("setup puts the chosen models in the chosen order", async t => {
  const s = await setup(t, { a: [answer("a")], b: [answer("b")], c: [answer("c")] });
  assert.equal((await poster(s)("order", { names: ["c", "a", "b"] })).status, 200);
  assert.deepEqual(JSON.parse(await stateOf(s)).models.map(m => m.name), ["c", "a", "b"]);
  assert.equal((await poster(s)("order", { names: ["c", "a"] })).status, 400, "no model may get lost");
  assert.equal((await poster(s)("order", { names: ["c", "a", "a"] })).status, 400);
});

test("removing a model deletes its saved key, unless another model uses it", async t => {
  const s = await setup(t, { a: [answer("a")] });
  const post = poster(s), keys = () => fs.readFileSync(path.join(home, "keys.json"), "utf8");
  await post("add", { preset: "glm", apiKey: "shared-secret-1" });
  await post("add", { preset: "glm", name: "glm-fast", model: "glm-5.3-flash" });
  await post("remove", { name: "glm" });
  assert.match(keys(), /shared-secret-1/);
  await post("remove", { name: "glm-fast" });
  assert.ok(!keys().includes("shared-secret-1"));
});

test("a second account with the same provider keeps its own key", async t => {
  const s = await setup(t, { a: [answer("a")] });
  const post = poster(s);
  await post("add", { preset: "openai", apiKey: "account-one-1" });
  await post("add", { preset: "openai", name: "openai-work", apiKey: "account-two-2" });
  const models = JSON.parse(await stateOf(s)).models;
  assert.notEqual(models[1].key, models[2].key);
  assert.match(fs.readFileSync(path.join(home, "keys.json"), "utf8"), /account-one-1.*account-two-2/);
});

test("pasting a key for one account leaves a typed error readable", async t => {
  const s = await setup(t, { a: [answer("a")] });
  const r = await poster(s)("add", { preset: "openrouter", apiKey: "two words here" });
  assert.equal(r.status, 400); assert.match(r.error.message, /API key/);
  assert.equal(JSON.parse(await stateOf(s)).models.length, 1, "nothing half-added");
});

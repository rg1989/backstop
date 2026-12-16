import test from "node:test";
import assert from "node:assert/strict";
import { readReply, verdict, toSse } from "../src/reply.mjs";

const sse = (...events) => events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const start = { type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "x", content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 1 } } };
const text = t => [
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } },
  { type: "content_block_stop", index: 0 },
];
const end = (stop_reason, more = {}) => [
  { type: "message_delta", delta: { stop_reason, ...more }, usage: { output_tokens: 9 } },
  { type: "message_stop" },
];
const check = (status, body, opts) => verdict(readReply(status, body), opts);

test("a normal answer passes", () => {
  assert.equal(check(200, sse(start, ...text("Done."), ...end("end_turn"))).ok, true);
});

test("a tool call passes and its input is put back together", () => {
  const body = sse(start,
    { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "Read", input: {} } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"path":' } },
    { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '"a.txt"}' } },
    { type: "content_block_stop", index: 0 }, ...end("tool_use"));
  const reply = readReply(200, body);
  assert.deepEqual(reply.message.content[0].input, { path: "a.txt" });
  assert.equal(verdict(reply).ok, true);
});

test("Claude: refusal before any text", () => {
  const v = check(200, sse(start, ...end("refusal", { stop_details: { category: "cyber" } })));
  assert.deepEqual(v, { ok: false, kind: "refusal", why: "refusal: cyber" });
});

test("Claude: refusal after text has started", () => {
  assert.equal(check(200, sse(start, ...text("Sure, first"), ...end("refusal"))).kind, "refusal");
});

test("GLM: sensitive stop and error 1301", () => {
  assert.equal(check(200, sse(start, ...text("a"), ...end("sensitive"))).kind, "refusal");
  assert.equal(check(400, JSON.stringify({ error: { code: "1301", message: "unsafe or sensitive content" } })).kind, "refusal");
});

test("a policy error in the middle of a stream is a refusal", () => {
  const v = check(200, sse(start, ...text("a"), { type: "error", error: { type: "invalid_request_error", code: "cyber_policy", message: "no" } }));
  assert.deepEqual(v, { ok: false, kind: "refusal", why: "cyber_policy" });
});

test("a policy refusal sent as plain error text is a refusal", () => {
  const body = JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "This request was flagged by our cyber verification policy." } });
  assert.equal(check(400, body).kind, "refusal");
});

test("a stop reason nobody has seen before does not pass", () => {
  assert.deepEqual(check(200, sse(start, ...text("a"), ...end("brand_new"))), { ok: false, kind: "unknown", why: "brand_new" });
});

test("a stream that breaks off does not pass", () => {
  assert.equal(check(200, sse(start, ...text("half an ans"))).kind, "down");
});

test("an empty answer fails, except right after a tool result", () => {
  const body = sse(start, ...end("end_turn"));
  assert.equal(check(200, body).kind, "empty");
  assert.equal(check(200, body, { afterTool: true }).ok, true);
});

test("thinking alone is not an answer", () => {
  const body = sse(start,
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm" } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
    { type: "content_block_stop", index: 0 }, ...end("end_turn"));
  assert.equal(readReply(200, body).message.content[0].signature, "sig");
  assert.equal(check(200, body).kind, "empty");
});

test("errors are sorted by what to do about them", () => {
  const err = (type, message) => JSON.stringify({ type: "error", error: { type, message } });
  assert.equal(check(429, err("rate_limit_error", "limit reached")).kind, "quota");
  assert.equal(check(402, err("billing", "Insufficient Balance")).kind, "quota");
  assert.equal(check(401, err("authentication_error", "bad key")).kind, "auth");
  assert.equal(check(529, err("overloaded_error", "busy")).kind, "down");
  assert.equal(check(502, "<html>bad gateway</html>").kind, "down");
  assert.equal(check(400, err("invalid_request_error", "prompt is too long: 210000 tokens > 200000 maximum")).kind, "toolong");
  assert.equal(check(400, err("invalid_request_error", "tools.0: bad schema")).kind, "unknown");
});

test("a whole JSON reply is read the same way", () => {
  const body = JSON.stringify({ ...start.message, content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn" });
  assert.equal(check(200, body).ok, true);
});

test("a reply survives being written out and read back", () => {
  const message = { id: "m", type: "message", role: "assistant", model: "glm", stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 3, output_tokens: 4 },
    content: [{ type: "thinking", thinking: "plan", signature: "s" }, { type: "text", text: "Reading" }, { type: "tool_use", id: "t", name: "Read", input: { path: "é.txt" } }] };
  const back = readReply(200, toSse(message)).message;
  assert.deepEqual(back.content, message.content);
  assert.equal(back.stop_reason, "tool_use");
  assert.equal(back.usage.output_tokens, 4);
});

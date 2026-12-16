import test from "node:test";
import assert from "node:assert/strict";
import { toOpenai, fromOpenai } from "../src/openai.mjs";
import { verdict } from "../src/reply.mjs";

const google = { url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini" };
const reply = (choice, status = 200) => fromOpenai(status, JSON.stringify({ id: "c", choices: [choice], usage: { prompt_tokens: 5, completion_tokens: 6 } }));
const call = { id: "call_1", type: "function", function: { name: "Read", arguments: '{"path":"a"}' }, extra_content: { google: { thought_signature: "SIG" } } };

test("a whole conversation is translated", () => {
  const out = toOpenai({ max_tokens: 50, system: [{ type: "text", text: "be nice" }],
    tools: [{ name: "Read", description: "reads", input_schema: { $schema: "x", type: "object", properties: {} } }], tool_choice: { type: "any" },
    messages: [
      { role: "user", content: [{ type: "text", text: "look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } }] },
      { role: "assistant", content: [{ type: "text", text: "ok" }, { type: "tool_use", id: "t1", name: "Read", input: { path: "a" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "file text" }] }, { type: "text", text: "and?" }] },
    ] }, { url: "https://api.openai.com/v1", model: "gpt" });
  assert.equal(out.model, "gpt");
  assert.equal(out.max_completion_tokens, 50);
  assert.equal(out.tool_choice, "required");
  assert.deepEqual(out.tools[0], { type: "function", function: { name: "Read", description: "reads", parameters: { type: "object", properties: {} } } });
  assert.deepEqual(out.messages, [
    { role: "system", content: "be nice" },
    { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] },
    { role: "assistant", content: "ok", tool_calls: [{ id: "t1", type: "function", function: { name: "Read", arguments: '{"path":"a"}' } }] },
    { role: "tool", tool_call_id: "t1", content: "file text" },
    { role: "user", content: "and?" },
  ]);
});

test("answers and tool calls come back in Claude's format", () => {
  const r = reply({ finish_reason: "stop", message: { content: "hm", tool_calls: [call] } });
  assert.deepEqual(r.message.content, [{ type: "text", text: "hm" }, { type: "tool_use", id: "call_1", name: "Read", input: { path: "a" } }]);
  assert.equal(r.message.stop_reason, "tool_use");
  assert.equal(r.message.usage.output_tokens, 6);
  assert.equal(verdict(r).ok, true);
});

test("Gemini gets its thought signature back, or the documented stand-in", () => {
  reply({ finish_reason: "tool_calls", message: { tool_calls: [call] } });
  const history = id => toOpenai({ messages: [{ role: "assistant", content: [{ type: "tool_use", id, name: "Read", input: {} }] }] }, google).messages[0].tool_calls[0].extra_content.google.thought_signature;
  assert.equal(history("call_1"), "SIG");
  assert.equal(history("from_claude"), "skip_thought_signature_validator");
});

test("each way of refusing is caught", () => {
  const kind = r => verdict(r).kind;
  assert.equal(kind(reply({ finish_reason: "content_filter", message: { content: "par" } })), "refusal");
  assert.equal(kind(reply({ finish_reason: "stop", message: { content: null, refusal: "I can't" } })), "refusal");
  assert.equal(kind(reply({ finish_reason: "content_filter: PROHIBITED_CONTENT", message: {} })), "refusal");
  assert.equal(kind(reply({ finish_reason: "OTHER", message: {} })), "unknown");
  assert.equal(kind(reply({ finish_reason: "stop", message: { content: "" } })), "empty");
  assert.equal(kind(fromOpenai(200, '{"choices":[]}')), "empty");
  assert.equal(kind(fromOpenai(400, '{"error":{"code":"cyber_policy","message":"x"}}')), "refusal");
  assert.equal(kind(fromOpenai(429, '[{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}]')), "quota");
  assert.equal(kind(reply({ finish_reason: "tool_calls", message: { tool_calls: [{ id: "x", function: { name: "Read", arguments: "{bad" } }] } })), "down");
});

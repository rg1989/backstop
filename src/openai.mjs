// Translates between Claude's format and OpenAI chat, which Gemini, OpenAI, OpenRouter and many others accept.
import { randomUUID } from "node:crypto";

// Gemini signs its tool calls and wants the signature back. Claude's format has no place for it, so it waits here.
const signatures = new Map();
const isGoogle = model => new URL(model.url).hostname.endsWith("googleapis.com");

const blocks = content => typeof content === "string" ? [{ type: "text", text: content }] : content ?? [];
const textOf = content => blocks(content).filter(b => b.type === "text").map(b => b.text).join("\n");
const image = b => ({ type: "image_url", image_url: { url: b.source.type === "url" ? b.source.url : `data:${b.source.media_type};base64,${b.source.data}` } });

function userContent(list) {
  const parts = list.filter(b => b.type === "text" || b.type === "image").map(b => b.type === "image" ? image(b) : { type: "text", text: b.text });
  return parts.every(p => p.type === "text") ? parts.map(p => p.text).join("\n") : parts;
}

function schema({ $schema, ...rest } = {}) { return rest; }

export function toOpenai(request, model) {
  const messages = [];
  if (request.system) messages.push({ role: "system", content: textOf(request.system) });
  for (const m of request.messages) {
    const list = blocks(m.content);
    if (m.role === "assistant") {
      const calls = list.filter(b => b.type === "tool_use").map(b => {
        const extra = signatures.get(b.id) ?? (isGoogle(model) ? { google: { thought_signature: "skip_thought_signature_validator" } } : null);
        return { id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input) }, ...(extra && isGoogle(model) && { extra_content: extra }) };
      });
      messages.push({ role: "assistant", content: textOf(list) || null, ...(calls.length && { tool_calls: calls }) });
      continue;
    }
    const results = list.filter(b => b.type === "tool_result");
    for (const r of results) messages.push({ role: "tool", tool_call_id: r.tool_use_id, content: textOf(r.content) || "(no text)" });
    const rest = [...results.flatMap(r => blocks(r.content).filter(b => b.type === "image")), ...list.filter(b => b.type !== "tool_result")];
    const content = userContent(rest);
    if (content.length) messages.push({ role: "user", content });
  }
  const choice = { auto: "auto", any: "required", none: "none" }[request.tool_choice?.type] ?? (request.tool_choice?.name && { type: "function", function: { name: request.tool_choice.name } });
  const limit = new URL(model.url).hostname === "api.openai.com" ? "max_completion_tokens" : "max_tokens";
  return {
    model: model.model, messages,
    ...(request.max_tokens && { [limit]: request.max_tokens }),
    ...(request.tools?.length && { tools: request.tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: schema(t.input_schema) } })), ...(choice && { tool_choice: choice }) }),
  };
}

const STOPS = { stop: "end_turn", length: "max_tokens", tool_calls: "tool_use", function_call: "tool_use" };

export function fromOpenai(status, body) {
  const reply = { status, body, message: null, error: null, complete: false, broken: false };
  let json;
  try { json = JSON.parse(body); } catch { reply.error = { type: "unreadable" }; return reply; }
  if (Array.isArray(json)) json = json[0] ?? {};
  if (json.error || status >= 400) { reply.error = { type: json.error?.status, ...json.error }; return reply; }
  const { message = {}, finish_reason = "stop" } = json.choices?.[0] ?? {};
  const content = message.content ? [{ type: "text", text: message.content }] : [];
  for (const c of message.tool_calls ?? []) {
    const id = /^[\w-]+$/.test(c.id ?? "") ? c.id : `call_${randomUUID()}`;
    if (c.extra_content) signatures.set(id, c.extra_content);
    let input = {};
    try { input = JSON.parse(c.function.arguments || "{}"); } catch { reply.broken = true; }
    content.push({ type: "tool_use", id, name: c.function.name, input });
  }
  let stop_reason = STOPS[finish_reason] ?? finish_reason;
  if (stop_reason === "end_turn" && message.tool_calls?.length) stop_reason = "tool_use";
  if (message.refusal) stop_reason = "refusal";
  if (/^content_filter|SAFETY|PROHIBITED|BLOCKLIST|SPII/.test(stop_reason)) stop_reason = "content_filter";
  reply.complete = true;
  reply.message = { id: json.id || `msg_${randomUUID()}`, type: "message", role: "assistant", model: json.model, content, stop_reason, stop_sequence: null,
    usage: { input_tokens: json.usage?.prompt_tokens ?? 0, output_tokens: json.usage?.completion_tokens ?? 0 } };
  return reply;
}

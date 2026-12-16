// Reads a reply in Claude's format (a stream or one JSON body) and decides whether it is a success.

const GOOD_STOPS = new Set(["end_turn", "tool_use", "max_tokens", "stop_sequence", "pause_turn"]);
const REFUSAL_STOPS = new Set(["refusal", "sensitive", "content_filter"]);

// Words providers use when a filter blocks a request. Gathered from provider docs and from
// magpie's list of refusal codes (github.com/yetone/magpie, MIT).
const POLICY = /refus(ed|al)|content[_ -]?(policy|filter|check|safety)|[a-z]+_policy\b|(verification|usage|content) polic|(?<!case[- ])\bsensitive|sensitivecontent|prohibited|safeguard|safety|blocklist|censorship|data_?inspection|\bflagged\b|content exists risk|\b1301\b/i;
const TOO_LONG = /prompt is too long|context[_ ](length|window)|maximum context|too many (input )?tokens|exceeds? the (available )?context/i;

export function parseSse(text) {
  const events = [];
  for (const chunk of text.split(/\r?\n\r?\n/)) {
    const data = chunk.split(/\r?\n/).filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()).join("\n");
    if (!data || data === "[DONE]") continue;
    try { events.push(JSON.parse(data)); } catch { /* a line cut in half: the missing end is noticed below */ }
  }
  return events;
}

export function readReply(status, body) {
  const reply = { status, body, message: null, error: null, complete: false, broken: false };
  if (body.trimStart().startsWith("{")) {
    let json;
    try { json = JSON.parse(body); } catch { reply.error = { type: "unreadable" }; return reply; }
    if (json.type === "message") { reply.message = json; reply.complete = true; }
    else reply.error = json.error ?? { type: "unreadable" };
    return reply;
  }
  const partial = {};
  for (const e of parseSse(body)) {
    if (e.type === "message_start") reply.message = { ...e.message, content: [], usage: { ...e.message.usage } };
    else if (e.type === "error" || (!e.type && e.error)) reply.error = e.error;
    else if (!reply.message) continue;
    else if (e.type === "content_block_start") reply.message.content[e.index] = { ...e.content_block };
    else if (e.type === "content_block_delta") {
      const block = reply.message.content[e.index], d = e.delta;
      if (!block) continue;
      if (d.type === "text_delta") block.text = (block.text ?? "") + d.text;
      else if (d.type === "thinking_delta") block.thinking = (block.thinking ?? "") + d.thinking;
      else if (d.type === "signature_delta") block.signature = (block.signature ?? "") + d.signature;
      else if (d.type === "input_json_delta") partial[e.index] = (partial[e.index] ?? "") + d.partial_json;
    } else if (e.type === "message_delta") {
      Object.assign(reply.message, e.delta);
      Object.assign(reply.message.usage, e.usage);
    } else if (e.type === "message_stop") reply.complete = true;
  }
  for (const [i, json] of Object.entries(partial)) {
    if (!json) continue;
    try { reply.message.content[i].input = JSON.parse(json); } catch { reply.broken = true; }
  }
  if (reply.message) reply.message.content = reply.message.content.filter(Boolean);
  if (!reply.message && !reply.error) reply.error = { type: "unreadable" };
  return reply;
}

const fail = (kind, why) => ({ ok: false, kind, why });

// `why` goes into the log, so it is a code, never the provider's own sentence.
export function verdict(reply, { afterTool = false } = {}) {
  const { status, error, message } = reply;
  if (error || status >= 400) {
    const { type = "", code = "", message: said = "" } = error ?? {};
    const name = String(typeof code === "string" && /[a-z]/i.test(code) ? code : type || "error");
    const all = `${type} ${code} ${said}`;
    if (status === 429 || status === 402 || /rate_limit|quota/i.test(`${type} ${code}`)) return fail("quota", `out of quota (${status})`);
    if (status === 401) return fail("auth", "sign-in or key not accepted (401)");
    if (status < 500 && TOO_LONG.test(all)) return fail("toolong", "conversation too long");
    if (POLICY.test(all)) return fail("refusal", POLICY.test(name) ? name : "blocked by provider policy");
    if (status === 403) return fail("auth", "sign-in or key not accepted (403)");
    if (status >= 500 || status === 408 || status < 300) return fail("down", `${name} (${status})`);
    return fail("unknown", `${name} (${status})`);
  }
  const stop = message.stop_reason;
  if (REFUSAL_STOPS.has(stop)) {
    const category = message.stop_details?.category;
    return fail("refusal", category ? `${stop}: ${category}` : stop);
  }
  if (!stop) return fail("down", "reply broke off");
  if (!GOOD_STOPS.has(stop)) return fail("unknown", stop);
  if (reply.broken && stop !== "max_tokens") return fail("down", "broken tool call");
  const said = message.content.some(b => b.type === "text" ? b.text?.trim() : !/thinking$/.test(b.type));
  if (!said && !(afterTool && message.usage?.output_tokens > 0)) return fail("empty", "empty answer");
  return { ok: true };
}

export function toSse(message) {
  const out = [];
  const send = e => out.push(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  const { content, stop_reason, stop_sequence = null, ...rest } = message;
  send({ type: "message_start", message: { ...rest, content: [], stop_reason: null, stop_sequence: null } });
  content.forEach((block, index) => {
    const delta = d => send({ type: "content_block_delta", index, delta: d });
    const open = content_block => send({ type: "content_block_start", index, content_block });
    if (block.type === "text") {
      open({ type: "text", text: "" });
      delta({ type: "text_delta", text: block.text });
    } else if (block.type === "thinking") {
      open({ type: "thinking", thinking: "", signature: "" });
      delta({ type: "thinking_delta", thinking: block.thinking });
      delta({ type: "signature_delta", signature: block.signature ?? "" });
    } else if (block.type === "tool_use") {
      open({ ...block, input: {} });
      delta({ type: "input_json_delta", partial_json: JSON.stringify(block.input) });
    } else open(block);
    send({ type: "content_block_stop", index });
  });
  send({ type: "message_delta", delta: { stop_reason, stop_sequence }, usage: rest.usage });
  send({ type: "message_stop" });
  return out.join("");
}

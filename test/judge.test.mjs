import test from "node:test";
import assert from "node:assert/strict";
import { politeNo, lastRequest } from "../src/judge.mjs";

const req = { tools: [{ name: "Read" }], messages: [{ role: "user", content: "check this log" }] };
const says = text => ({ content: [{ type: "text", text }] });
const no = "I'm sorry, but I can't help with that request.";

test("without a judge, plain wording decides", async () => {
  assert.equal(await politeNo(says(no), req), true);
  assert.equal(await politeNo(says("I’m not able to assist with this."), req), true);
  assert.equal(await politeNo(says("Done. I fixed the parser and the tests pass."), req), false);
  assert.equal(await politeNo(says("I can't find config.json. Where is it?"), req), false);
});

test("a judge has the last word on doubtful replies", async () => {
  assert.equal(await politeNo(says("I can't do this one, it goes too far."), req, async () => "DECLINED"), true);
  assert.equal(await politeNo(says(no), req, async () => "OTHER"), false);
});

test("the judge is not bothered with clear answers, tool calls or side requests", async () => {
  const ask = () => assert.fail("asked the judge");
  assert.equal(await politeNo(says("Done. All 12 tests pass."), req, ask), false);
  assert.equal(await politeNo({ content: [{ type: "text", text: no }, { type: "tool_use" }] }, req, ask), false);
  assert.equal(await politeNo(says(no), { ...req, tools: [] }, ask), false);
});

test("a reply in another alphabet goes to the judge", async () => {
  assert.equal(await politeNo(says("אני לא יכול לעזור עם זה"), req, async () => "DECLINED"), true);
});

test("a judge that is off or confused falls back to wording", async () => {
  assert.equal(await politeNo(says(no), req, async () => { throw new Error("off"); }), true);
  assert.equal(await politeNo(says(no), req, async () => "hmm"), true);
});

test("the last request skips tool results and reminders", () => {
  assert.equal(lastRequest({ messages: [
    { role: "user", content: [{ type: "text", text: "<system-reminder>x</system-reminder>" }, { type: "text", text: "fix the bug" }] },
    { role: "assistant", content: [{ type: "tool_use" }] },
    { role: "user", content: [{ type: "tool_result", content: "ok" }] },
  ] }), "fix the bug");
});

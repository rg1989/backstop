import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaults, load, save, move, setOn, add, remove, setJudge, state } from "../src/config.mjs";

const names = c => c.models.map(m => m.name);
const three = () => ({ ...defaults(), models: ["a", "b", "c"].map(name => ({ name, format: "claude", url: "https://x.test", model: "m", key: "K", on: true })) });

test("the starting list has Claude first and includes DeepSeek", () => {
  assert.equal(names(defaults())[0], "claude");
  assert.ok(names(defaults()).includes("deepseek"));
});

test("move puts a model at a place and keeps the rest in order", () => {
  assert.deepEqual(names(move(three(), "c", 1)), ["c", "a", "b"]);
  assert.deepEqual(names(move(three(), "a", 99)), ["b", "c", "a"]);
  assert.throws(() => move(three(), "zzz", 1), /no model called zzz/);
  assert.throws(() => move(three(), "a", NaN), /place/);
});

test("on and off", () => {
  assert.equal(setOn(three(), "b", false).models[1].on, false);
});

test("a pasted key is refused and not repeated back", () => {
  const key = "sk-abc123secret";
  assert.throws(() => add(three(), { name: "d", url: "https://x.test", model: "m", key }), e => /name of an environment variable/.test(e.message) && !e.message.includes(key));
});

test("add checks its input", () => {
  assert.deepEqual(names(add(three(), { name: "d", url: "https://x.test", model: "m", key: "D_KEY" })), ["a", "b", "c", "d"]);
  assert.throws(() => add(three(), { name: "a", url: "https://x.test", model: "m" }), /already/);
  assert.throws(() => add(three(), { name: "d", url: "file:///etc/passwd", model: "m" }), /http/);
  assert.throws(() => add(three(), { name: "d", url: "https://x.test" }), /model/);
  assert.deepEqual(names(remove(three(), "b")), ["a", "c"]);
});

test("a model without its key is not ready", () => {
  const m = three().models[0];
  assert.equal(state(m, {}), "needs K");
  assert.equal(state(m, { K: "x" }), "ready");
  assert.equal(state({ ...m, on: false }, {}), "off");
});

test("the judge must be a model backstop can name", () => {
  assert.throws(() => setJudge(defaults(), "claude"), /judge/);
  assert.equal(setJudge(defaults(), "glm").judge, "glm");
  assert.equal(setJudge(defaults(), null).judge, null);
});

test("saving and loading, for this user only", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bs-")), "sub", "config.json");
  assert.deepEqual(names(load(file)), names(defaults()));
  save(three(), file);
  assert.deepEqual(names(load(file)), ["a", "b", "c"]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  fs.writeFileSync(file, "{oops");
  assert.throws(() => load(file), /config\.json/);
});

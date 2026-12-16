import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaults, add, update, state } from "../src/config.mjs";
import { setKey, withSaved } from "../src/keys.mjs";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "bs-keys-"));
Object.assign(process.env, { BACKSTOP_HOME: home, BACKSTOP_KEYS: "file" }); // never the real Keychain
test.after(() => fs.rmSync(home, { recursive: true }));
const model = (c, name) => c.models.find(m => m.name === name);

test("a saved key makes a model ready and wins over the shell", () => {
  const c = setKey(defaults(), "deepseek", "  sk-test-12345678\n");
  assert.equal(withSaved(c, {}).DEEPSEEK_API_KEY, "sk-test-12345678"); // gitleaks:allow (made up)
  assert.equal(withSaved(c, { DEEPSEEK_API_KEY: "from-shell" }).DEEPSEEK_API_KEY, "sk-test-12345678"); // gitleaks:allow (made up)
  assert.equal(state(model(c, "deepseek"), withSaved(c, {})), "ready");
  assert.ok(!JSON.stringify(c).includes("sk-test"), "the settings never hold the key");
  assert.equal(fs.statSync(path.join(home, "keys.json")).mode & 0o777, 0o600);
});

test("a replaced key is used at once, a deleted key falls back to the shell", () => {
  let c = setKey(defaults(), "glm", "first-key-1");
  assert.equal(withSaved(c, {}).ZAI_API_KEY, "first-key-1");
  c = setKey(c, "glm", "second-key-2");
  assert.equal(withSaved(c, {}).ZAI_API_KEY, "second-key-2");
  c = setKey(c, "glm", null);
  assert.equal(withSaved(c, { ZAI_API_KEY: "shell" }).ZAI_API_KEY, "shell");
  assert.ok(!fs.readFileSync(path.join(home, "keys.json"), "utf8").includes("second-key-2"));
});

test("a model without a key name gets one", () => {
  const c = setKey(add(defaults(), { name: "my-model.2", url: "https://x.test", model: "m" }), "my-model.2", "abcdefgh");
  assert.equal(model(c, "my-model.2").key, "MY_MODEL_2_API_KEY");
});

test("bad keys are turned away without being repeated", () => {
  for (const bad of ["", "short", "has space inside", 'quo"te-12345', "back\\slash-123", "line\nbreak-1234"])
    assert.throws(() => setKey(defaults(), "glm", bad), e => !bad || !e.message.includes(bad));
  assert.throws(() => setKey(defaults(), "claude", "abcdefgh"), /sign-in/);
});

test("editing a model keeps its place, its key and the judge", () => {
  const c = { ...defaults(), judge: "glm" };
  const next = update(c, "glm", { name: "glm-fast", model: "glm-5.3-flash", context: 1000 });
  assert.deepEqual(next.models.map(m => m.name), ["claude", "deepseek", "glm-fast"]);
  assert.equal(next.judge, "glm-fast");
  assert.deepEqual(next.models[2], { ...c.models[2], name: "glm-fast", model: "glm-5.3-flash", context: 1000 });
  assert.equal("context" in update(next, "glm-fast", { context: null }).models[2], false);
});

test("editing checks its input like adding does", () => {
  assert.throws(() => update(defaults(), "glm", { name: "deepseek" }), /already/);
  assert.throws(() => update(defaults(), "glm", { url: "ftp://x" }), /http/);
  assert.throws(() => update(defaults(), "glm", { model: "" }), /model/);
  assert.throws(() => update(defaults(), "claude", { model: "x" }), /sign-in/);
  assert.equal(update(defaults(), "glm", { on: false, key: "X", junk: 1 }).models[2].key, "ZAI_API_KEY", "other fields are ignored");
});

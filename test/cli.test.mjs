import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/backstop.mjs", import.meta.url));
function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bs-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  return Object.assign((args, env = {}) => spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: dir, BACKSTOP_HOME: dir, BACKSTOP_KEYS: "file", ...env } }), { dir });
}

test("list, move, off and on", t => {
  const run = home(t);
  assert.match(run(["list"]).stdout, /1 +claude[\s\S]*2 +deepseek .*needs DEEPSEEK_API_KEY/);
  assert.match(run(["move", "glm", "1"]).stdout, /1 +glm/);
  assert.match(run(["off", "deepseek"]).stdout, /deepseek .*off/);
  assert.match(run(["list"], { ZAI_API_KEY: "x" }).stdout, /1 +glm .*ready/);
});

test("add by preset name or in full, and never store a key", t => {
  const run = home(t);
  assert.match(run(["add", "gemini"]).stdout, /gemini .*needs GEMINI_API_KEY/);
  assert.match(run(["add", "mine", "--url", "http://localhost:8080", "--model", "m", "--format", "claude", "--context", "65536"]).stdout, /mine .*ready/);
  const bad = run(["add", "x", "--url", "https://x.test", "--model", "m", "--key", "sk-secret"]);
  assert.equal(bad.status, 1);
  assert.ok(!(bad.stderr + bad.stdout).includes("sk-secret"));
});

test("mistakes get a plain sentence, not a stack trace", t => {
  const run = home(t);
  for (const args of [["move", "nope", "1"], ["move", "glm"], ["frobnicate"], ["add", "x"], ["list", "--wat"]]) {
    const r = run(args);
    assert.equal(r.status, 1, args.join(" "));
    assert.ok(r.stderr.length > 5 && !r.stderr.includes("    at "), r.stderr);
  }
});

test("backstop claude starts claude pointed at itself and passes on arguments and exit code", t => {
  const run = home(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bs-bin-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, "claude"), '#!/bin/sh\necho "$ANTHROPIC_BASE_URL|$*"\nexit 7\n', { mode: 0o755 });
  const r = run(["claude", "-p", "hi there"], { PATH: `${dir}:${process.env.PATH}` });
  assert.match(r.stdout, /^http:\/\/127\.0\.0\.1:\d+\|-p hi there$/m);
  assert.equal(r.status, 7);
  assert.match(run(["claude"], { PATH: "/nowhere" }).stderr, /claude/i);
});

test("no Claude account is needed when Claude is not on the list", t => {
  const run = home(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bs-bin-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, "claude"), '#!/bin/sh\necho "token=$ANTHROPIC_AUTH_TOKEN"\n', { mode: 0o755 });
  const env = { PATH: `${dir}:${process.env.PATH}` };
  assert.equal(run(["claude"], env).stdout.trim(), "token=", "with Claude on the list, its own sign-in is used");
  run(["off", "claude"]);
  assert.equal(run(["claude"], env).stdout.trim(), "token=backstop");
});

test("backstop key saves a piped key without showing it, and forgets it", t => {
  const run = home(t);
  const key = (args, input) => spawnSync(process.execPath, [bin, "key", ...args], { encoding: "utf8", input, env: { PATH: process.env.PATH, HOME: run.dir, BACKSTOP_HOME: run.dir, BACKSTOP_KEYS: "file" } });
  const r = key(["deepseek"], "cli-secret-123\n");
  assert.match(r.stdout, /deepseek .*ready/);
  assert.ok(!(r.stdout + r.stderr).includes("cli-secret"));
  assert.match(key(["deepseek", "--forget"]).stdout, /needs DEEPSEEK_API_KEY/);
  assert.equal(key(["deepseek"], "").status, 1);
});

test("setup never holds up Claude Code in a script", t => {
  const run = home(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bs-bin-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, "claude"), "#!/bin/sh\necho started\n", { mode: 0o755 });
  assert.equal(run(["claude", "-p", "x"], { PATH: `${dir}:${process.env.PATH}` }).stdout.trim(), "started");
});

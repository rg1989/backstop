#!/usr/bin/env node
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import * as config from "../src/config.mjs";
import { createServer } from "../src/server.mjs";
import { log, readLog } from "../src/log.mjs";

const HELP = `backstop: when one model refuses, the next one on your list carries on.

  backstop claude [...]      start Claude Code through backstop
  backstop ui                open the settings page
  backstop serve             run it for other tools (--port, 4141 by default)

  backstop list              show your models in order
  backstop move NAME PLACE   change the order, 1 is first
  backstop on NAME           use a model
  backstop off NAME          skip a model
  backstop add NAME          add one: ${Object.keys(config.presets).join(", ")}
                             (ollama also needs --model), or any other with
                             --url --model --key --format --context
  backstop remove NAME       take one off the list
  backstop judge NAME        let this model spot polite refusals ("off" to stop)
  backstop log               show recent switches

--key takes the NAME of an environment variable. backstop never stores keys.`;

function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map(r => String(r[i]).length)));
  return rows.map(r => r.map((c, i) => String(c).padEnd(widths[i])).join("  ").trimEnd()).join("\n");
}

function show(c) {
  if (!c.models.length) return console.log("Your list is empty. Add a model with: backstop add claude");
  console.log(table(c.models.map((m, i) => [i + 1, m.name, m.model ?? "your Claude sign-in", config.state(m) + (c.judge === m.name ? ", judge" : "")])));
}

const listen = port => new Promise((ok, no) => {
  const server = createServer({ load: () => config.load(), save: c => config.save(c), log, readLog });
  server.once("error", no).listen(port, "127.0.0.1", () => ok(server));
});

async function runClaude(args) {
  const server = await listen(0);
  const env = { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}` };
  // Without Claude on the list no account is needed, but Claude Code won't start without some token.
  if (!config.load().models.some(m => m.on && config.usesClaudeLogin(m))) env.ANTHROPIC_AUTH_TOKEN ??= "backstop";
  const child = spawn("claude", args, { stdio: "inherit", env });
  process.on("SIGINT", () => {}); // Ctrl+C belongs to Claude Code
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  child.on("error", () => { console.error("Can't start Claude Code. Is the claude command installed?"); process.exit(1); });
  child.on("exit", code => process.exit(code ?? 1));
}

async function serve(port, open) {
  const url = `http://127.0.0.1:${port}`;
  try {
    await listen(port);
    console.log(`backstop is running at ${url}\nPress Ctrl+C to stop.`);
  } catch (e) {
    if (e.code !== "EADDRINUSE") throw e;
    const ours = await fetch(`${url}/backstop/state`).then(r => r.ok, () => false);
    if (!ours || !open) throw new Error(`Port ${port} is already in use. Try another one with --port`);
  }
  if (open) {
    const [cmd, ...args] = { darwin: ["open"], win32: ["cmd", "/c", "start", ""] }[process.platform] ?? ["xdg-open"];
    spawn(cmd, [...args, url], { stdio: "ignore" }).on("error", () => {});
  }
}

async function main([command = "help", ...rest]) {
  if (command === "claude") return runClaude(rest);
  const text = { type: "string" };
  const { values, positionals: [name, place] } = parseArgs({ args: rest, allowPositionals: true, options: { port: text, url: text, model: text, key: text, format: text, context: text } });
  const change = next => show(config.save(next));
  const port = Number(values.port ?? 4141);
  switch (command) {
    case "help": case "--help": case "-h": return console.log(HELP);
    case "list": return show(config.load());
    case "ui": return serve(port, true);
    case "serve": return serve(port, false);
    case "move": return change(config.move(config.load(), name, Number(place)));
    case "on": case "off": return change(config.setOn(config.load(), name, command === "on"));
    case "remove": return change(config.remove(config.load(), name));
    case "judge": return change(config.setJudge(config.load(), name === "off" ? null : name ?? ""));
    case "add": {
      if (name === "claude") return change({ ...config.load(), models: [...config.load().models.filter(m => m.name !== "claude"), config.defaults().models[0]] });
      return change(config.add(config.load(), { ...config.presets[name], ...values, name, ...(values.context && { context: Number(values.context) }) }));
    }
    case "log": {
      const entries = readLog().slice(-20);
      return console.log(entries.length ? table(entries.map(e => [new Date(e.time).toLocaleString(), e.model, e.why, e.next ? `→ ${e.next}` : "no model left"])) : "No switches yet.");
    }
    default: throw new Error(`There is no command called ${command}. See: backstop help`);
  }
}

main(process.argv.slice(2)).catch(e => { console.error(e.message.split("\n")[0]); process.exitCode = 1; });

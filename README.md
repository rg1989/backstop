# backstop

When one AI model refuses or fails, Claude Code carries on with the next model on your list, in the same session.

<img src="docs/images/switch.png" width="780" alt="Claude Code working on a bug. One line says: backstop: demo stopped (refusal: test) → glm. Below it, the bug is fixed.">

*A real session. The first model, "demo", is a test provider that always refuses, so GLM does the work.*

## Start

You need Node 20 or later and Claude Code. There is nothing else to install.

```bash
git clone https://github.com/rg1989/backstop && cd backstop && npm link
```

```bash
backstop claude
```

That starts Claude Code through backstop. Plain `claude` is not changed.

The list starts with Claude, DeepSeek and GLM:

- **Claude** uses the sign-in Claude Code already has. If you turn Claude off, you don't need a Claude account.
- **The others** need an API key in an environment variable, such as `DEEPSEEK_API_KEY` or `ZAI_API_KEY`. Models without a key are skipped.

## Settings page

```bash
backstop ui
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-dark.png">
  <img src="docs/images/settings-light.png" width="600" alt="The settings page: five models in order, each with a checkbox, its state and up and down arrows. Below are the model that checks polite refusals and a list of recent switches.">
</picture>

*Shown with sample data.*

Drag a model, or use its arrows, to change the order. The checkbox turns it on or off. Below the list you choose what checks for polite refusals, and see which models were skipped and why.

Changes apply to the next message, also in sessions that are already open.

## Commands

### Run it

| Command | What it does |
|---|---|
| `backstop claude` | Starts Claude Code through backstop. Anything you add is passed on, for example `backstop claude --continue` |
| `backstop ui` | Opens the settings page in your browser |
| `backstop serve` | Runs backstop for other tools that accept Claude's format, at `http://127.0.0.1:4141`. Use `--port` for another port |
| `backstop help` | Lists all commands |

### Choose models and their order

| Command | What it does |
|---|---|
| `backstop list` | Shows your models in order, and whether each one is ready |
| `backstop move glm 1` | Moves GLM to first place |
| `backstop off claude` | Skips Claude, but keeps it on the list |
| `backstop on claude` | Uses Claude again |
| `backstop add gemini` | Adds a model backstop knows: `gemini`, `openai`, `openrouter`, `deepseek`, `glm` or `claude` |
| `backstop add ollama --model NAME` | Adds a local Ollama model |
| `backstop remove gemini` | Takes Gemini off the list |

### Check refusals and history

| Command | What it does |
|---|---|
| `backstop log` | Shows the latest switches and the reason for each |
| `backstop judge glm` | Lets GLM decide whether a doubtful reply is a [polite refusal](#polite-refusals) |
| `backstop judge off` | Goes back to checking the wording only |

## Add any other model

This works for any model that accepts Claude's format or OpenAI chat:

```bash
backstop add mine --url http://localhost:8080 --model my-model --format claude --context 65536
```

| Option | Meaning |
|---|---|
| `--url` | The provider's address |
| `--model` | The model to ask for |
| `--format` | `claude` or `openai`. The default is `openai` |
| `--key` | The name of the environment variable that holds the key, never the key itself |
| `--context` | The model's limit in tokens. backstop skips it when a conversation is longer |

## What counts as a failure

Every provider refuses in its own way, so backstop checks for success instead. A reply must end normally, contain something, and not be a polite no. Anything else goes to the next model:

| | Example | What happens |
|---|---|---|
| Refusal signal | Claude `refusal`, Gemini `SAFETY`, OpenAI `cyber_policy`, GLM `sensitive` | Next model, and the session stays there |
| Blocked midway | Text starts, then the filter stops it | The half reply is thrown away |
| Polite no | "I can't help with that" | Found by wording, or by a judge model |
| Unknown or empty | Gemini `OTHER` | One retry if empty, then the next model |
| Out of quota | 429 | Next model until the quota resets |
| Provider down | 5xx, dropped connection | One retry, then the next model |

If no model gives an answer, you see the reason for each one.

## Polite refusals

Some models refuse in an ordinary reply, such as "I can't help with that". By default backstop spots these by their wording.

`backstop judge glm` lets a model on your list decide instead when a reply is doubtful. It catches more than wording alone, and handles replies that aren't in English. That model then sees your last request and the reply, so pick one you trust with them.

## Good to know

- **Privacy:** every model that is on may receive your whole conversation. Turn off the ones that shouldn't.
- Replies are held until complete, so they appear all at once.
- A model that quietly skips part of a task is not noticed.
- backstop never rewords your request. Each provider's terms still apply to what you send.
- Tested live with GLM and Gemini. Claude, DeepSeek and OpenAI are covered by automated tests with simulated replies so far.
- Anthropic does not support using Claude Code with other companies' models, so an update may break this.

## Security

- It listens on your computer only and turns away requests from other websites.
- It stores the names of your key variables, never the keys.
- Your Claude sign-in and account id are sent to Anthropic only.
- The log holds the time, the model and a reason code. It never holds prompts or replies.

Settings and log: `~/.config/backstop`. Design: [docs/design.md](docs/design.md). Tests: `npm test`.

The refusal codes were gathered from provider documentation and from [magpie](https://github.com/yetone/magpie) (MIT).

# backstop

When one AI model refuses or fails, Claude Code carries on with the next model on your list, in the same session.

```text
↪ backstop: claude stopped (refusal: cyber) → glm
```

It needs Node 20 or later and Claude Code. It has no other dependencies.

## Start

```bash
git clone https://github.com/rg1989/backstop && cd backstop && npm link
```

```bash
backstop claude
```

That starts Claude Code through backstop. Plain `claude` is not changed.

The list starts with Claude, DeepSeek and GLM. Models without a key are skipped. backstop reads keys from environment variables such as `DEEPSEEK_API_KEY` and `ZAI_API_KEY`. Claude uses the sign-in Claude Code already has. If Claude is not on your list, you don't need a Claude account.

## Change the order

`backstop ui` opens a small page where you drag models into order and turn them on or off. The terminal does the same:

```text
backstop list
backstop move glm 1
backstop off claude
backstop add gemini        also: openai, openrouter, deepseek, glm, ollama
backstop judge glm
backstop log
```

Changes apply to the next message, also in sessions that are already open.

Any other model works if it accepts Claude's format or OpenAI chat:

```bash
backstop add mine --url http://localhost:8080 --model my-model --format claude --context 65536
```

`--context` makes backstop skip the model when the conversation is too long for it.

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

`backstop judge NAME` lets a model on your list decide whether a doubtful reply is a refusal. It catches more than wording alone, and handles replies that aren't in English. That model then sees your last request and the reply, so pick one you trust with them.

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

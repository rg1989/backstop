# backstop: design

**Goal:** if any model on your list will do the task, the task gets done, however the others refuse.

## Rule
Every provider refuses differently, so backstop does not look for refusals. It looks for success.
A reply passes only if all of these are true:

1. The HTTP status is 2xx and the reply ended normally, with a stop reason we know.
2. It has text or a tool call. One exception: an empty end right after a tool result, with tokens counted, is normal.
3. It is not a polite "I can't help with that".

Anything else goes to the next model.

## Parts
| File | Job |
|---|---|
| `src/reply.mjs` | Read a reply in Claude's format, decide pass or fail, write a reply back out |
| `src/openai.mjs` | Translate between Claude's format and OpenAI chat (Gemini, OpenAI, OpenRouter and others) |
| `src/judge.mjs` | Spot a polite no: wording first, then a model you choose |
| `src/config.mjs` | The list of models, shared by the page and the terminal |
| `src/server.mjs` | Local server: walks the list, serves the settings page |
| `src/keys.mjs` | API keys: macOS Keychain, or a private file elsewhere |
| `ui/` | Source of the settings page and the first setup (React, shadcn/ui) |
| `src/page.html` | The built page, one file |
| `bin/backstop.mjs` | Terminal commands |

Nothing to install to run it, Node 20 or later. Only `ui/` has packages, and only to build the page.

## Behaviour
- **Holding:** a reply is held until it is complete. Pings keep the connection open meanwhile.
- **Failure kinds:**
  - `refusal`, `unknown`, `empty`: go on, and the session stays on the model that accepts.
  - `quota`: go on, and rest that model until its reset time.
  - `down`, `auth`: go on, and rest that model for a minute.
  - `toolong`: from the session's current model, return it so the agent compacts. From a fallback, skip.
- **All failed:** if every model only sent an ordinary provider error, the agent gets the first one. Otherwise it gets a message listing each reason.
- **Thinking blocks** are signed by the model that wrote them. Signatures are tagged with the model's name on the way in, and only the owner gets them back.
- **No rewording.** Every model gets the same request. backstop never edits a prompt to get past a filter.

## Security
- Listens on 127.0.0.1 only. Rejects other Host names and other sites' Origins.
- The config holds names of keys, never keys. A saved key is used before one from the shell.
- The page's scripts are allowed by fingerprint, so no other script can run in it.
- The agent's own sign-in and account id go to Anthropic only.
- The log holds time, model and reason code. Never prompts or replies.

## Build order
1. Reply reading and verdict
2. Config and judge
3. Server: fallback, sticky session, resting, signatures
4. OpenAI translator
5. Terminal commands and page
6. Live tests, secret scan, publish

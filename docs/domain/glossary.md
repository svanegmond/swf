# Glossary

**pi-durable** — the library that stores conversations and tasks in SQLite and resumes them after a restart.

**factory** — the persistent app for one workspace: a team of agents on one pi-durable harness, with its pages, configuration and schedules.

**workspace** — the directory `SWF_ROOT` names; `pages/`, `.swf/`, and `SYSTEM_PROMPT.md` live under it.

**page** — a markdown file under `pages/` that is part of the product the factory and the UI share.

**workspace file** — any file under the workspace; coding tools and the workspace RPCs reach every one, and page tools reach only `pages/`.

**view** — a registered, non-file target the middle panel can show by id.

**Pulse** — the first view (`pulse`); read-only live factory heat, in-flight tasks, session spend, and context pressure.

**Agent surface** — the view `agent-surface` whose body is the document the agent last pushed.

**surface file** — a JSON file under `pages/` whose name ends in `.surface.json` and whose body matches the Agent surface document shape; Focus renders it with the same block parser and renderer as the Agent surface view.

**Cron** (view) — the read-only registered view `cron` that lists scheduled jobs grouped by Run as, their next run, last result, and recent history from the live cron service; a run in the history opens the conversation it ran in, at that run. Editing jobs stays in Settings.

**Run as** — the agent a cron job runs as, `runAs` on the job: `lead` or a member's handle. Each run is queued into that agent's own conversation, after any live turn, so the agent answers with its history, lane and prompt layers. Settings reject retiring a member while a cron job names that handle in `runAs`. Without a Run as, each run is a new task-owned conversation on the subagent preset, without `swf_*` or subagent tools, listed in Lead's conversation.

**sidebar mode** — which body the left panel shows: the `pages/` tree, the whole workspace tree, or git changes. The heading becomes a picker only when `.swf/ui.json` `sidebar.modes` offers more than one.

**cast** — the views `ui.json` `cast` pins in the top bar; empty renders nothing. Not the file tree, not page shortcuts.

**harness** — the pi-durable `Harness` that owns storage, the registry, and the root conversation.

**harness extension** — a module under `harness_engineering/` that adds tools or host hooks and appears as a Settings card.

**egress router** — the one process on a host that holds upstream credentials and forwards a factory's requests to upstream services; a factory never holds those credentials. Example: a shared host router that answers `GET /routes` for `pi` with `openrouter`, `openai-codex`, `anthropic` and `opencode-go`.

**egressor** — a factory or agent that authenticates to the egress router with its own key (the egressor key: `egressors.<id>.key` in the router's `state.json`, at least 16 letters, digits, `-` or `_`) and is granted upstream services. Avoid: caller, client, vertical. Example: `laneway`.

**upstream service** — an external API the router can reach, identified by an id that is also its URL prefix (`/` + id) and, where pi has one, its pi provider id; it declares its origin, base path, the credential issuer that fits it and its permissions. Example: `google-gmail`, reached at `/google-gmail/gmail/v1/users/me/messages`.

**permission** — a named list of method and path rules on one upstream service; nothing implies another permission. Example: `send` on `google-gmail` allows only `POST gmail/v1/users/me/messages/send`; OpenRouter, Codex, Anthropic and OpenCode Go each have one permission, `use`.

**grant** — the router's approval for one egressor on one upstream: the permissions it holds there and the credential the router sends. The `grants` section of `state.json` is the operator's approval. Example: `laneway` on `google-drive` holds `read`, `write`, `share` with credential `google-laneway`.

**credential** — a named entry in the router's `state.json` holding the credential value the router sends, a `key` or an `oauth` login the router refreshes and saves back, issued by one issuer (`openrouter`, `opencode`, `openai`, `anthropic`, `google`) and fitting only upstreams that name that issuer. Egressors never hold one. Example: `codex`, the OpenAI login that `unlimiter`, `main` and `pi` all use for `openai-codex`.

**egressor key** — the bearer an egressor presents to the router: `egressors.<id>.key` in `state.json`, 16 or more letters, digits, `-` or `_` (no dot). Stored as used, unhashed; it differs from every other egressor key and the metrics key. Avoid: secret, identity, token (a token is an LLM unit of work). Example: the key `pi` holds.

**usage row** — the router's count for one local day, egressor, upstream and model in `usage.json`: `requests`, `input` tokens (cached included), `cached`, `output` and the `cost` replies reported (null when none did). Kept 90 days; disposable. Avoid: usage record, log. Example: `2026-11-21`, `pi`, `openrouter`, `anthropic/claude-sonnet-4.5`.

**console** — the router's operator web interface at `/console/` on its egress listener, behind the `console-password` file in the state directory (`scrypt$<salt hex>$<hash hex>`; delete it to reset). The only place the operator edits grants, egressors and credentials (keys pasted, OAuth logins made), exports and imports the state. Avoid: dashboard, admin. Example: `http://127.0.0.1:8888/console/`.

**pending login** — an OAuth login the router opened in memory and the operator has not finished: Codex shows a device code and address and the router finishes by itself; Anthropic and Google show an address and wait for what the operator pastes back. It lives 15 minutes, is single-use, and a finished one replaces the credential of that name. Avoid: session, OAuth flow. Example: the Google re-login for `google-laneway`.

**grant version** — a previous grants section kept as `grants/<ISO time>.json` in the router's state directory each time a change replaces the grants; the newest 10 are kept, and restoring one writes a version of the grants it replaces. Avoid: backup, snapshot (that is the router's computed view). Example: `grants/2026-11-21T15:20:41.123Z.json`.

**headroom** — the latest subscription usage a credential's upstream reported, in response headers or in its credential check's reply body, per window (`5h`, `7d`, and `month` for OpenCode Go), as percent used (0–100); the `windows` of the credential's seen record (`{ credential, status?, at?, renewed?, windows? }`: the latest forwarded reply's status and time, the last renewal, and headroom), saved in `usage.json` (version 3) so it survives a restart; deleting the credential drops the record; `egress_credential_headroom` on `/metrics`. Example: `codex` at `5h` 42.5 (percent used).

**credential value** — what a credential holds for the router to send upstream: a key's `key`, or an OAuth login's `access`, `refresh`, `expires` (and `accountId`). `credentials.mjs` is the only place a request path reads one, and `oauth.mjs` reads a login to refresh it; it never reaches `/routes`, an error or a log. Example: the `access` of `codex`.

**typecheck and build** — the check `factory_reload` runs before restarting, `npm run typecheck` then `npm run build`, refusing the reload on failure.
Avoid: gate, gates.

**cron precondition** — a shell command on a cron job that must exit 0 before the job runs; its stdout fills the prompt placeholder.
Avoid: gate, require.

**model ref** — the provider and model id string the factory resolves at runtime, such as `openrouter/anthropic/claude-sonnet-4.5` or `openrouter/~anthropic/claude-sonnet-latest`.
Avoid: slug (alone), model string.

**model config** — a model ref plus its reasoning effort.
Avoid: binding, profile, posture.

**active model config** — `models.active`, the model config the root agent runs now. Changing it does not change any preset.
Avoid: binding.

**preset** — an entry in `models.presets`: a kebab-case slug and a model config.
Avoid: profile.

**subagent preset** — the preset `models.subagent` names; subagents, background agents, and cron jobs without a Run as run on it, or on the active model config when it is unset.
Avoid: subagent tier, subagent grade.

**reasoning effort** — `none`, `low`, `medium`, `high`, or `max` on a model config. The harness has no medium, so medium runs as high.
Avoid: thinking level (the harness's own word, not a setting).

**model catalog** — OpenRouter's live `GET /api/v1/models?output_modalities=all` response, cached on disk at `.swf/state/openrouter-catalog.json`; the only source of model facts. A **chat model** is one that writes text; only chat models can be the active model or a preset.
Avoid: model-catalog.json, extract, rankings.

**capability index** — the per-ref rows derived from the model catalog: price, expense tier, context, modalities, tools, reasoning efforts, agentic score.

**agentic score** — the Artificial Analysis agentic index OpenRouter publishes for a model; a `~` alias shows its target's. Unscored models show none.

**expense tier** — free, budget, standard, gold, or platinum, from the blended price (3 × prompt + completion) / 4 in $ per million tokens.
Avoid: tier (alone), grade.

**capability map** — the picture of what the factory can do along seven axes, today's shape against the shape each destination needs.

**axis** — one direction the factory grows in: Senses, Expression, Initiative, Reach, Company, Authority or Self-change.

**rung** — one step outward on an axis, named as an outcome.
Avoid: feature, socket.

**level** — how well a rung is established: exists (built and tested), demonstrated (shown working end to end on a running factory, by an acceptance drill or a project), or reliable (a project relied on it repeatedly, or a recovery worked).
Avoid: maturity, coverage.

**project** — work outside swf that uses a factory and drives its growth, with its own repository and beads, such as ficsit-unlimiter or personal-hub.

**destination** — an experience a project needs, stated as the rung it needs on each axis. The bead label keeps the form `usecase:<destination>`.
Avoid: town, epic.

**roadmap bead** — a swf bead for a destination that points at the project beads doing the work.

**on route / upkeep / off track** — a bead that serves a destination; a bead that fixes or hardens existing capability; any other open bead.

**devlog** — `docs/maps/devlog.tsv`, the dated record of what was tried, why, the evidence, and the result.
Avoid: decision trail, changelog.

**edition** — a generated, dated snapshot of the maps (not committed), for reading and retrospectives, never instructions.

**agent** — Lead or a member: a long-lived conversation with its own prompt layers, model preset and list. Subagents and background agents belong to the work that launched them and are not agents of the team.
Avoid: bot, assistant.

**team** — the factory's agents: Lead and its members.

**Lead** — the agent on the factory's root conversation; it leads the team and is in every room.
Avoid: orchestrator, root agent, manager.

**member** — an agent the operator adds beside Lead, with a handle, name, role, lane and list.
Avoid: specialist, teammate.

**roster** — the team's members and their settings.

**handle** — a member's short, stable id, used in mentions and as its pages folder name.

**role** — a member's one-line job title, the name others use when they address it in words.

**lane** — the kind of work a member owns; work in another member's lane goes to that member.
Avoid: specialty.

**list** — what the sidebar shows for the selected agent: the rooms for Lead, and the member's `pages/<handle>/` folder under its list label for a member.

**list label** — the name a member gives its list, such as "Contracts".

**operator** — the person who owns the factory and works with its team.
Avoid: engineer, user, human, you.

**room** — a shared conversation among some agents and the operator, with a title, participants, and an open or closed state. Rooms belong to the team: while the roster has no member the team extension is off, so rooms and team tools are unavailable until a member joins again.
Avoid: conversation (for this), chat room, channel, thread.

**participant** — an agent in a room; the operator can read and post in every room.

**post** — one attributed message in a room.
Avoid: message (for room entries).

**mention** — an `@handle` in a post that asks that agent to reply; `@all` asks every participant.
Avoid: address, tag.

**delivery** — a post as it arrives in another participant's own conversation, shown as "From X in <room>"; it reaches a participant that the post mentions (every participant for `@all`) or replies to, and every participant when the operator's post mentions no one. An agent's post that mentions no one and replies to no one wakes no agent, and neither does a post at hop 8 or more.

**hop** — a post's place in a chain of agents waking each other: 0 for the operator's posts and for an agent's posts outside any delivery, else one more than the post whose delivery the agent's run is handling; at hop 8 the chain stops until the operator posts.



**decision** — a question an agent puts to the operator in a room, with two to five choices; the operator's pick, or free text, is posted as a reply to the agent that asked. A decision has no delivery; only its answer reaches the agents.
Avoid: ask, question card, questionnaire.

**status line** — an agent's own one-line status (idle, working, waiting, needs-operator or done) with a short text.

**conversation tree** — one conversation and every branch made from it, and from those branches, each linked to the turn it left from; the Conversations view draws it.
Avoid: fork graph.

**branch** — a new conversation made from a source conversation, either an edit (a past user prompt replaced) or an aside (a side question while the source keeps running); it sends its result back to its source.
Avoid: rewind.

**conversation prompt** — the shared prompt layer that tells every agent when to speak in a room.
Avoid: convo prompt, social contract.

**prompt layer** — one part of an agent's system prompt: the factory base, the agent's system prompt, an extension's section, or the conversation prompt.

**accent** — an agent's colour: on its tags, and as the UI's highlight while it is selected; a member uses its theme slot until it picks its own.

**prompt override** — the operator's edited copy of an extension's prompt layer, which replaces the shipped text until it is reset.

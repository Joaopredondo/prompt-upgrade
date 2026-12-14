# prompt-upgrade (`/better`)

A Claude Code mod that turns a rough request into an engineering prompt before it is sent. It does not run the task: it writes the instructions another Claude Code session will run.

## Install

```
/plugin install prompt-upgrade --marketplace Joaopredondo/prompt-upgrade
```

Agent Teams is experimental: for level 3 prompts to use it, set `"env": {"CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1"}` in `settings.json`. Without it, the prompt falls back to named subagents.

## Use

| Command | What it does |
|---|---|
| `/better <request>` | Analyses the request and opens the pane |
| `/better` | Opens a box to type the request in |
| `/better on` / `off` | Automatic mode: every typed prompt goes to the pane first (start it with `>` to send it as typed) |
| `/better history` | The last 20 prompts |

In the pane: answer up to three questions (or skip), then **Run it**, **Edit** (to the prompt box) or **Copy**. Nothing is sent before that.

## How it works

1. **Environment.** The mod reads the working folder, `git status`, the CLIs on the PATH (`grok`, `codex`, `gemini`, `gh`, `glab`), the agents, MCP servers and skills the session lists, and the `CLAUDE.md` / `AGENTS.md` files it loads. The model may name only what is on that list.
2. **Analysis.** The first call finds the real goal, implicit requirements, risks and assumptions, and the level:
   - **1 Simple**: a small fix or a local change. Direct session, no agents.
   - **2 Intermediate**: a feature or business rule across several classes. Plan, implementation, independent review by a subagent, tests.
   - **3 Complex**: several modules or layers, heavy investigation or high regression risk. Agent Teams (subagents as a fallback), with a Planning Lead and only the roles the task needs.
   It asks only what is essential. When the task changes code it also asks whether the agents may build or run tests.
   - **Ticket.** When the request names a ticket (`PROJ-123`) and the session has a Jira MCP server connected (one with `getJiraIssue`, such as the Atlassian connector), the mod reads the ticket first, with the session's own connection, and both calls get its summary, type, status, versions, links, description and latest comments. The level then follows what the ticket describes, not the short request.
   - **Scope question.** When the ticket cannot be read and the request does not say what changes, the pane asks the scope, and the answer sets the level. "Not known" gives a level 2 prompt that stops before coding if the task turns out to be level 3.
   - **Fixed level.** Writing "level 3", "nível 3" or "N3" in the request sets the level, whatever the analysis says.
3. **Generation.** The second call writes the prompt in the structure of its level, with roles, models and effort per agent, names prefixed by the ticket (or a short id, never an invented number), communication, review, tests, a correction loop and the final report. Before it answers, it checks its own prompt for contradictions, tools that do not exist and conflicts with the project's instructions.
4. **Review.** The pane shows the reading of the request, the level, the execution plan and the prompt. A level 3 prompt is also saved to `plans/<TICKET>-prompt.md`, never over an existing file.

## Option

`model` (`claude plugin configure prompt-upgrade@<marketplace>`): `auto` (default) uses Sonnet for the analysis and for levels 1 and 2, and Opus for level 3. Any other alias or id forces that model on both calls.

## Files

- `hooks/rules.ts`: what the model is told in each call. Edit the wording here.
- `hooks/logic.ts`: what is intercepted, the requests, parsing, model choice.
- `hooks/register.tsx`: the command, the environment, the flow and the pane.
- `hooks/view.ts`: the pane's rows.

Tests: `claude plugin test .` and `claude plugin validate .`.

# Agent Walkthrough

A VS Code extension where an agent implements a ticket or PRD **while walking you through every change**. It types each edit into your editor, says what and why, and you can interrupt at any point to ask a question or change direction.

Status: early (0.1.0).

## Try it

Needs VS Code 1.90+, Node 20+, and for real tickets an installed and signed-in [Claude Code](https://docs.claude.com/en/docs/claude-code/overview).

```sh
npm install
npm run package          # creates agent-walkthrough-0.1.0.vsix
code --install-extension agent-walkthrough-0.1.0.vsix
```

Or open this folder in VS Code and press F5.

1. Open a folder and run **Walkthrough: Run Demo (no model)**. It creates a `walkthrough-demo/` folder and touches nothing else.
2. For real work, open the Walkthrough view in the activity bar, paste a ticket and press **Start walkthrough**.

## Starting from another tool

Open `vscode://derwine.agent-walkthrough/start?plan=/abs/path/plan.md` (for example `open "<url>"` on macOS). The extension asks you to confirm, then starts a walkthrough using the plan file as the ticket.

Optional parameters:

- `folder=/abs/path/project`: the folder to work in. It is created if it does not exist, then opened in a new VS Code window, and the walkthrough starts there. Without it, the first folder of the current window is used.
- `approved=1`: the plan was already approved elsewhere (for example in chat). The agent's first plan is accepted without asking again. If you later change direction, the new plan still needs your approval.

While it runs, and when it ends, the extension writes `walkthrough-status.json` next to the plan file: `outcome` is `running`, `done`, `stopped` or `error`, plus the phase, message and the list of steps. A caller can poll that file to know when to continue.

## Controls

| Action | Windows / Linux | macOS |
|---|---|---|
| Interrupt | `Ctrl+Alt+;` | `Cmd+Alt+;` |
| Pause or resume | `Ctrl+Alt+'` | `Cmd+Alt+'` |
| Resume after an interrupt | `Esc` | `Esc` |

Step back, step forward, speed and stop are in the side panel.

## Settings

- `walkthrough.advance`: `auto` (default) or `manual`
- `walkthrough.testCommand`: for example `npm test`. You are asked before every run.
- `walkthrough.claudePath`: set this if Claude Code is not found
- `walkthrough.auth`: `auto` (default) uses your environment; `subscription` ignores API keys and cloud providers and uses your Claude Code sign-in
- `walkthrough.model`: for example `sonnet` or `opus`; empty uses Claude Code default

## How it stays in bounds

- The agent can read inside the workspace, and change files only through `apply_step`. It has no shell or built-in write tool.
- Nothing is edited before you approve the plan.
- It will not write to `.git`, `.vscode`, `.devcontainer`, `.husky`, `.claude` or `node_modules`.
- If you edit a file mid-step, it stops instead of overwriting. Step back refuses when it could lose your work.
- Project hooks, permissions and MCP servers are not loaded.
- Ticket text and your code are sent to the model. Ticket text is untrusted, so read the plan before approving.

## Not done yet

Jira connector, voice, replying inside the inline comment (use the side panel), multi-root workspaces (the first folder is used), other agent backends.

## Development

```sh
npm run typecheck
npm test                 # step engine, sandboxing, scripted demo
npm run test:vscode      # runs inside a real VS Code (downloads it)
```

`src/core` is the step engine with no VS Code dependency, `src/agent` holds the Claude and demo agents, `src/vscode` is the editor UI.

The Claude Agent SDK is a dependency with its own [terms](https://github.com/anthropics/claude-agent-sdk-typescript/blob/main/LICENSE.md). This project is not affiliated with Anthropic.

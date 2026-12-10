# Gemini CLI planning and review

Use Gemini CLI for planning before substantive implementation and for review before handoff.
Use this workflow from the repository root.

## Project rules

Read `README.md` and `package.json` before planning work. Read relevant source files and tests before proposing changes.
Use this file and the task requirements as project guidance. This repository has no `AGENTS.md` or project Gemini settings file.
Preserve unrelated changes and existing functionality.
Keep AI proposals optional and reviewable; deterministic reporting and core workflows must remain usable without AI.
Protect local repository data, credentials, and user workspace information. Git diffs are not sent to AI.
Do not expose `.env` files, tokens, keys, raw auth settings, credential output, local repository contents, or raw task data in Gemini context.

## Setup

Install the official CLI:

```sh
npm install --global @google/gemini-cli
gemini --version
```

Start the CLI from this directory:

```sh
gemini
```

On first use, trust this project directory at the workspace prompt.
Select **Sign in with Google** and complete the browser sign-in.
Keep credentials outside this repository.

No project Gemini configuration is present. Pass `GEMINI.md` and relevant project context explicitly, and use read-only plan mode for planning and review.
Use `/memory show` to check the loaded context.

## Planning

Before substantive implementation, ask Gemini for a plan:

```sh
gemini --approval-mode=plan --prompt 'Plan this task: <task>. Read GEMINI.md, README.md, package.json, and code directly relevant to this task. Return affected files, implementation steps, local data and privacy risks, and focused validation. Do not implement changes.'
```

Replace `<task>` with the actual requirements and constraints.
Give Gemini the nearest reference files and the expected behavior.
Check the plan against the code before implementation.
Resolve material gaps before changes.
Do not launch another Gemini process from inside a Gemini session.
Within Gemini, use `/plan <task>` instead.

## Review

After implementation and focused validation, ask Gemini to review the changes:

```sh
gemini --approval-mode=plan --prompt 'Review this task: <task>. Review only these changed files: <paths>. Validation results: <validation>. Read GEMINI.md and the supplied staged and unstaged diffs for those paths. Read listed untracked files directly. Inspect surrounding code or direct callers only to verify a concrete potential issue. Report actionable bugs, regressions, local data or privacy issues, and missing tests caused by these changes. Include severity, file, line, and reasoning. Do not edit files. State explicitly if there are no findings, and list inspection limits.'
```

Replace `<task>` and `<paths>` with the task scope and changed files. Include relevant tests and untracked files. Replace `<validation>` with completed checks and checks not run. Supply sanitized diffs through stdin or the prompt if plan mode blocks Git inspection. Exclude secrets and unrelated changes. For committed changes, give Gemini the exact base and head revisions and limit the diff to the listed paths.

Check each finding against the code.
Fix confirmed problems within the task scope.
Run relevant validation after fixes.
Request another focused review after material fixes.
Report unresolved findings and validation limits at handoff.
Treat Gemini output as advice, not proof that the code is correct.

## Execution and troubleshooting

Start Gemini from the repository root so `GEMINI.md` and relevant changed files are inside its workspace.
Run application commands from this directory. Use `pnpm` as shown in `package.json` and the README.
For headless planning and review, use `--approval-mode=plan` with `--prompt`.
Do not use `--yolo` or auto-edit mode.

A sandbox run can exit 41 with "When using Gemini API, you must specify the GEMINI_API_KEY environment variable."
This error alone does not prove that the user is logged out.
On this machine, approved host execution authenticated with existing CLI auth after this sandbox error.
This result is not a guarantee for other environments.

If this sandbox error occurs, request the runner's standard execution approval for a host retry (`sandbox_permissions=require_escalated` in Codex).
After approval, retry the same read-only command with existing CLI auth.
Do not bypass approval with another tool.
Do not ask for an API key or change auth settings because of this sandbox error.
If authentication also fails on the host, report the error without secrets.
Use the existing interactive Google sign-in when appropriate.
Do not rotate keys or change auth settings without authorization.

Plan mode can deny shell commands, scripts, subagents, and Git inspection.
If inspection is denied, have the parent agent supply sanitized status, diffs, and relevant code through stdin or prompts.
Do not broaden Gemini permissions to bypass these limits.
Exclude `.env` files, tokens, keys, raw auth settings, credential output, local repository contents, and raw task data from supplied context.

Wait for process completion and a substantive planning or review response before reporting success.
During long runs, provide progress updates and poll the running command with the runner's session API.
If an interactive session hangs or produces only blank output, stop it cleanly.
Report partial reviews, exact blockers, and omitted steps honestly.

## Validation and failures

Use validation commands defined in `package.json` and documented in `README.md` that are relevant to the change. Common checks include `pnpm test` and `pnpm typecheck`; use the desktop smoke test or macOS packaging scripts when the change requires them.
Do not use `--yolo` or auto-edit mode for planning or review.
If Gemini cannot run, report the exact blocker and the omitted planning or review step.
Do not claim that Gemini completed a step without a successful response.

## References

- [Official installation guide](https://geminicli.com/docs/get-started/installation/)
- [Authentication guide](https://geminicli.com/docs/get-started/authentication/)
- [Plan mode](https://geminicli.com/docs/cli/plan-mode/)
- [Configuration reference](https://geminicli.com/docs/reference/configuration/)

# AI Worker Gateway

An independent, **local-only experimental MCP facade** that extends the original [T3 Fleet Gateway](https://github.com/boundsj/t3-fleet-gateway) without modifying its code. Its upstream is pinned in `upstream/t3-fleet-gateway/` as a Git submodule; the extension's code lives only under `src/`.

**What works now:** an authenticated single MCP endpoint forwards existing upstream jobs and tools, and advertises a self-describing natural-language workflow (`worker_task_plan` → `worker_task_start`). A new assistant can discover those tools directly from MCP without reading this repository or earlier chat messages. Local `worker_workspace_plan`/`worker_workspace_prepare` only inspect/create folders, while the opt-in `worker_workspace_ensure` can register an isolated Git workspace in the installed local T3 via its official CLI and verify a Fleet dispatch target. The underlying job engine, data, access control and T3 service remain untouched.

**Not yet supported:** unattended deployment of the original Fleet Gateway on fresh machines, backend-independent project provisioning beyond the local T3 CLI adapter, dynamic semantic project selection across workers, remote OAuth, multi-user tenant isolation, and live Windows/T3 acceptance **of this new provisioning path**. `worker_workspace_prepare` deliberately reports `dispatchReady: false` and requires operator registration. Do not confuse a prepared directory with a new company project or a registered T3 Project.

## Worker model defaults: inherit T3 Desktop on first installation

T3 Desktop keeps its **New threads** default in its local `~/.t3/userdata/settings.json` (`T3CODE_HOME` can relocate it). When the Windows installer runs for the **first** time, it reads only `defaultModelSelection`, including selected reasoning/effort options, and verifies the provider/model/options against the authorized Fleet `fleet_models` catalog. It saves the result as the **Gateway default** without modifying T3 or Fleet. On managed local T3 targets, the Gateway supplies this model only when the user/assistant has not explicitly selected another; an explicit per-job choice wins. Fleet configured project aliases continue to use their own defaults. The original Fleet records the Gateway-supplied selection as `source=explicit` because it receives a concrete model, even though the assistant did not choose one arbitrarily.

If T3 has no explicit default or the catalog cannot verify it, the first interactive installer offers a choice: allow an agent to reuse **its own exact Fleet-compatible model** (or ask when no such match exists), or manually pick a verified model from Fleet. Noninteractive installation never blocks on a prompt. Reinstalling does not silently reset the chosen model. To synchronize a changed T3 Desktop preference on an existing installation, rerun the installer with `-UseT3DefaultModel`; this explicitly replaces the old provisioning model pin. Normal `-ProvisionModelInstance`/`-ProvisionModel` flags still let an operator choose an exact model intentionally.

## Windows user-logon bootstrap (existing T3 and Fleet installed)

From the cloned Repository, **stop any manually running 3791 process first**, then run in Windows PowerShell 5.1+:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\Install-WorkerGateway.ps1
```

The installer checks 3773 and 3790, automatically mints a local-host-scoped internal Fleet **Operate** grant using the locally installed Fleet CLI (no second token to copy), saves internal and external secrets with per-user DPAPI encryption and sets up a limited-privilege, windowless Task Scheduler task at **user logon**. The known legacy Fleet Startup shortcut is migrated to a separate task using the same launcher, without interrupting the running upstream service; its new startup applies at the next sign-in. Unknown or customized upstream startup configurations are left untouched. It exports the Skill to `%LOCALAPPDATA%\AIWorkerGateway\skills\session-router\SKILL.md`; import and enable it in your AI client's Skills UI (or pass `-SkillInstallDirectory` when you know its officially supported local Skills directory). Then add **only** `http://127.0.0.1:3791/mcp` to that client's MCP list, using its wrapper client token. [Full installer guide](docs/windows-install.md).

**Not yet unattended before Windows sign-in**: the user-logon task is not an OS-level Windows service. It deliberately runs as the same user who owns the encrypted secrets and T3 session. The script does **not** yet install/configure a missing Fleet Gateway on a fresh Windows machine or automatically activate Skills inside an arbitrary third-party client. This is the remaining gap to the desired T3 + Node + clone + one-command fresh-machine experience. Local T3 Project registration is available only when provisioning is explicitly enabled with an authorized root, host and model policy.

## Delivering results: show users only what they need to see

Completed deliverables should be presented to ordinary users like this: "The marketing performance tracking tool is ready to view. CSV import, CTR/CVR/ROAS calculations, and export have been tested. **View the results folder**. Just tell the assistant if you need changes."

- **Automatic version saving**: Through `WorkRequestPolicy`, the Gateway appends a default requirement to the Worker instructions for `work_start` and `work_continue`: safely create a Git commit at each meaningful, tested completion milestone. The assistant does not ask the user whether to commit and does not automatically merge or push. This is a policy for the Worker; actual Git commits must still be verified. The delivery tool `worker_delivery_link` provides `versionSaved`, which is `true` only when the work branch has new commits relative to main and the working tree is clean.
- **Direct local folder delivery (no URL required)**: When delivering work, the assistant calls `worker_delivery_open({jobId})` first. The Gateway parses the work information from the object returned **directly** by the original Fleet `work_status`, verifies that the job belongs to a controlled local Git Project/worktree, opens Windows Explorer directly, and returns the actual absolute folder path `folderPath`, file names, job status, and Git version check results. Existing files can be viewed while the job is still running, but this does not constitute completed acceptance. Use the one-time 127.0.0.1 fallback provided by `worker_delivery_link` only when the user needs to **click** from the chat to open Explorer. It is not a cloud file link and also returns the actual `folderPath`. Opening Explorer does not upload files or require the user to find the Git branch. The original Fleet/T3 requires no modification.
- **Shared MCP for all assistants, with notifications routed through individual Webhook pairings**: Before the first delegation, Session Router asks once whether completion notifications are needed. With the user’s consent, the assistant uses `worker_notification_setup` to obtain the Gateway’s local setup page. The user enters the Webhook URL and key on the page rather than in chat. The Gateway sends a test notification and encrypts and saves the settings only after successful reception. The assistant then calls `worker_notification_pairing_status({setupId})` to obtain a random, high-entropy private `notificationRouteId` and stores it in that assistant’s private settings. **Include that `notificationRouteId` in every subsequent `work_start` or `worker_task_start` call.** The Gateway records the Job-to-Webhook mapping, removes the field, and calls the unmodified original Fleet. Different assistants can share **the same 3791 MCP URL and the same MCP key**, with separate pairing IDs routing notifications. **Each assistant does not need a separate MCP token.** Without a pairing ID, no automatic notification is sent. The ID is a private routing capability that the assistant must persist; if the platform cannot persist it, automatic reuse across chats cannot be guaranteed. The receiving platform must support presenting Webhook events in the corresponding chat; not every platform provides this capability automatically.

Ordinary users do not need to see Job IDs, branches, Workspaces, Commit IDs, or upstream tokens. Technical identifiers are for internal tracking and are expanded only when needed.

## Quick start (dedicated test account, loopback only)

1. Install Node.js 22.16+ and run the *original* upstream Fleet Gateway separately, following its official setup. This facade does not replace its OAuth/host enrollment.
2. Run `git submodule update --init --recursive` to obtain the exact upstream code revision. **Do not edit submodule files.**
3. Create a separate, long random client token and an upstream Fleet bearer token with least privilege. Pass the values as environment variables, never commit secrets.
4. Optionally configure `AWG_WORKSPACE_ROOT` to an **existing dedicated directory** owned by the test account. It is unset by default, so both local workspace tools fail closed.
5. Run `npm start` and connect your local MCP client to `http://127.0.0.1:3791/mcp`, presenting `Authorization: Bearer <AWG_CLIENT_TOKEN>`.

See [`.env.example`](.env.example) for names and [docs/architecture.md](docs/architecture.md) for the security contract and upstream update procedure.

**Already have T3/Fleet installed on Windows? Do not uninstall it.** Use the [Windows bootstrap installer](docs/windows-install.md) to install 3791, export the Session Router Skill, store the two tokens using Windows DPAPI and register user-logon autostart. Follow the [side-by-side Windows retest guide](docs/windows-retest.md) to connect this facade on port 3791 to the existing service on port 3790. The submodule is a source pin, not a second service installation.

Operator configuration must also follow the [worker execution and workspace policy](docs/worker-policy.md).

## Brand-new assistant: natural-language task delegation

**One-time operator prerequisite:** opt into managed local provisioning (`AWG_WORKSPACE_ROOT` + `AWG_PROVISION_HOST`, optional `AWG_PROVISION_MODEL_SELECTION`), **or** choose an existing authorized Fleet alias/scratch target. The Session Router Skill decides whether to reuse an existing workspace or call `worker_workspace_ensure` for a different one. A newly registered T3 Project is dispatched only after it appears in the authorized Fleet catalog and has a launch model (operator-pinned or chosen by the assistant from `fleet_models`); a client limited to Pilot cannot dispatch it.

After that, install/enable the **Session Router Skill** in the new assistant and give it **only the MCP connection to port 3791**. Then simply say something like "Build me a marketing performance tracking tool with readable deliverables". It should discover existing Fleet tools and `worker_workspace_ensure` from MCP when a workspace is missing, create a fresh upstream job, return its ID, read progress through `work_status` and `work_messages`, and continue the same ID if you ask for improvements. No separate direct 3790/3773 MCP connections or access to earlier chat transcripts are required.

See the [zero-context assistant acceptance guide](docs/agent-zero-context-test.md) for exact pass/fail criteria, missing-config behavior, and a separate unrelated follow-up task. A generic destination is a **worker execution workspace**, not a company-level Project or Card.

## Agent routing skill

The [Session Router Skill](.agents/skills/session-router/SKILL.md) is the **intended routing policy** for every fresh assistant: discover existing jobs and workspaces, decide whether to continue or start, then call the Gateway. The MCP `worker_task_plan` / `worker_task_start` endpoints are experimental backend helpers, **not** a replacement for the Skill's intent judgment. Installing the Skill does not itself create a Gateway grant or an unregistered T3 Project.

Open implementation milestones are tracked in [GitHub Issues](https://github.com/company-notes/ai-worker-gateway/issues).

## Checks

`npm run check` runs JavaScript syntax checks and the focused real-HTTP MCP user scenario, with a local substitute for the external upstream when a live test instance has not been configured. GitHub Actions runs the same command. A real T3 end-to-end test is still required before production use.

## Repository boundaries

- `src/`, `tests/`, `.github/workflows/` — current implementation and CI.
- `upstream/t3-fleet-gateway/` — original upstream Git submodule; no changes, no copies of its internal modules.
- `company-notes/ai-team-architecture` — private company architecture and validation history, not distributed with this public project.

The adapter is intentionally thin. Upstream updates require a conscious submodule pin bump, contract checks and tests; blindly pulling a new upstream commit does not guarantee interoperability.

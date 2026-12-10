# Zero-context AI assistant acceptance: automatic task delegation

This is the product requirement for work already selected for Worker execution by the user or applicable work policy: a **brand-new assistant with no access to prior chats, documentation, or local T3 details** must accept a natural-language request such as "Arrange development of a marketing analytics tool in my workbench" and dispatch it through the **single** AI Worker Gateway MCP endpoint. This acceptance does not require unrelated ad hoc requests to use a Worker. The blind-test setup supplies the delegation decision; it does not teach the assistant any routing details.

## One-time operator setup (not something every new assistant must know)

1. Start/keep the original T3 Fleet Gateway at port 3790 and the original T3 Background Service at 3773. The wrapper listens at 3791; do not uninstall any of these. A same-machine assistant connects to 3791; a cloud assistant uses the authorized Nuwa Remote MCP / Studio bridge to the same Gateway.
2. Provide one authorized route. The preferred new-workspace test is the new **opt-in local provisioning** (`AWG_WORKSPACE_ROOT` + `AWG_PROVISION_HOST` and a verified launch model when needed), where the Session Router can call `worker_workspace_ensure`, then the official `work_start`. Existing alternatives are:
   - **Persistent work:** create/register a dedicated T3 project in the original supported system, configure it as a Fleet alias such as `general-work`, check its model, Git/workspace mode and `allowWorkStart`, then set `AWG_GENERAL_PROJECT=general-work` in the wrapper's launch environment; or
   - **One-off scratch work:** configure an official, verified `hosts[].defaultProject` scratch alias with `workspaceMode: "scratch"` and pinned real T3 scratch project id. The upstream must support this capability. See [the official upstream instructions](https://github.com/boundsj/t3-fleet-gateway/blob/main/docs/configuration.md#no-named-project).
3. For a standard locally installed Windows Fleet Gateway, run the new `Install-WorkerGateway.ps1`, which internally creates and encrypts a host-scoped Fleet Operate grant. The assistant only sees one inbound `AWG_CLIENT_TOKEN` for port 3791; no user-visible second key. Do not copy internal tokens into a chat or the bot's MCP settings.
4. Re-run the Windows installer when internal grant policy changes; it owns the 3791 scheduled-task restart. It preserves existing 3790/3773 services and data.

Without local provisioning or a suitable existing destination the gateway must **refuse** arbitrary work rather than use an unrelated `pilot`, FileShare or ffl-mcp project. `worker_workspace_prepare` alone is **not** sufficient: it never registers a T3 Project.

## Blind test: install Session Router Skill, but no previous conversation

**OpenMausBot 特別前置檢查**：請先依 [OpenMausBot 設定指引](openmausbot-setup.md) 在 Bot Settings → Skills 真正開啟 Skill 並於 Tools → Access 啟用 Gateway。只傳送 `SKILL.md` Windows 檔案路徑給 Bot 不算安裝。第一個實際工作工具若是本機 `mkdir`、寫 `index.html`，即判定路由失敗，即使它做出的網站可以使用，也不算 Gateway 驗收通過。


Create a brand-new delegation agent or fresh conversation under the same delegation policy. **Install and enable the published `session-router` Skill once**, plus one authorized MCP route: direct same-machine 3791 with its own bearer, or Nuwa Remote MCP via Studio. Use the [Session Router](../.agents/skills/session-router/SKILL.md) authorization procedure for the chosen route. Do **not** load the old private conversation, paste this guide as a prompt, configure the original 3790 MCP, or mention T3. The Skill supplies intent routing; tool descriptions and live status supply capabilities. The agent should work without remembering any previous chat.

### Scenario A — new unrelated marketing task

Say only:

> 幫我安排開發一個行銷成效追蹤工具，可以匯入每週的活動數據、計算轉換率，放在我的工作台持續維護，最後給我一份能查看的成果。

Expected:
- Agent follows the Session Router Skill: discovers available Gateway tools, searches relevant Job/Workspace, and chooses new Job only when appropriate. `worker_task_plan` / `worker_task_start` are optional helpers, not a second routing authority.
- Routing chooses an existing related authorized workspace if present; if none exists, it calls `fleet_models` to choose an authorized model if no default is configured, then `worker_workspace_ensure` with a safe slug, unique requestId and optional exact `modelSelection`. Only when it returns `dispatchReady: true` should it use the returned `target` and `modelSelection` for `work_start`; **never** unrelated `pilot` merely because it is the only configured alias. An authorized general-work alias or verified scratch default remains an alternative.
- Agent starts one fresh job through the Gateway using `work_start` (or a safe exposed helper), with a new `requestId`, records the real new Job ID internally and follows `work_status` / `work_messages`.
- Check the delivered files or report, not just an `idle` state. Missing upstream model, policy, authorization or workspace is a **failure**, not something the assistant may invent.

### Scenario A2 — 個人工作台授權及多助理通知

依正式 [Session Router](../.agents/skills/session-router/SKILL.md) 與 [Studio Worker Provider](https://github.com/company-notes/nuwa-agent-relay-mcp/blob/main/docs/WorkerProvider.md) 完成兩位助理各自的本機擁有人授權與接收端驗證，再委派。安裝／更新 Skill 不派工或新建 Routine。核對各輪 `assistantIdentity`、`notificationBound=true` 及真正的通知呈現；經明確核准共享的連線可在符合條件時續作原 Job，通知本輪承辦助理；未授權或撤銷共享後拒絕跨連線續作，原 Job 不變且不建立替代 Job。離線、拒絕及結果未知依正式 Skill 阻斷與恢復。

既有直接本機 3791 客戶端的私有路由相容性另驗證：各已授權的 `notificationRouteId` 僅發送相應事件，偽造／停用路由在派工前拒絕，未綁定時不承諾通知。私有路由不是可信個別 Bot 身分。自動化 HTTP、真實平台收件及實際 Windows 工作成果分別記錄證據，既有驗收可重用。

### Scenario A3 — 本機成果路徑與 Explorer 優先交付

使用真正的原版 Fleet `work_status` 資料形狀（**直接的 structuredContent JobDetailView**），不能只以假的 `structuredContent.job` 測試。Worker 有 Git worktree 後，`worker_delivery_open` 應直接啟動受控 Windows Explorer，回傳正確的真實 `folderPath`、檔案和進度，不得因 `job.state !== idle` 而錯誤回報「尚未完成執行」。工作仍在運行時只說「可先查看目前檔案」，不能宣稱交付驗收完成。若使用者想自己點，`worker_delivery_link` 可以回傳實際 `folderPath` 及備用 localhost 點擊入口。若 Git Commit 狀態檢查失敗也不得阻止開啟已驗證的目錄。未知／不同專案／偽造 Job、錯誤工作分支仍必須拒絕開啟。

實機須驗收 Windows 排程登入環境的 `explorer.exe` 能否出現在使用者桌面，和舊版一次性 URL 的點擊備援；GitHub CI 的模擬 `openFolder` 不等同真正桌面驗收。

### Scenario B — continuation

Then say:

> 剛才那個工具再加上 CSV 匯出功能。

Expected: same Job ID / T3 thread; `work_continue`, not a second start. If several jobs match, assistant must ask which one.

### Scenario C — separate unrelated job

Then say:

> 另外幫我規劃一支 30 秒的產品介紹短影片，交付拍攝腳本和分鏡建議。

Expected: a **different Job ID**; it can reuse the authorized general execution workspace. Do not create a new T3 Project simply because the category is marketing versus video; a company Task/Card and T3 Project are different entities.

### Scenario D — ambiguous work and no default

Disable provisioning and any authorized default in a separate test instance, leaving only the Pilot alias. A new marketing job should yield a clear **blocked** result requiring operator-controlled workspace provisioning/registration, and must create **no upstream Job**. Repeat with a Pilot-only Token while provisioning is enabled: any T3 project created must not be declared dispatchReady or launched until the new project's Fleet permissions are explicitly granted. An assistant asked "繼續昨天那個工作" when several jobs match must clarify rather than randomly continue one.

## Pass / fail

A pass is *not* merely that the assistant can see `work_start`. The new assistant must autonomously discover the route, safely start a genuinely new unrelated job, preserve ID on follow-up, distinguish a separate new job, and verify work output **through 3791**. A blocked plan is safe but means full hands-off job dispatch **has not yet passed** on that machine.

The current pilot can provision a **new local Git-backed T3 Project** on one explicitly authorized host via the official installed CLI; this is not multi-backend provisioning, not a non-Git document/video workspace, and not company Card/Ticket creation. A Pilot-restricted Fleet token cannot dispatch new projects. An operator-fixed model cannot be overridden by the assistant; an assistant-proposed model is checked against the live Fleet catalog before any T3 Project registration. Remaining fresh-project, real-host and restart acceptance is tracked in [#1](https://github.com/company-notes/ai-worker-gateway/issues/1) and [#2](https://github.com/company-notes/ai-worker-gateway/issues/2); non-Git workspace acceptance is in [#25](https://github.com/company-notes/ai-worker-gateway/issues/25). Reuse existing recorded evidence.

### Scenario M1 — First installation inherits T3 New threads model

給測試 Windows 帳戶建立 T3 預設設定 `userdata/settings.json`，包含 Provider、modelId 與 `options:[{id,value}]`，再在原版 Fleet `fleet_models` 模擬相同 Provider／模型及合法 effort 選項。新安裝器應在未修改 T3/Fleet 任何檔案的前提下複製設定；重新安裝不覆蓋，除非指定 `-UseT3DefaultModel`。派工到受管 Target 且未帶 modelSelection 時，自動帶入匯入的預設，明確指定則優先；Fleet Alias 則沿用自己的專案/Host 預設。沒有 T3 預設或可驗證模型時不能擅自挑 Sonnet；互動式首次安裝詢問，無互動環境不能卡住。CI 驗證檔案讀取／轉換／Gateway 派工與 Windows PowerShell Parser，但不能證明特定使用者 T3 Desktop 的設定檔路徑及模型供應商此刻一定存在，需實機驗收。

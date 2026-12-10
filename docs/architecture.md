# Architecture and upstream contract

AI assistant → **AI Worker Gateway (loopback pilot, MCP entry)** → **unmodified T3 Fleet Gateway (MCP)** → T3 Code.

## Code ownership

`upstream/t3-fleet-gateway/` is a pinned Git submodule from `boundsj/t3-fleet-gateway`. It is read-only to this project. Never patch its working tree or edit its database. `src/` is the project's own transport, upstream adapter, configuration and local workspace service. A clean submodule enables reproducible upstream checkout without merging source code.

## Behavior of the local pilot

- The facade forwards JSON-RPC MCP messages to the upstream MCP HTTP server using a dedicated upstream bearer token. For `tools/list` it appends local task-routing and workspace tools. `initialize` includes a short delegation guide for clients that expose MCP server instructions. Other MCP methods, tool calls and upstream result IDs stay untouched.
- The facade is **loopback-only** and uses a distinct inbound bearer token. It does not implement upstream OAuth for agents; remote deployment, user/tenant identity and per-client policies are not ready. It must never be placed behind an unauthenticated tunnel.
- `worker_workspace_plan` inspects a child of an operator-owned root; `worker_workspace_prepare` creates/reuses only the folder, and does not register a project. Opt-in `worker_workspace_ensure` uses `WorkspaceProvisionService` (authorization and durable marker), `GitWorkspaceBootstrapper` (new Git repository with a first commit), and `T3ProjectAdapter` (official installed T3 CLI, not a database patch) to register a local Worker workspace. It verifies the exact returned project ID via authorized `fleet_projects` and validates a configured model via `fleet_models`. It returns a target for the existing official `work_start` call, not a company Card/Ticket.
- `worker_task_plan` queries authorized `fleet_status` data and chooses only an explicitly named project, operator configured `AWG_GENERAL_PROJECT`, or one upstream pinned scratch default. `worker_task_start` then uses original `work_start` with its `requestId`; it never invents a Project or resumes an unrelated job. If there is no safe default, it blocks before creating a job.
- When a suitable workspace already exists, use its authorized Fleet target directly. Otherwise `worker_workspace_ensure` may create an isolated Git project only when the operator opted into a local root and host. Project creation is not a job launch; the Fleet client must separately have access to NEW projects, plus Operate on that host and Discovery launch policy. A Pilot-only grant will not be silently elevated. Any failed/uncertain CLI registration or missing marker fails closed; re-run only after inspecting partial state. Non-Git workspace provisioning is not supported by this adapter.
- `WorkRequestPolicy` **僅修改工作文字**：在上游 `work_start` 的 `task` 及 `work_continue` 的 `message` 中，確定性地追加安全 Git 階段提交及普通人交付指令，不改 requestId、host、project 或 model。是否真的提交以 Git 查證為準，不信任 Worker 自稱。
- `DeliveryService` 接受經授權、真正的 `work_status` 工作資訊；原版 Fleet 的 detail 是 **flat `structuredContent`**，不是 `structuredContent.job`（舊版錯誤解讀會導致所有交付誤判未完成）。`worker_delivery_open` 驗證受控根目錄的 `.awg-provision.json`、專案／Host 身分、Git `worktree list --porcelain`、分支和共同 Git 目錄後，直接在 Worker PC 啟動 Explorer；回傳真正的本機 `folderPath`、檔案列表、`state`、`readyForReview` 與 `versionSaved`。沒有強制 `idle`，因為查看現有檔案與完成驗收是兩件事。若 Git 版本檢查失敗，版本狀態為 `null` 並說明未知，而不因 Git 驗證錯誤阻止開啟已核對工作目錄。僅有用戶需要點擊時才用 `worker_delivery_link` 的 localhost 一次性 URL 作備援；它不會把檔案公開為 HTTP 下載。
- 通用通知不採用「MCP Token = Assistant」假設。Studio 透過本機授權入口註冊每位助理自己的 Bot ID 或 Agent Address 與通知接收端；`NotificationStore` 以 AES-GCM 加密保存 Profile、連線授權範圍、Job 的目前通知接收端與未完成交接。私有路由由連線及 canonical identity 派生，只有 HMAC 摘要保存於 Profile。Bot ID 是路由 metadata，不是可信身分證明；同一 OAuth grant 限互信助理。不同連線預設禁止彼此續作；本機擁有人可在 Studio 授權頁明確指定共享連線，Gateway 將雙向、非傳遞的 scope 配對加密保存，不修改原 Job 的建立範圍或既有通知。取消共享後，即使另一連線是最新通知接收者也不能再續作。這不提供 per-Job read isolation。原版直接 3791 MCP 的私有配對路由仍可使用，但沒有可驗證連線範圍的舊直接路由不跨助理接續。
- `JobContinuationService` 將 Job 授權範圍與通知接收端分離。已註冊的同一連線內，文字續作可在原 Job idle、未等待委派工作時交接；保留 Job ID、Thread、Worktree。先將舊 feed 事件持久化，再保存本輪交接意圖，原 requestId 原樣轉交 Fleet。Fleet 公開 feed 沒有 Turn ID，需確認 `delivery=started` 及唯一 follow-up 開始事件游標才切換接收端。延遲投遞的舊通知保有原 Profile；交接中事件持久暫存，不猜測接收者。不確定結果須以同一助理、requestId 及參數確認；未能確認新一輪開始時暫停該 Job 的通知與後續交接，需檢查原工作，不能建立替代 Job。此版本不支援跨助理對執行中 Job 追加或帶附件續作；同一助理的既有續作保持原 Fleet 行為。
- 既有加密資料沿用原儲存格式。更新後各既有 Studio 助理執行一次自己的通知狀態查詢，以既有驗證路由補回連線範圍，不重新配對或更換金鑰；不可猜測尚未驗證的舊 Profile 範圍。不同連線的交接仍拒絕；尚未綁定的 Job 不自動轉讓。 `WorkerGateway` 移除私有附加欄位後呼叫原版 Fleet。`JobNotificationService` 透過公開 feed、持久游標與重試佇列分流。`WebhookSender` 使用 HTTPS、擋私網 DNS 重綁及重導向；同機測試只允許明確的 127.0.0.1 HTTP。Webhook Key 不送回聊天。
- For tested runtime, the upstream endpoint is expected to respond to `tools/list` in JSON mode (as documented by upstream). No streaming / resumable MCP proxying is implemented. An SSE-mode tools/list is an explicit error.

## Update policy

The gitlink is a **version pin**, not a fork. Updating it is a deliberate, tested operation:

```bash
git submodule update --init --recursive
git -C upstream/t3-fleet-gateway fetch origin main
git -C upstream/t3-fleet-gateway checkout origin/main
npm run check
git add upstream/t3-fleet-gateway
git commit -m "chore: update upstream t3-fleet-gateway pin"
```

CI must pass against the new pin before deployment. An upstream pull is **not** a guaranteed compatibility upgrade; changed tool schemas, OAuth or transports may require changes in our adapter. Git submodule checkout does not install or start the upstream service.

- **Default model policy**：Windows 首次安裝使用唯讀 Node helper 從 T3 Desktop `userdata/settings.json` 提取 `defaultModelSelection`，將選項陣列轉成選項字典並通過 `fleet_models` 實際型別與選項檢查，寫入受 ACL 保護的 Gateway `default_model_selection`，而不修改原版 T3/Fleet。`WorkerConfig` 導入 `AWG_DEFAULT_MODEL_SELECTION`；`UpstreamMCPClient` 只在本機受管 T3 Target 新工作未指定模型時加入選擇，單次明確模型或 Fleet Alias 預設優先。`WorkspaceProvisionService` 在沒有管理員 Provisioning 專用 pin、沒有使用者 modelSelection 時使用這個預設，並驗證後傳回。注意在原版 Fleet `work_status` 顯示 `source=explicit`，因為模型在 Gateway 層加入。安裝器 `-UseT3DefaultModel` 可顯式重新匯入並清除舊 Provisioning pin；普通重裝保留先前選擇。

### Work notification attribution

A bound notification route is not an open Work lifecycle. The facade tracks the public Fleet feed's explicit launch/continuation markers and pending delegated Work separately from the durable Job-to-assistant route. A standalone native turn (`turn_started` from idle, or an idle-to-idle `turn_finished`) does not reopen Work; a genuine Work continuation does. The phase, feed cursor, queued deliveries and handoff reconciliation are saved together. A late pairing uses the same policy over the available Job event history rather than reporting a subsequent external turn as the original dispatch.

The pinned Fleet feed does not expose the exact native run ID or its initiator on every event; delegated resumes and overlapping/queued/steered work cannot be perfectly attributed when Fleet collapses observations. The policy does not identify Relay by message text or access the private database. Existing notification routes survive upgrade, but an already in-flight Work lifecycle whose start precedes the persisted cursor cannot be reconstructed reliably: upgrade while Jobs are idle, inspect any in-flight work and retain the same Job. This is observable-lifecycle isolation, not an assertion of exact per-run provenance.

## Work attachments

Worker Workbench uses [the pinned upstream native attachment contract](https://github.com/boundsj/t3-fleet-gateway/blob/91d3592d9a613db161bf06d9600326192b94a22a/docs/attachments.md). For Studio connections, `WorkAttachmentService` owns the local scoped reservation, upload and reference translation. It obtains a genuine Fleet reservation, seals the upstream token for the registered assistant, and only sends the verified raw bytes to the configured Fleet origin's `/attachments` endpoint. No caller URL is fetched, no listener is opened publicly, and no new file store is introduced. A stable local key signs the reference so a different assistant cannot claim it and Gateway restarts do not invalidate an otherwise live native reservation. Fleet remains responsible for one-use claiming, expiry, MIME signature checks and T3 delivery. Direct local native usage without a notification route retains the upstream contract.

Remote preparation and the public one-use HTTPS upload route are owned by [Nuwa Worker Provider](https://github.com/company-notes/nuwa-agent-relay-mcp/blob/main/docs/WorkerProvider.md). The private byte-forwarding operation accepts at most 5 MiB decoded; the ordinary MCP envelope remains limited to 1 MiB. Cross-assistant attachment continuation retains the existing rejection until Fleet can prove a separate turn. The canonical [Session Router](../.agents/skills/session-router/SKILL.md) owns client workflow. Real provider/model image consumption is separate from HTTP/native receipt acceptance.

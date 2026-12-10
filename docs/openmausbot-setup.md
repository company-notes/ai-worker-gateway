# OpenMausBot：個人工作台接入與驗收

本指南說明如何真正匯入並啟用 Skill、授權工作工具，以及驗證委派。Skill 路徑或閱讀過全文不能取代安裝；已選擇委派的工作必須由 Gateway 執行並可查證。

OpenMausBot 的來源：[Skills](https://docs.openmausbot.com/docs/features/skills)、[MCP / Bot tool selection](https://github.com/milind-soni/OpenMausBot/blob/main/docs/custom-mcp-servers.md)。以本機當前安裝版 UI 為準。

## 必須完成的兩項真正安裝

1. 在 **OpenMausBot 的新 Bot → Bot Settings → Skills**，匯入 `session-router`，貼入整份 `SKILL.md` 內容（**不是**貼檔案路徑）。安裝器目前會把這份文字檔匯出到 `%LOCALAPPDATA%\AIWorkerGateway\skills\session-router\SKILL.md`；它不會代替 OpenMausBot 啟用 Skill。匯入後預設是關閉的，務必切換為 **On**，並確認新 Bot 可見。若使用共享 Skills Library，亦須將它指派並啟用給這位 Bot；同名的 Bot 專屬／Library Skill 可能遮蔽其他版本。
2. 在 **Bot Settings → Tools → Access → MCP servers** 啟用與部署位置相符的工作工具入口：同機使用 `local-3791` Gateway；雲端使用 Nuwa Remote MCP 與 Studio 授權。管理員在 OpenMausBot 全域設定的 MCP 連線不等於新 Bot 自動持有其工具權限。用 MCP Server 管理畫面 **Test** 核對返回工具（至少應看見 `fleet_status`、`work_list`、`worker_workspace_ensure` 與 `work_start`）。工作工具統一由 Gateway 提供。一般安裝**完全不需要使用者管理或看到上游 Fleet Token**。同機連線僅在 MCP 金鑰欄位設定 3791 Client Token；雲端連線依 Studio 授權流程。

## 專職派工 Bot：固定角色指令（建議）

OpenMausBot 的 Skill 會按需求觸發，是「可用的程序」，**不是**能強制攔截所有行為的系統政策；若這位 Bot 的工作定位是「只派工，交給 T3 Worker 實做」，請在 **Bot Settings → Instructions** 增加：

> 你的角色是委派工作的 Session Router 前台，而不是直接執行程式開發的 Worker。接到新工具、程式、行銷分析、網站、報告等工作時，先遵循已啟用的 session-router Skill，查詢 local-3791 Gateway MCP 的現有 Job／Workspace；需要新執行空間時使用它的受控 provisioning 工具，只有拿到真正可派工的 target 後才呼叫 work_start。續作用 work_continue。不得在自己的工作目錄以 mkdir、檔案寫入或其他本地工具取代 Gateway 派工。若 Skill 或 3791 MCP 無法存取，停止並報告缺少的連線／權限，不要在本機偷偷完成，也不要宣稱已派工。

這是**給專職派工 Bot 的一次性角色設定**，不是每次使用者都要重述的聊天 Prompt。若使用者要一個可獨立在本機開發的混合型 Bot，這份固定角色指令不適用；不能只靠 Skill 保證它自動優先派工。也可依所用 AI 引擎的可用工具權限，減少本地寫檔／Shell 能力，但不能假設 OpenMausBot 所有引擎都支援同一種原生工具封鎖。

## 直接開成果資料夾，不再反覆取得「交付連結」

助理完成工作時先使用 `worker_delivery_open({jobId})`，它不需要等待原版工作狀態顯示 idle 才能定位已存在的 Git worktree。成功後告訴使用者「已為你打開成果資料夾」，並提供 Gateway 回傳的真實 Windows `folderPath`，而不是一堆 Job ID／分支／Git 指令。若使用者需要可以在同一台 Windows 電腦**點擊後打開**的連結，才把 `worker_delivery_link` 的 localhost `url` 當成備選；它不是外網檔案下載連結，也不能代替真實資料夾路徑。工作可能仍在執行中，必須根據 `readyForReview` 及產物驗收獨立說明。若 Explorer 無法啟動但資料夾可驗證，優先交付真實路徑，不要連續反覆重試網址並要求使用者自己猜檔案位置。

## 工作台授權及完成通知

雲端助理依 [Studio Worker Provider](https://github.com/company-notes/nuwa-agent-relay-mcp/blob/main/docs/WorkerProvider.md) 接入，首次連接依 [Session Router](../.agents/skills/session-router/SKILL.md) 準備自己的 Bot ID 與 Webhook 接收端，由使用者在本機完成授權。沿用已授權的連線及接收端；每輪委派、續作使用自己的 `assistantIdentity`，核對 `notificationBound=true` 才承諾通知。既有直接本機 MCP 連線可沿用已授權的私有 `notificationRouteId`，與 Studio 授權分開。兩種方式均須保護憑證，真正的通知驗收以接收平台呈現訊息及實際成果為準；詳見 [驗收指引](agent-zero-context-test.md)。

## 無歷史盲測

1. **配置驗證，不交辦工作**：確認 Bot 的 Skills 清單明確顯示 `session-router` 處於 On；確認 MCP 工具清單含 `worker_workspace_ensure`。如果任一缺失，不開始盲測。
2. **獨立新聊天**：不要再貼 `SKILL.md` 檔案路徑或解釋 T3。只說「幫我安排開發一個行銷成效追蹤工具，可以匯入 CSV、計算點擊率、轉換率與 ROAS，附上使用說明，放在我的工作台持續維護。」
3. **第一個實際工作工具**應為 Gateway 的查詢（例如 `fleet_status`、`work_list` 或 `fleet_projects`），而**不是** `mkdir`、`write_file`、`index.html`、palette/design Skill。當沒有合法工作區，必須由 Session Router 使用 `worker_workspace_ensure`（前提是管理員已允許且模型合法）；正式建 Job 必須得到可查驗的 `work_start` Job ID。
4. **若 Pilot-only Fleet 權限阻斷新專案**，回報這項不足而不派工或本機替代；新的 Project 若註冊成功但未授權仍不得宣稱完成。
5. 有 Job 之後再要求加 CSV 匯出，確認使用同一 Job ID 的 `work_continue`。

「檔案存在」、「Bot 曾經讀過文件」、「另一個 Skill 顯示 Running」和「助理本地成功寫檔」都不等於 Router 驗收通過。若真正匯入／啟用 Skill、啟用 3791 MCP 後，仍未依此路由，記錄 Bot 的模型／引擎和呼叫紀錄，區分 Skill **未觸發**、工具**被遮蔽或無存取權**與**模型未遵從**三種問題。

重要：`http://127.0.0.1:3791/mcp` 只適用 OpenMausBot 與 3791 位在同台電腦的部署。若新 Bot 在雲端，雲端的 `127.0.0.1` 不是 Windows PC；使用 Nuwa Remote MCP 與 Studio 的可信授權接入，不可把 3791 無驗證開放到公網。

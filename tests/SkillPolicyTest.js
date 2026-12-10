import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const skillURL = new URL('../.agents/skills/session-router/SKILL.md', import.meta.url);
const guideURL = new URL('../docs/openmausbot-setup.md', import.meta.url);

test('Session Router favors delegation for substantial or iterative work and recognizes personal workbench language', async () => {
    const source = (await readFile(skillURL, 'utf8')).replace(/\r\n/g, '\n');
    const header = source.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(header, 'Skill must have frontmatter for real skill discovery');
    assert.match(header[1], /^name: session-router$/m);
    assert.match(header[1], /description:.*個人工作台.*AI Worker Gateway MCP.*規模較大.*反覆修改.*持續管理.*行銷分析/);
    assert.match(source, /規模較大、預期需反覆修改、持續管理、版本保存或協作交接的工作，優先考慮透過 Worker 委派/);
    assert.match(source, /不必等使用者明確指定 Worker/);
    assert.match(source, /個人工作台（Worker Workbench）/);
    assert.match(source, /`worker_\*`、`work_\*`、`fleet_\*`/);
    assert.match(source, /`worker_provider_status`.*`workbench_\*`/);
    assert.match(source, /「連接我的工作台」/);
    assert.match(source, /「把這項工作交給我的工作台處理」/);
    assert.match(source, /「查看我的工作台目前有哪些工作」/);
    assert.match(source, /「繼續工作台上之前的工作」/);
    assert.match(source, /`worker_attachment_prepare`/);
    assert.match(source, /HTTP 201/);
    assert.match(source, /`attachments: \[\{ attachmentId \}\]`/);
    assert.match(source, /原生附件路徑不需要 FFL/);
    assert.match(source, /跨助理附件續作目前仍受通知歸屬限制/);
    assert.match(source, /\[連接個人工作台\]\(authorizationURL\)/);
    assert.match(source, /已安排工作台處理/);
    assert.match(source, /沿用既有 Routine，不因用語更新重新建立或重新配對/);
    assert.doesNotMatch(source, /一般即時工作可由助理直接完成/);
    assert.match(source, /是否委派由使用者意圖及適用的外部工作政策決定/);
    assert.match(source, /已決定委派或續作.*首次需要 Worker.*依下方.*授權/);
    assert.match(source, /先使用 Gateway MCP 的唯讀工具核對現有 Job 與 Workspace/);
    assert.match(source, /優先先不傳 `modelSelection`/);
    assert.match(source, /不得自行挑選另一個 `modelSelection`/);
    assert.match(source, /沿用助理本身的模型/);
    assert.match(source, /source=explicit/);
    assert.match(source, /Fleet Host／Project 預設時，應省略模型參數/);
    assert.match(source, /無法確定或不相容時詢問使用者選哪個/);
    assert.match(source, /不要先呼叫本機.*mkdir/);
    assert.match(source, /如果這個 Bot 的 Gateway MCP 沒有啟用/);
    assert.match(source, /絕對不要問一般使用者「要不要 Commit？」/);
    assert.match(source, /worker_delivery_link/);
    assert.match(source, /worker_delivery_open/);
    assert.match(source, /folderPath/);
    assert.match(source, /不要把取得 HTTP URL 當成必要步驟/);
    assert.match(source, /worker_notification_status/);
    assert.match(source, /首次連接 Worker 與自動完成通知一併授權/);
    assert.match(source, /不另外詢問要不要啟用通知/);
    assert.match(source, /自己的 Bot ID/);
    assert.match(source, /Agent Address/);
    assert.match(source, /不同 Bot 可以共享 Worker/);
    assert.match(source, /只有接收端已建立並核對後/);
    assert.match(source, /worker_provider_pair/);
    assert.match(source, /registered=true/);
    assert.match(source, /enabled=true/);
    assert.match(source, /notificationBound=true/);
    assert.match(source, /不需要另外安裝 Nuwa Agent Relay Skill/);
    assert.match(source, /schedule_list/);
    assert.match(source, /schedule_create/);
    assert.match(source, /on: \{ webhook: true \}/);
    assert.match(source, /每次新派工與續作必須傳入自己的/);
    assert.match(source, /同一已核對 OAuth 連線內的助理可以接續彼此的 Job/);
    assert.match(source, /續作被拒絕、忙碌或結果不明時，不得改呼叫 `work_start`、`worker_task_start` 或另建 Job/);
    assert.match(source, /保留 Job ID、Thread、Worktree 及 Git 歷史/);
    assert.match(source, /原版 Fleet 呼叫前移除此欄位/);
    assert.doesNotMatch(source, /第一次交辦先實際派工/);
    assert.match(source, /不以 Job ID、Host、Workspace/);
});

test('Windows installer documentation uses the actual Fleet config location and explains explicit model precedence', async () => {
    const guide = await readFile(new URL('../docs/windows-install.md', import.meta.url), 'utf8');
    assert.match(guide, /T3FleetGateway.*config[.]json/);
    assert.match(guide, /provision_model_selection/);
    assert.match(guide, /source=explicit/);
    assert.match(guide, /Fleet Host.*defaultModelSelection/);
});

test('OpenMausBot installation acceptance distinguishes a file path from an enabled skill and checks MCP first', async () => {
    const guide = await readFile(guideURL, 'utf8');
    assert.match(guide, /Bot Settings → Skills/);
    assert.match(guide, /貼入整份.*SKILL\.md.*不是.*檔案路徑/);
    assert.match(guide, /Tools → Access → MCP servers/);
    assert.match(guide, /第一個實際工作工具.*Gateway/);
    assert.match(guide, /Pilot-only Fleet 權限阻斷/);
});

test('an offline paired Rakazo Worker still requires native receiver preparation before owner handoff', async () => {
    const source = await readFile(skillURL, 'utf8');
    const connection = source.slice(source.indexOf('## Nuwa Studio：'), source.indexOf('## 不可混淆的概念'));

    assert.match(connection, /已配對但離線時仍須先建立或核對自己的 Webhook Routine/);
    assert.match(connection, /Rakazo 不得使用 Agent Address 手動模式/);
    assert.match(connection, /直接在聊天中提供可點擊連結/);
    assert.match(connection, /不得呼叫 Computer Use/);
    assert.match(connection, /type、platform、botId 三個欄位/);
    assert.match(connection, /已配對時另給實際 `connectionID`/);
    assert.match(connection, /預設不共享，不代為勾選/);
});

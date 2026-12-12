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
    assert.match(source, /Respond in the user's preferred language/);
    assert.match(header[1], /description:.*Worker Workbench.*AI Worker Gateway MCP.*substantial, iterative or continuously managed.*marketing analysis/);
    assert.match(source, /Prefer Worker delegation for substantial work, expected iterative changes, ongoing management, version preservation or collaborative handoff/);
    assert.match(source, /do not wait for the user to explicitly specify Worker/);
    assert.match(source, /Worker Workbench \(個人工作台\)/);
    assert.match(source, /`worker_\*`, `work_\*`, `fleet_\*`/);
    assert.match(source, /`worker_provider_status`.*`workbench_\*`/);
    assert.match(source, /「連接我的工作台」/);
    assert.match(source, /「把這項工作交給我的工作台處理」/);
    assert.match(source, /「查看我的工作台目前有哪些工作」/);
    assert.match(source, /「繼續工作台上之前的工作」/);
    assert.match(source, /`worker_attachment_prepare`/);
    assert.match(source, /HTTP 201/);
    assert.match(source, /5 MiB.*8 files and 10 MiB total/);
    assert.match(source, /same requestId and same attachment references/);
    assert.match(source, /T3 accepting the attachment does not mean the model has read it/);
    assert.match(source, /`attachments: \[\{ attachmentId \}\]`/);
    assert.match(source, /native attachment path does not require FFL/);
    assert.match(source, /cross-assistant continuation with attachments remains restricted by notification attribution/);
    assert.match(source, /\[Connect Worker Workbench \(連接個人工作台\)\]\(authorizationURL\)/);
    assert.match(source, /已安排工作台處理/);
    assert.match(source, /Reuse existing Routines for authorized assistants; do not recreate them or pair again because of terminology changes/);
    assert.doesNotMatch(source, /ordinary ad hoc work can always be completed directly/);
    assert.match(source, /Whether to delegate depends on user intent and applicable external work policy/);
    assert.match(source, /If delegation or continuation has been chosen.*Worker is needed for the first time.*prepare authorization as below/);
    assert.match(source, /first use the Gateway MCP read-only tools to check existing Jobs and Workspaces/);
    assert.match(source, /prefer omitting `modelSelection` initially/);
    assert.match(source, /do not independently choose another `modelSelection`/);
    assert.match(source, /reuse the assistant's own model/);
    assert.match(source, /source=explicit/);
    assert.match(source, /When Fleet Host \/ Project defaults exist, omit model parameters/);
    assert.match(source, /If uncertain or incompatible, ask the user which model to choose/);
    assert.match(source, /Do not first run local.*mkdir/);
    assert.match(source, /If this Bot's Gateway MCP is not enabled/);
    assert.match(source, /Never ask an ordinary user "Should I commit\?"/);
    assert.match(source, /worker_delivery_link/);
    assert.match(source, /worker_delivery_open/);
    assert.match(source, /folderPath/);
    assert.match(source, /do not make obtaining an HTTP URL a prerequisite/);
    assert.match(source, /worker_notification_status/);
    assert.match(source, /authorize initial Worker connection and automatic completion notifications together/);
    assert.match(source, /do not separately ask whether to enable notifications/);
    assert.match(source, /your own Bot ID/);
    assert.match(source, /Agent Address/);
    assert.match(source, /Different Bots can share a Worker/);
    assert.match(source, /Only after the receiver has been created and verified/);
    assert.match(source, /worker_provider_pair/);
    assert.match(source, /registered=true/);
    assert.match(source, /enabled=true/);
    assert.match(source, /notificationBound=true/);
    assert.match(source, /no separate Nuwa Agent Relay Skill installation is required/);
    assert.match(source, /schedule_list/);
    assert.match(source, /schedule_create/);
    assert.match(source, /on: \{ webhook: true \}/);
    assert.match(source, /Every new dispatch and continuation must include your own/);
    assert.match(source, /Assistants within the same verified OAuth connection can continue one another's Jobs/);
    assert.match(source, /different connections may do so only when the local owner explicitly approves sharing between those two connections/);
    assert.match(source, /previously saved notifications still go to their original receiver/);
    assert.match(source, /If continuation is rejected, busy or uncertain, do not call `work_start`, `worker_task_start` or create another Job/);
    assert.match(source, /preserve the Job ID, Thread, Worktree and Git history/);
    assert.match(source, /remove this field before calling the original Fleet/);
    assert.doesNotMatch(source, /dispatch immediately on the first assignment/);
    assert.match(source, /Do not lead with Job ID, Host, Workspace/);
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
    const connection = source.slice(source.indexOf('## Nuwa Studio:'), source.indexOf('## Concepts that must not be confused'));

    assert.match(connection, /If paired but offline, still create or verify your own Webhook Routine first/);
    assert.match(connection, /Rakazo must not use Agent Address manual mode/);
    assert.match(connection, /provide directly in chat a clickable link/);
    assert.match(connection, /Do not invoke Computer Use/);
    assert.match(connection, /all three fields: type, platform, botId/);
    assert.match(connection, /if paired, also provide the actual `connectionID`/);
    assert.match(connection, /sharing is off by default, and do not select it on the owner's behalf/);
});

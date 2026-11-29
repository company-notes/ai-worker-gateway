import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const skillURL = new URL('../.agents/skills/session-router/SKILL.md', import.meta.url);
const guideURL = new URL('../docs/openmausbot-setup.md', import.meta.url);

test('Session Router skill is discoverable for a new marketing work assignment, not only MCP-specific requests', async () => {
    const source = (await readFile(skillURL, 'utf8')).replace(/\r\n/g, '\n');
    const header = source.match(/^---\n([\s\S]*?)\n---\n/);
    assert.ok(header, 'Skill must have frontmatter for real skill discovery');
    assert.match(header[1], /^name: session-router$/m);
    assert.match(header[1], /description:.*marketing analysis.*AI Worker Gateway MCP/);
    assert.match(source, /first use the Gateway MCP read-only tools to check existing Jobs and Workspaces/);
    assert.match(source, /prefer omitting `modelSelection`/);
    assert.match(source, /do not independently choose another `modelSelection`/);
    assert.match(source, /reuse the assistant's own model/);
    assert.match(source, /source=explicit/);
    assert.match(source, /Respond in the user's preferred language/);
    assert.doesNotMatch(source, /\p{Script=Han}/u);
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
    assert.match(source, /If continuation is rejected, busy or uncertain, do not call `work_start`, `worker_task_start` or create another Job/);
    assert.match(source, /preserve the Job ID, Thread, Worktree and Git history/);
    assert.match(source, /remove this field before calling the original Fleet/);
    assert.doesNotMatch(source, /dispatch work before authorizing notifications/);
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
});

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { NotificationScenario } from './NotificationScenario.js';

const scenario = new NotificationScenario();
before(async () => scenario.start());
after(async () => scenario.close());

test('the shared MCP bearer authorizes tools, but does not identify a bot or reveal a webhook', async () => {
    const result = await scenario.rpc('worker_notification_status');
    assert.equal(result.status, 200);
    assert.equal(result.body.result.structuredContent.preference, 'unset');
    assert.equal((await scenario.rpc('worker_notification_status', {}, 'wrong-key')).status, 401);
});

test('pairing form is local-only, same-origin and does not leak receiver secret to MCP', async () => {
    const startedForPairing = await scenario.rpc('work_start', { task: 'Prepare initial work', requestId: 'browser-pairing' });
    const setup = await scenario.rpc('worker_notification_setup', {
        notificationSetupToken: startedForPairing.body.result.structuredContent.notificationSetupToken,
    });
    const { setupId, url } = setup.body.result.structuredContent;
    assert.ok(url.startsWith(scenario.address));
    assert.equal((await fetch(url)).status, 200);

    const form = new URLSearchParams({
        url: scenario.webhookURL,
        header: 'Authorization', secret: 'secret-only-in-local-form',
    });
    const attack = await fetch(url, {
        method: 'POST',
        headers: { origin: 'https://attacker.example', 'content-type': 'application/x-www-form-urlencoded' },
        body: form,
    });
    assert.equal(attack.status, 403);

    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        await page.goto(url);
        for (const field of ['url', 'secret']) {
            await page.locator('[name="' + field + '"]').fill(form.get(field));
        }

        const [legitimate] = await Promise.all([
            page.waitForNavigation(), page.getByRole('button', { name: '測試並儲存通知' }).click(),
        ]);
        assert.equal(legitimate.status(), 200, 'A real same-origin browser must be able to authorize notifications.');
        assert.match(await page.locator('body').innerText(), /Webhook 配對成功/);
        assert.doesNotMatch(await page.content(), /secret-only-in-local-form|[a-f0-9]{64}/);
    } finally {
        await browser.close();
    }

    const paired = await scenario.rpc('worker_notification_pairing_status', { setupId });
    const route = paired.body.result.structuredContent.notificationRouteId;
    assert.match(route, /^[a-f0-9]{64}$/);
    assert.equal((await scenario.rpc('worker_notification_status', {
        notificationRouteId: route,
    })).body.result.structuredContent.enabled, true);
    assert.equal((await fetch(url)).status, 200, 'Pairing GET may display a safe confirmation page.');
    assert.equal(scenario.callbacks.length, 1);
    assert.equal(scenario.callbacks[0].authorization, 'Bearer secret-only-in-local-form');
    assert.equal(scenario.callbacks[0].event.event, 'work.webhook_test');

    const started = await scenario.rpc('work_start', {
        task: 'Build a travel planner', requestId: 'paired-start',
        notificationRouteId: route,
    });
    assert.equal(started.body.result.isError, undefined);

    const jobID = started.body.result.structuredContent.job.jobId;
    await scenario.finish(jobID);
    assert.equal(scenario.callbacks.length, 2);
    assert.equal(scenario.callbacks[1].event.event, 'work.turn_finished');
    assert.equal(scenario.callbacks[1].event.jobId, jobID);
    assert.equal(scenario.callbacks[1].authorization, 'Bearer secret-only-in-local-form');

    const continued = await scenario.rpc('work_continue', { jobId: jobID, message: 'Add expense splitting', requestId: 'paired-continue' });
    assert.equal(continued.body.result.structuredContent.job.jobId, jobID);

    await scenario.finish(jobID);
    assert.equal(scenario.callbacks.length, 3, 'Continuing the same Job must inherit the existing notification route.');
    assert.equal(scenario.callbacks[2].event.jobId, jobID);
    assert.equal(scenario.callbacks[2].event.event, 'work.turn_finished');
    assert.notEqual(scenario.callbacks[1].event.deliveryId, scenario.callbacks[2].event.deliveryId);

    const forged = await scenario.rpc('worker_notification_status', { notificationRouteId: '0'.repeat(64) });
    assert.equal(forged.body.result.isError, true);
});

test('decline stores an off-route without any webhook; bogus route is refused before work dispatch', async () => {
    const declined = await scenario.rpc('worker_notification_decline');
    assert.equal(declined.body.result.structuredContent.preference, 'off');
    const route = declined.body.result.structuredContent.notificationRouteId;
    assert.equal((await scenario.rpc('worker_notification_status', {
        notificationRouteId: route,
    })).body.result.structuredContent.preference, 'off');
    const rejected = await scenario.rpc('work_start', {
        task: 'Should not bind', requestId: 'off-route-test',
        notificationRouteId: route,
    });
    assert.equal(rejected.body.result.isError, true);
});

class FirstJobPairingScenario extends NotificationScenario {
    async authorize(url) {
        const browser = await chromium.launch();

        try {
            const page = await browser.newPage();
            await page.goto(url);
            assert.equal(await page.locator('[name="name"]').count(), 0, 'The owner must not enter an assistant name.');
            await page.locator('[name="url"]').fill(this.webhookURL);
            await page.locator('[name="secret"]').fill('first-job-receiver-key');

            const [saved] = await Promise.all([
                page.waitForNavigation(), page.getByRole('button', { name: '測試並儲存通知' }).click(),
            ]);
            assert.equal(saved.status(), 200);
        } finally {
            await browser.close();
        }
    }
}

test('first dispatch precedes consent and a nameless browser pairing binds that same Job', async () => {
    const isolated = new FirstJobPairingScenario();

    try {
        await isolated.start();
        const started = await isolated.rpc('work_start', { task: 'Build a reading list', requestId: 'first-dispatch' });
        const { job, notificationSetupToken } = started.body.result.structuredContent;

        assert.equal(isolated.dispatches.length, 1);
        assert.equal(isolated.callbacks.length, 0);
        assert.match(notificationSetupToken ?? '', /^[a-f0-9]{64}$/, 'First dispatch must return a private attachment capability.');

        const invalid = await isolated.rpc('worker_notification_setup', { notificationSetupToken: '0'.repeat(64) });
        assert.equal(invalid.body.result.isError, true);

        const setup = await isolated.rpc('worker_notification_setup', { notificationSetupToken });
        const { url, setupId } = setup.body.result.structuredContent;
        await isolated.authorize(url);

        const paired = await isolated.rpc('worker_notification_pairing_status', { setupId });
        const { notificationRouteId, jobId } = paired.body.result.structuredContent;
        assert.match(notificationRouteId, /^[a-f0-9]{64}$/);
        assert.equal(jobId, job.jobId);
        assert.equal(isolated.dispatches.length, 1, 'Pairing must not create another Job.');

        await isolated.finish(job.jobId);
        assert.equal(isolated.callbacks.length, 2);
        assert.equal(isolated.callbacks[1].event.jobId, job.jobId);

        const replay = await isolated.rpc('worker_notification_setup', { notificationSetupToken });
        assert.equal(replay.body.result.isError, true, 'Attachment capability is single use.');
    } finally {
        await isolated.close();
    }
});

test('a Job completed before consent is delivered once after the owner pairs, and continuation still notifies', async () => {
    const isolated = new FirstJobPairingScenario();

    try {
        await isolated.start();
        const started = await isolated.rpc('work_start', { task: 'Build a quick note', requestId: 'fast-job' });
        const { job, notificationSetupToken } = started.body.result.structuredContent;

        await isolated.finish(job.jobId);
        assert.equal(isolated.callbacks.length, 0, 'No notifications before consent.');

        const setup = await isolated.rpc('worker_notification_setup', { notificationSetupToken });
        await isolated.authorize(setup.body.result.structuredContent.url);
        await isolated.gateway.notifications.poll();
        assert.equal(isolated.callbacks.length, 2);
        assert.equal(isolated.callbacks[1].event.jobId, job.jobId);
        assert.equal(isolated.callbacks[1].event.event, 'work.turn_finished');

        await isolated.gateway.notifications.poll();
        assert.equal(isolated.callbacks.length, 2, 'The catch-up event must not be duplicated.');

        await isolated.rpc('work_continue', { jobId: job.jobId, message: 'Add tags', requestId: 'fast-continue' });
        await isolated.finish(job.jobId);
        assert.equal(isolated.callbacks.length, 3);
        assert.notEqual(isolated.callbacks[1].event.deliveryId, isolated.callbacks[2].event.deliveryId);
    } finally {
        await isolated.close();
    }
});

test('owner can retry a rejected key on the same page and paste the complete Rakazo Authorization header', async () => {
    const isolated = new NotificationScenario();
    const key = 'disposable-rakazo-receiver-key';
    isolated.receiverAuthorization = 'Bearer ' + key;

    try {
        await isolated.start();
        const started = await isolated.rpc('work_start', { task: 'Build a small tool', requestId: 'retry-pairing' });
        const setup = await isolated.rpc('worker_notification_setup', {
            notificationSetupToken: started.body.result.structuredContent.notificationSetupToken,
        });
        const { url, setupId } = setup.body.result.structuredContent;
        const browser = await chromium.launch();

        try {
            const page = await browser.newPage();
            await page.goto(url);
            await page.locator('[name="url"]').fill(isolated.webhookURL);
            await page.locator('[name="secret"]').fill('incorrect-key');

            const [rejected] = await Promise.all([
                page.waitForNavigation(), page.getByRole('button', { name: '測試並儲存通知' }).click(),
            ]);
            assert.equal(rejected.status(), 400);
            assert.match(await page.getByRole('alert').innerText(), /HTTP 401/);
            assert.equal(await page.locator('[name="secret"]').inputValue(), '');
            assert.doesNotMatch(await page.content(), /incorrect-key/);
            assert.equal((await isolated.rpc('worker_notification_pairing_status', { setupId })).body.result.structuredContent.paired, false);

            // The rejected form itself is reusable, without a new setup link.
            await page.locator('[name="url"]').fill(isolated.webhookURL);
            await page.locator('[name="secret"]').fill('Authorization: Bearer ' + key);

            const [saved] = await Promise.all([
                page.waitForNavigation(), page.getByRole('button', { name: '測試並儲存通知' }).click(),
            ]);
            assert.equal(saved.status(), 200, 'Complete copied Authorization header must be accepted on the same unexpired link.');
            assert.equal(isolated.callbacks.length, 1);
            assert.equal(isolated.callbacks[0].authorization, 'Bearer ' + key);
            assert.doesNotMatch(await page.content(), /disposable-rakazo-receiver-key/);
        } finally {
            await browser.close();
        }

        assert.equal((await isolated.rpc('worker_notification_pairing_status', { setupId })).body.result.structuredContent.paired, true);
    } finally {
        await isolated.close();
    }
});

test('an owner can authorize now and the assistant can claim the route after link expiry and Gateway restart', async (context) => {
    const isolated = new FirstJobPairingScenario();

    try {
        await isolated.start();
        const startedForPairing = await isolated.rpc('work_start', { task: 'Build initial tool', requestId: 'durable-pairing' });
        const setup = await isolated.rpc('worker_notification_setup', {
            notificationSetupToken: startedForPairing.body.result.structuredContent.notificationSetupToken,
        });
        const { url, setupId } = setup.body.result.structuredContent;
        const browserNonce = new URL(url).pathname.split('/').at(-1);

        assert.notEqual(browserNonce, setupId, 'The public browser URL cannot be the private claim credential.');

        await isolated.authorize(url);
        assert.equal(isolated.callbacks.length, 1, 'The owner received the real webhook test.');

        const denied = await isolated.rpc('worker_notification_pairing_status', { setupId: browserNonce });
        assert.equal(denied.body.result.isError, true);
        assert.equal((await isolated.rpc('worker_notification_pairing_status', { setupId }, 'wrong-key')).status, 401);

        context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
        context.mock.timers.tick(11 * 60_000);
        assert.notEqual((await fetch(url)).status, 200, 'Expired browser authorization must remain expired.');

        const late = await isolated.rpc('worker_notification_pairing_status', { setupId });
        assert.equal(late.body.result.structuredContent?.paired, true,
            'A successful authorization must remain claimable after its browser link expires.');
        const route = late.body.result.structuredContent.notificationRouteId;

        await isolated.restartGateway();
        const recovered = await isolated.rpc('worker_notification_pairing_status', { setupId });
        assert.equal(recovered.body.result.structuredContent?.notificationRouteId, route,
            'A Gateway restart must preserve the same private route without another authorization.');
        assert.equal((await isolated.rpc('worker_notification_status', {
            notificationRouteId: route,
        })).body.result.structuredContent.enabled, true);

        const started = await isolated.rpc('work_start', {
            task: 'Build a subscription tracker', requestId: 'delayed-pairing-start', notificationRouteId: route,
        });
        const jobID = started.body.result.structuredContent.job.jobId;
        await isolated.finish(jobID);

        const continued = await isolated.rpc('work_continue', {
            jobId: jobID, message: 'Add annual totals', requestId: 'delayed-pairing-continue',
        });
        assert.equal(continued.body.result.structuredContent.job.jobId, jobID);

        await isolated.finish(jobID);
        assert.deepEqual(isolated.callbacks.map((item) => item.event.event),
            ['work.webhook_test', 'work.turn_finished', 'work.turn_finished']);
        assert.ok(isolated.callbacks.slice(1).every((item) => item.event.jobId === jobID));
    } finally {
        context.mock.timers.reset();
        await isolated.close();
    }
});

test('missing first Job token cannot create a misleading receiver-only pairing', async () => {
    const isolated = new FirstJobPairingScenario();

    try {
        await isolated.start();
        const started = await isolated.rpc('work_start', { task: 'Build a habit tracker', requestId: 'habit-first' });
        const { job, notificationSetupToken, notificationBound } = started.body.result.structuredContent;
        assert.equal(notificationBound, false);

        const missing = await isolated.rpc('worker_notification_setup', {});
        assert.equal(missing.body.result.isError, true, 'An omitted Job token must fail before a form can be issued.');
        assert.equal(isolated.callbacks.length, 0);

        const unbound = await isolated.rpc('work_continue', {
            jobId: job.jobId, message: 'Refine existing requirements', requestId: 'habit-unbound-followup',
        });
        assert.equal(unbound.body.result.structuredContent.notificationBound, false);

        const setup = await isolated.rpc('worker_notification_setup', { notificationSetupToken });
        assert.equal(setup.body.result.structuredContent.jobId, job.jobId);

        await isolated.authorize(setup.body.result.structuredContent.url);
        const paired = await isolated.rpc('worker_notification_pairing_status', { setupId: setup.body.result.structuredContent.setupId });
        assert.equal(paired.body.result.structuredContent.jobId, job.jobId);
        assert.equal(paired.body.result.structuredContent.notificationBound, true);

        await isolated.finish(job.jobId);
        const continued = await isolated.rpc('work_continue', {
            jobId: job.jobId, message: 'Add weekly targets', requestId: 'habit-followup',
        });
        assert.equal(continued.body.result.structuredContent.notificationBound, true);

        await isolated.finish(job.jobId);
        assert.deepEqual(isolated.callbacks.map((item) => item.event.event),
            ['work.webhook_test', 'work.turn_finished', 'work.turn_finished']);
    } finally {
        await isolated.close();
    }
});

test('late pairing does not report a native conversation as the initial Work completion', async () => {
    const scenario = new FirstJobPairingScenario();

    try {
        await scenario.start();
        const started = await scenario.rpc('work_start', { task: 'Build a reading list', requestId: 'late-pair-start' });
        const { job, notificationSetupToken } = started.body.result.structuredContent;
        await scenario.finish(job.jobId, { fromState: 'running', reason: 'completed' });
        await scenario.finish(job.jobId, { type: 'turn_finished', fromState: 'idle', reason: 'completed' });

        const setup = await scenario.rpc('worker_notification_setup', { notificationSetupToken });
        const { url, setupId } = setup.body.result.structuredContent;
        await scenario.authorize(url);
        const paired = await scenario.rpc('worker_notification_pairing_status', { setupId });
        assert.equal(paired.body.result.structuredContent.notificationBound, true);
        await scenario.gateway.notifications.poll();

        assert.deepEqual(scenario.callbacks.map(({ event }) => event.event), ['work.webhook_test'],
            'A later native conversation is not the original Work result.');

        await scenario.rpc('work_continue', {
            jobId: job.jobId, message: 'Add reading categories', requestId: 'late-pair-followup',
        });
        await scenario.finish(job.jobId, { fromState: 'running', reason: 'completed' });
        assert.deepEqual(scenario.callbacks.map(({ event }) => event.event), ['work.webhook_test', 'work.turn_finished']);
    } finally {
        await scenario.close();
    }
});

test('an assistant reading only the first text block can pair the original Job and receive completion', async () => {
    const isolated = new FirstJobPairingScenario();

    try {
        await isolated.start();
        const status = await isolated.rpc('worker_notification_status');
        assert.equal(JSON.parse(status.body.result.content[0].text).preference, 'unset');

        const started = await isolated.rpc('work_start', {
            task: 'Build a daily horoscope tool', requestId: 'visible-dispatch',
        });
        const result = started.body.result;
        const first = JSON.parse(result.content[0].text);

        assert.equal(first.job.jobId, result.structuredContent.job.jobId);
        assert.equal(first.notificationBound, false);
        assert.match(first.notificationSetupToken ?? '', /^[a-f0-9]{64}$/,
            'The first text block must contain the private token, even without structuredContent.');
        assert.equal(first.notificationSetupToken, result.structuredContent.notificationSetupToken);

        const setup = await isolated.rpc('worker_notification_setup', {
            notificationSetupToken: first.notificationSetupToken,
        });
        const { url, setupId } = JSON.parse(setup.body.result.content[0].text);
        await isolated.authorize(url);

        const paired = await isolated.rpc('worker_notification_pairing_status', { setupId });
        const receipt = JSON.parse(paired.body.result.content[0].text);

        assert.equal(receipt.jobId, first.job.jobId);
        assert.equal(receipt.notificationBound, true);

        await isolated.finish(first.job.jobId);
        const continued = await isolated.rpc('work_continue', {
            jobId: first.job.jobId, message: 'Add a daily guide', requestId: 'visible-continue',
        });
        const followup = JSON.parse(continued.body.result.content[0].text);

        assert.equal(followup.job.jobId, first.job.jobId);
        assert.equal(followup.notificationBound, true);

        await isolated.finish(first.job.jobId);

        assert.deepEqual(isolated.callbacks.map((item) => item.event.event),
            ['work.webhook_test', 'work.turn_finished', 'work.turn_finished']);
    } finally {
        await isolated.close();
    }
});

class AssistantNotificationScenario extends NotificationScenario {
    async assistant(identity, webhook, token = NotificationScenario.clientToken, origin, scope = 'a'.repeat(64), sharedConnections) {
        const encoded = Buffer.from(JSON.stringify(identity)).toString('base64url');
        const response = await fetch(this.address + '/notifications/assistants/' + scope + '/' + encoded, {
            method: webhook === undefined ? 'GET' : 'PUT',
            headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json',
                ...(origin ? { origin } : {}) },
            ...(webhook === undefined ? {} : { body: JSON.stringify({ webhook, ...(sharedConnections === undefined ? {} : { sharedConnections }) }) }),
        });

        return { status: response.status, data: await response.json() };
    }
}

test('two assistants sharing the same connection can recover their own notification routes before dispatch', async () => {
    const scenario = new AssistantNotificationScenario();
    const first = { type: 'bot', platform: 'rakazo', botId: 'bot-a' };
    const second = { type: 'bot', platform: 'rakazo', botId: 'bot-b' };
    const manual = { type: 'agentAddress', address: 'codex@example.test' };

    try {
        await scenario.start();
        const webhook = { url: scenario.webhookURL, header: 'Authorization', secret: 'first-key' };

        assert.equal((await scenario.assistant(first, webhook, 'wrong-key')).status, 401);
        assert.equal((await scenario.assistant(first, webhook, NotificationScenario.clientToken,
            'https://untrusted.example')).status, 403);
        assert.equal(scenario.callbacks.length, 0);

        const registered = await scenario.assistant(first, webhook);

        assert.equal(registered.status, 200, 'The owner can register a Bot before any Job.');
        assert.equal(registered.data.enabled, true);
        assert.equal((await scenario.assistant(second)).data.registered, false);
        const other = await scenario.assistant(second, { ...webhook, secret: 'second-key' });
        assert.notEqual(other.data.notificationRouteId, registered.data.notificationRouteId);

        const address = await scenario.assistant(manual, null);

        assert.equal(address.data.registered, true);
        assert.equal(address.data.enabled, false);
        assert.equal(scenario.callbacks.length, 2);
        assert.equal(scenario.dispatches.length, 0);

        await scenario.restartGateway();
        const saved = await scenario.assistant({ botId: 'bot-a', platform: 'rakazo', type: 'bot' });

        assert.equal(saved.data.notificationRouteId, registered.data.notificationRouteId);

        const jobs = [];
        for (const route of [saved.data.notificationRouteId, other.data.notificationRouteId, address.data.notificationRouteId]) {
            const started = await scenario.rpc('work_start', {
                task: 'Build a walking tracker', requestId: 'assistant-' + route.slice(0, 8), notificationRouteId: route,
            });
            assert.equal(started.body.result.structuredContent.notificationBound, route !== address.data.notificationRouteId);
            const jobId = started.body.result.structuredContent.job.jobId;
            jobs.push(jobId);
            await scenario.finish(jobId);
        }

        const outsider = await scenario.assistant(manual, null, NotificationScenario.clientToken, undefined, 'b'.repeat(64));
        const denied = await scenario.rpc('work_continue', {
            jobId: jobs[0], message: 'Other connection', requestId: 'other-connection',
            notificationRouteId: outsider.data.notificationRouteId,
        });

        assert.equal(denied.body.result.isError, true);
        assert.equal(scenario.dispatches.length, 3);

        const continuedBySecond = await scenario.rpc('work_continue', {
            jobId: jobs[0], message: 'Add quick entry and presets', requestId: 'shared-continuation',
            notificationRouteId: other.data.notificationRouteId,
        });

        assert.notEqual(continuedBySecond.body.result.isError, true, continuedBySecond.body.result.content[0].text);
        assert.equal(continuedBySecond.body.result.structuredContent.job.jobId, jobs[0]);
        assert.equal(continuedBySecond.body.result.structuredContent.notificationBound, true);
        await scenario.finish(jobs[0]);

        for (const [index, route] of [[0, saved.data.notificationRouteId], [2, address.data.notificationRouteId]]) {
            const continued = await scenario.rpc('work_continue', {
                jobId: jobs[index], message: 'Add a weekly goal', requestId: 'correct-' + index,
                notificationRouteId: route,
            });
            assert.equal(continued.body.result.structuredContent.notificationBound, index === 0);
            await scenario.finish(jobs[index]);
        }

        assert.deepEqual(scenario.callbacks.filter((item) => item.event.event === 'work.turn_finished')
            .map((item) => item.authorization), ['Bearer first-key', 'Bearer second-key', 'Bearer second-key', 'Bearer first-key']);
        assert.equal(scenario.dispatches.length, 6);
        assert.equal(scenario.jobs.size, 3, 'A follow-up must never create another Job.');
    } finally {
        await scenario.close();
    }
});

class SharedContinuationScenario extends AssistantNotificationScenario {
    async registerBot(name, scope = 'a'.repeat(64), sharedConnections, platform = 'rakazo') {
        const identity = { type: 'bot', platform, botId: name };
        const webhook = { url: this.webhookURL, header: 'Authorization', secret: name + '-key' };
        const registration = await this.assistant(identity, webhook, NotificationScenario.clientToken,
            undefined, scope, sharedConnections);

        assert.equal(registration.status, 200, 'The owner authorizes this assistant.');
        assert.equal(registration.data.enabled, true);

        return registration.data.notificationRouteId;
    }

    async startJob(route, requestId = 'original-start') {
        const response = await this.rpc('work_start', {
            task: 'Build a water tracker', requestId, notificationRouteId: route,
        });
        assert.equal(response.status, 200);
        assert.notEqual(response.body.result.isError, true, response.body.result.content[0].text);

        return response.body.result.structuredContent;
    }

    async continueJob(route, jobId, requestId) {
        const response = await this.rpc('work_continue', {
            jobId, requestId, message: 'Extend the existing tool', ...(route ? { notificationRouteId: route } : {}),
        });
        assert.equal(response.status, 200);

        return response.body.result;
    }

    async verifyContinued(route, jobId, requestId, replayed = false) {
        const result = await this.continueJob(route, jobId, requestId);
        assert.notEqual(result.isError, true, result.content[0].text);
        assert.equal(result.structuredContent.job.jobId, jobId, 'The original Job must survive the handoff.');
        assert.equal(result.structuredContent.replayed, replayed);
        assert.equal(result.structuredContent.notificationBound, true);

        return result;
    }

    completionRecipients() {
        return this.callbacks.filter((item) => item.event.event === 'work.turn_finished')
            .map((item) => [item.event.jobId, item.authorization]);
    }
}

test('native communication turns do not notify the previous Work requester, but a new Work continuation does', async () => {
    const scenario = new SharedContinuationScenario();

    try {
        await scenario.start();
        const first = await scenario.registerBot('work-owner');
        const second = await scenario.registerBot('next-owner');
        const { job: { jobId } } = await scenario.startJob(first);
        await scenario.finish(jobId, { fromState: 'running', reason: 'completed' });

        // A Relay reply can start and finish between two Fleet observations.
        await scenario.finish(jobId, { type: 'turn_finished', fromState: 'idle', reason: 'completed' });

        // A longer native turn can be observed running before it finishes.
        scenario.transition(jobId, 'running', { reason: 'turn_started' });
        await scenario.gateway.notifications.poll();
        await scenario.restartGateway();
        await scenario.finish(jobId, { fromState: 'running', reason: 'completed' });

        // A native permission question belongs to the native conversation, not to the previous Work.
        scenario.transition(jobId, 'needs_input', { reason: 'approval' });
        await scenario.gateway.notifications.poll();
        scenario.transition(jobId, 'running', { reason: 'running' });
        await scenario.finish(jobId, { fromState: 'running', reason: 'completed' });

        assert.equal(scenario.callbacks.filter(({ event }) => event.event === 'work.needs_input').length, 0);

        await scenario.verifyContinued(second, jobId, 'actual-followup');
        await scenario.finish(jobId, { fromState: 'running', reason: 'completed' });

        assert.deepEqual(scenario.completionRecipients(), [
            [jobId, 'Bearer work-owner-key'], [jobId, 'Bearer next-owner-key'],
        ], 'Native communication must not produce Work completion notifications.');
        assert.equal(scenario.jobs.size, 1);
    } finally {
        await scenario.close();
    }
});

test('delegated Work remains open across restart until the coordinator finishes', async () => {
    const scenario = new SharedContinuationScenario();

    try {
        await scenario.start();
        const route = await scenario.registerBot('coordinator-owner');
        const { job: { jobId } } = await scenario.startJob(route);

        const job = scenario.jobs.get(jobId);
        job.waitingOnDelegatedWork = true;
        await scenario.finish(jobId, { fromState: 'running', reason: 'waiting_on_delegated_work' });

        assert.deepEqual(scenario.completionRecipients(), [], 'Child work is not the coordinator result.');

        await scenario.restartGateway();
        job.waitingOnDelegatedWork = false;
        await scenario.finish(jobId, { type: 'turn_finished', fromState: 'idle', reason: 'completed' });

        assert.deepEqual(scenario.completionRecipients(), [[jobId, 'Bearer coordinator-owner-key']],
            'An automatic delegated Work resume must still notify its original requester.');

        await scenario.finish(jobId, { type: 'turn_finished', fromState: 'idle', reason: 'completed' });
        assert.deepEqual(scenario.completionRecipients(), [[jobId, 'Bearer coordinator-owner-key']]);
    } finally {
        await scenario.close();
    }
});

test('delayed earlier completions retain their recipient across cross-assistant handoff, restart and replay', async () => {
    const scenario = new SharedContinuationScenario();

    try {
        await scenario.start();
        const first = await scenario.registerBot('first');
        const second = await scenario.registerBot('second');
        const { job: { jobId } } = await scenario.startJob(first);

        scenario.receiverAuthorization = 'Bearer second-key';
        await scenario.finish(jobId);
        assert.deepEqual(scenario.completionRecipients(), [], 'A failed old delivery remains pending.');

        await scenario.verifyContinued(first, jobId, 'first-followup');
        scenario.complete(jobId);
        await scenario.verifyContinued(second, jobId, 'second-followup');
        assert.equal(scenario.jobs.size, 1);

        scenario.receiverAuthorization = null;
        await scenario.restartGateway();
        await scenario.finish(jobId);
        assert.deepEqual(scenario.completionRecipients(), [
            [jobId, 'Bearer first-key'], [jobId, 'Bearer first-key'], [jobId, 'Bearer second-key'],
        ], 'Both staged and unpolled earlier completions keep their original recipient.');

        const startReplay = await scenario.startJob(first);
        assert.equal(startReplay.created, false);
        assert.equal(startReplay.job.jobId, jobId);
        assert.equal(startReplay.notificationBound, false, 'Replaying the original start must not take back the notification recipient.');

        await scenario.verifyContinued(first, jobId, 'first-again');
        await scenario.finish(jobId);

        const replay = await scenario.continueJob(second, jobId, 'second-followup');
        assert.equal(replay.structuredContent.replayed, true);
        assert.equal(replay.structuredContent.notificationBound, false, 'Replaying an old request cannot transfer the current recipient.');
        assert.equal(scenario.dispatches.length, 4);
        assert.equal(scenario.jobs.size, 1);

        await scenario.gateway.notifications.poll();
        assert.deepEqual(scenario.completionRecipients().map((entry) => entry[1]),
            ['Bearer first-key', 'Bearer first-key', 'Bearer second-key', 'Bearer first-key']);
    } finally {
        await scenario.close();
    }
});

test('busy or rejected cross-assistant continuations never change the current notification recipient', async () => {
    const scenario = new SharedContinuationScenario();

    try {
        await scenario.start();
        const first = await scenario.registerBot('first');
        const second = await scenario.registerBot('second');
        const { job: { jobId } } = await scenario.startJob(first);

        const busy = await scenario.continueJob(second, jobId, 'busy-followup');
        assert.equal(busy.isError, true);
        assert.match(busy.content[0].text, /idle Job/);
        assert.equal(scenario.dispatches.length, 1, 'A busy cross-assistant request must not reach Fleet.');

        await scenario.finish(jobId);
        const unregistered = await scenario.continueJob(undefined, jobId, 'missing-identity');
        assert.equal(unregistered.isError, true, 'A Studio-scoped Job requires a verified assistant route.');

        scenario.rejectContinuation = true;
        const rejected = await scenario.continueJob(second, jobId, 'rejected-followup');
        assert.equal(rejected.isError, true);
        assert.match(rejected.content[0].text, /invalid_argument/);
        assert.equal(scenario.dispatches.length, 1);

        scenario.rejectContinuation = false;
        await scenario.verifyContinued(first, jobId, 'owner-followup');
        await scenario.finish(jobId);
        await scenario.verifyContinued(second, jobId, 'accepted-followup');
        await scenario.finish(jobId);

        assert.deepEqual(scenario.completionRecipients().map((entry) => entry[1]),
            ['Bearer first-key', 'Bearer first-key', 'Bearer second-key']);
    } finally {
        await scenario.close();
    }
});

test('a lost cross-assistant response survives restart and reconciles only the same idempotent request', async () => {
    const scenario = new SharedContinuationScenario();

    try {
        await scenario.start();
        const first = await scenario.registerBot('first');
        const second = await scenario.registerBot('second');
        const { job: { jobId } } = await scenario.startJob(first);
        await scenario.finish(jobId);

        scenario.loseContinuationResponse = true;
        const unknown = await scenario.continueJob(second, jobId, 'lost-response');
        assert.equal(unknown.isError, true);
        assert.match(unknown.content[0].text, /outcome is unknown/);
        assert.equal(scenario.dispatches.length, 2, 'Fleet accepted the original continuation once.');

        scenario.complete(jobId);

        await scenario.restartGateway();
        await scenario.gateway.notifications.poll();
        assert.deepEqual(scenario.completionRecipients(), [[jobId, 'Bearer first-key']],
            'Unconfirmed new events are held, not sent to the previous assistant.');

        const competing = await scenario.continueJob(first, jobId, 'competing-followup');
        assert.equal(competing.isError, true);
        assert.match(competing.content[0].text, /earlier continuation is unconfirmed/);

        await scenario.verifyContinued(second, jobId, 'lost-response', true);
        await scenario.gateway.notifications.poll();
        assert.deepEqual(scenario.completionRecipients(), [
            [jobId, 'Bearer first-key'], [jobId, 'Bearer second-key'],
        ]);
        assert.equal(scenario.dispatches.length, 2, 'Reconciliation must not send another instruction.');
    } finally {
        await scenario.close();
    }
});

test('existing encrypted assistant routes recover their verified connection scope without re-pairing', async () => {
    const scenario = new SharedContinuationScenario();

    try {
        await scenario.start();
        const first = await scenario.registerBot('first');
        const second = await scenario.registerBot('second');
        const { job: { jobId } } = await scenario.startJob(first);
        await scenario.finish(jobId);

        // Recreate the pre-upgrade encrypted registry shape, then load it through the real Gateway.
        await scenario.gateway.notifications.store.change((state) => {
            delete state.jobScopes;
            delete state.handoffs;

            for (const profile of Object.values(state.profiles)) {
                delete profile.scope;
            }
        });
        await scenario.restartGateway();

        const secondStatus = await scenario.assistant({ type: 'bot', platform: 'rakazo', botId: 'second' });
        assert.equal(secondStatus.data.notificationRouteId, second);

        const unknownScope = await scenario.continueJob(second, jobId, 'scope-recovery');
        assert.equal(unknownScope.isError, true, 'Unknown legacy scope must not be guessed.');

        const firstStatus = await scenario.assistant({ type: 'bot', platform: 'rakazo', botId: 'first' });
        assert.equal(firstStatus.data.notificationRouteId, first);
        assert.equal(firstStatus.data.enabled, true);

        await scenario.verifyContinued(second, jobId, 'scope-recovery');
        await scenario.finish(jobId);

        assert.deepEqual(scenario.completionRecipients().map((entry) => entry[1]),
            ['Bearer first-key', 'Bearer second-key']);
        assert.equal(scenario.callbacks.filter((item) => item.event.event === 'work.webhook_test').length, 2,
            'Scope recovery must not replace or re-test registered receivers.');
    } finally {
        await scenario.close();
    }
});

test('an owner can explicitly allow two separate Worker connections to continue the original Jobs', async () => {
    const scenario = new SharedContinuationScenario();
    const rakazo = 'a'.repeat(64);
    const grok = 'b'.repeat(64);
    const separate = 'c'.repeat(64);

    try {
        await scenario.start();
        const first = await scenario.registerBot('rakazo-owner', rakazo);
        const second = await scenario.registerBot('grok-owner', grok, undefined, 'grokbot');
        const outsider = await scenario.registerBot('isolated', separate);
        const { job: { jobId } } = await scenario.startJob(first);
        await scenario.finish(jobId);

        const denied = await scenario.continueJob(second, jobId, 'not-shared');
        assert.equal(denied.isError, true, 'Pairing alone must not authorize cross-connection continuation.');
        assert.equal(scenario.dispatches.length, 1);

        const approved = await scenario.registerBot('grok-owner', grok, [rakazo], 'grokbot');
        assert.equal(approved, second, 'Owner approval must not replace the existing notification route.');
        await scenario.restartGateway();
        await scenario.verifyContinued(second, jobId, 'owner-approved');
        await scenario.finish(jobId);

        const isolated = await scenario.continueJob(outsider, jobId, 'still-isolated');
        assert.equal(isolated.isError, true);
        await scenario.verifyContinued(first, jobId, 'return-to-original');
        await scenario.finish(jobId);

        assert.equal(scenario.jobs.size, 1);
        assert.equal(scenario.dispatches.length, 3);
        assert.deepEqual(scenario.completionRecipients(), [
            [jobId, 'Bearer rakazo-owner-key'], [jobId, 'Bearer grok-owner-key'],
            [jobId, 'Bearer rakazo-owner-key'],
        ]);

        const { job: { jobId: grokJob } } = await scenario.startJob(second, 'grok-start');
        await scenario.finish(grokJob);
        await scenario.verifyContinued(first, grokJob, 'grok-to-rakazo');
        await scenario.finish(grokJob);
        await scenario.registerBot('grok-owner', grok, [], 'grokbot');

        assert.equal((await scenario.continueJob(first, grokJob, 'sharing-revoked')).isError, true,
            'Removing the sharing approval must also protect a Job whose latest recipient was the other connection.');
        await scenario.verifyContinued(second, grokJob, 'owner-after-revocation');
        await scenario.finish(grokJob);

        assert.equal(scenario.jobs.size, 2);
        assert.equal(scenario.dispatches.length, 6);
        assert.deepEqual(scenario.completionRecipients().slice(-3), [
            [grokJob, 'Bearer grok-owner-key'], [grokJob, 'Bearer rakazo-owner-key'],
            [grokJob, 'Bearer grok-owner-key'],
        ]);
    } finally {
        await scenario.close();
    }
});

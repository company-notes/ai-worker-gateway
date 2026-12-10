import assert from 'node:assert/strict';
import test from 'node:test';
import { NotificationScenario } from './NotificationScenario.js';

class WorkAttachmentScenario extends NotificationScenario {
    async authorize(botId, scope = 'a'.repeat(64)) {
        const identity = Buffer.from(JSON.stringify({ type: 'bot', platform: 'rakazo', botId })).toString('base64url');
        const response = await fetch(this.address + '/notifications/assistants/' + scope + '/' + identity, {
            method: 'PUT',
            headers: { authorization: 'Bearer ' + NotificationScenario.clientToken, 'content-type': 'application/json' },
            body: JSON.stringify({ webhook: { url: this.webhookURL, header: 'Authorization', secret: 'test-key-' + botId } }),
        });

        assert.equal(response.status, 200);

        return (await response.json()).notificationRouteId;
    }

    async tool(name, args, denied = false) {
        const { status, body } = await this.rpc(name, args);
        assert.equal(status, 200);
        assert.equal(body.result.isError === true, denied, body.result.content[0].text);

        return body.result.structuredContent;
    }
}

test('a screenshot reaches the original authorized Job using native Fleet bytes and a scoped staged reference', async () => {
    const scenario = new WorkAttachmentScenario();
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=', 'base64');

    try {
        await scenario.start();
        const notificationRouteId = await scenario.authorize('owner');
        const otherRoute = await scenario.authorize('other', 'b'.repeat(64));

        const started = await scenario.tool('work_start', { task: 'Build a chat UI', requestId: 'chat-start', notificationRouteId });
        const jobId = started.job.jobId;
        await scenario.finish(jobId);

        const prepared = await scenario.tool('worker_attachment_prepare', {
            name: 'layout.png', mimeType: 'image/png', sizeBytes: image.length, notificationRouteId,
        });
        assert.ok(prepared.uploadTicket, 'A scoped upload capability must be returned.');
        assert.ok(prepared.attachmentId, 'The original attachment gets an opaque staged reference.');
        assert.equal(prepared.uploadUrl, undefined, 'The private Fleet upload URL must not leave the Gateway.');

        const upload = { uploadTicket: prepared.uploadTicket, data: image.toString('base64'), notificationRouteId };
        await scenario.tool('worker_attachment_upload', { ...upload, notificationRouteId: otherRoute }, true);
        await scenario.tool('worker_attachment_upload', { ...upload, data: image.subarray(0, 8).toString('base64') }, true);
        assert.equal(scenario.attachments.received.length, 0);

        await scenario.tool('worker_attachment_upload', upload);
        await scenario.tool('worker_attachment_upload', upload, true);

        const args = { jobId, message: 'Inspect this screenshot without changing code', requestId: 'chat-image',
            attachments: [{ attachmentId: prepared.attachmentId }], notificationRouteId };

        await scenario.restartGateway();
        await scenario.tool('work_continue', { ...args, notificationRouteId: otherRoute }, true);
        await scenario.tool('work_continue', { ...args, attachments: [{ attachmentId: prepared.attachmentId.split('.')[0] }] }, true);

        const result = await scenario.tool('work_continue', args);
        assert.equal(result.job.jobId, jobId);
        assert.equal(result.notificationBound, true);
        assert.equal(scenario.attachments.received.length, 1);
        assert.equal(scenario.attachments.received[0].data, image.toString('base64'));
        assert.equal(scenario.attachments.received[0].mimeType, 'image/png');
        assert.equal(scenario.attachments.received[0].jobId, jobId);
        assert.match(scenario.attachments.received[0].attachmentId, /^att_[A-Za-z0-9_-]{24}$/);

        const replay = await scenario.tool('work_continue', args);
        assert.equal(replay.replayed, true);
        assert.equal(scenario.attachments.received.length, 1, 'An identical retry must not send the file twice.');
        assert.equal(scenario.jobs.size, 1);

        const next = await scenario.tool('worker_attachment_prepare', {
            name: 'initial-layout.png', mimeType: 'image/png', sizeBytes: image.length, notificationRouteId,
        });
        await scenario.tool('worker_attachment_upload', { ...upload, uploadTicket: next.uploadTicket });
        const independent = await scenario.tool('work_start', { task: 'Build another UI', requestId: 'another-chat',
            notificationRouteId, attachments: [{ attachmentId: next.attachmentId }] });
        assert.notEqual(independent.job.jobId, jobId);
        assert.equal(scenario.attachments.received.length, 2);
        assert.equal(scenario.attachments.received[1].data, image.toString('base64'));
    } finally {
        await scenario.close();
    }
});

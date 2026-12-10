import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

/** Controlled native Fleet boundary: exact bytes, expiring one-use upload and staged claims. */
export class FleetAttachmentFixture {
    constructor() {
        this.slots = new Map();
        this.received = [];
    }

    prepare(args, origin) {
        const attachmentId = 'att_' + randomBytes(18).toString('base64url');
        const token = randomBytes(24).toString('base64url');
        const slot = { ...args, attachmentId, token, bytes: null, spent: false };
        this.slots.set(attachmentId, slot);

        return { attachmentId, uploadUrl: origin + '/attachments?token=' + token,
            name: args.name ?? null, mimeType: args.mimeType, sizeBytes: args.sizeBytes,
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
            claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString() };
    }

    async upload(request, response) {
        const url = new URL(request.url, 'http://127.0.0.1');

        if (url.pathname !== '/attachments') {
            return false;
        }

        const slot = [...this.slots.values()].find((entry) => entry.token === url.searchParams.get('token'));
        if (!slot || slot.spent || request.method !== 'POST') {
            response.writeHead(401);
            response.end();
            return true;
        }

        slot.spent = true;
        const chunks = [];
        for await (const chunk of request) {
            chunks.push(chunk);
        }

        const bytes = Buffer.concat(chunks);
        assert.equal(request.headers.authorization, undefined, 'Use only the native upload capability.');
        assert.equal(request.headers['content-type'], slot.mimeType);
        assert.equal(bytes.length, slot.sizeBytes);

        slot.bytes = bytes;
        response.writeHead(201, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ attachmentId: slot.attachmentId, mimeType: slot.mimeType,
            sizeBytes: bytes.length, status: 'uploaded' }));

        return true;
    }

    claim(args) {
        for (const attachment of args.attachments ?? []) {
            const slot = this.slots.get(attachment.attachmentId);
            assert.ok(slot?.bytes, 'The exact uploaded native attachment must be present before dispatch.');
            this.received.push({ jobId: args.jobId ?? null, attachmentId: slot.attachmentId,
                name: attachment.name ?? slot.name, mimeType: slot.mimeType, data: slot.bytes.toString('base64') });
            slot.bytes = null;
        }
    }
}

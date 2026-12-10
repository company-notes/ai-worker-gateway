import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Adapts Fleet's native staged uploads to scoped Workbench capabilities. */
export class WorkAttachmentService {
    static maxBytes = 5 * 1024 * 1024;
    static maxEnvelope = 8 * 1024 * 1024;
    static maxOrdinaryEnvelope = 1_048_576;
    static prepareTool = 'worker_attachment_prepare';
    static uploadTool = 'worker_attachment_upload';
    static nativeID = /^att_[A-Za-z0-9_-]{24}$/;
    static reference = /^(att_[A-Za-z0-9_-]{24})\.([a-f0-9]{64})$/;
    static mimeTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp',
        'text/plain', 'text/markdown', 'text/csv', 'application/json', 'application/pdf', 'application/octet-stream'];

    constructor(config, upstream, notifications) {
        this.upstream = upstream;
        this.notifications = notifications;
        this.uploadEndpoint = new URL('/attachments', config.upstreamURL);
        this.signingKey = createHash('sha256').update('work-attachment-sign-v1\0' + config.notificationStorageKey).digest();
        this.ticketKey = createHash('sha256').update('work-attachment-ticket-v1\0' + config.notificationStorageKey).digest();
    }

    static getTools() {
        const route = { type: 'string', description: 'Private verified assistant route supplied by Studio.' };

        return [{
            name: this.prepareTool,
            description: 'Prepare a native Workbench attachment for work_start or work_continue. Use the exact file size and MIME type. Studio provides the private route; Remote MCP provides the one-time HTTPS upload URL.',
            inputSchema: { type: 'object', properties: {
                name: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$' },
                mimeType: { type: 'string', enum: this.mimeTypes },
                sizeBytes: { type: 'integer', minimum: 1, maximum: this.maxBytes },
                notificationRouteId: route,
            }, required: ['mimeType', 'sizeBytes', 'notificationRouteId'], additionalProperties: false },
        }, {
            name: this.uploadTool,
            description: 'Private Studio transport for a prepared Workbench attachment. Not a conversational tool.',
            inputSchema: { type: 'object', properties: {
                uploadTicket: { type: 'string' },
                data: { type: 'string', maxLength: 4 * Math.ceil(this.maxBytes / 3) },
                notificationRouteId: route,
            }, required: ['uploadTicket', 'data', 'notificationRouteId'], additionalProperties: false },
        }];
    }

    _requireRoute(routeId) {
        if (typeof routeId !== 'string' || !this.notifications.resolveRoute(routeId)) {
            throw new Error('A registered assistant route is required for a Workbench attachment.');
        }

        return routeId;
    }

    _signature(id, routeId) {
        return createHmac('sha256', this.signingKey).update(JSON.stringify(['attachment', id, routeId])).digest('hex');
    }

    _seal(value) {
        const nonce = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.ticketKey, nonce);
        const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);

        return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString('base64url');
    }

    _open(ticket) {
        if (typeof ticket !== 'string' || ticket.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(ticket)) {
            throw new Error('Invalid attachment upload capability.');
        }

        const bytes = Buffer.from(ticket, 'base64url');
        if (bytes.length <= 28) {
            throw new Error('Invalid attachment upload capability.');
        }

        try {
            const decipher = createDecipheriv('aes-256-gcm', this.ticketKey, bytes.subarray(0, 12));
            decipher.setAuthTag(bytes.subarray(12, 28));

            return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
        } catch (error) {
            throw new Error('Invalid attachment upload capability.', { cause: error });
        }
    }

    async prepare(args) {
        const { notificationRouteId, ...file } = args;
        const routeId = this._requireRoute(notificationRouteId);

        if (Object.keys(file).some((key) => !['name', 'mimeType', 'sizeBytes'].includes(key)) ||
            !WorkAttachmentService.mimeTypes.includes(file.mimeType) ||
            !Number.isInteger(file.sizeBytes) || file.sizeBytes < 1 || file.sizeBytes > WorkAttachmentService.maxBytes ||
            (file.name !== undefined && (typeof file.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/.test(file.name)))) {
            throw new Error('Invalid attachment name, MIME type or byte size.');
        }

        const result = (await this.upstream.callTool('work_attachment_prepare', file)).structuredContent;
        if (!result || !WorkAttachmentService.nativeID.test(result.attachmentId) ||
            result.mimeType !== file.mimeType || result.sizeBytes !== file.sizeBytes ||
            !Number.isFinite(Date.parse(result.expiresAt)) || Date.parse(result.expiresAt) <= Date.now() ||
            !Number.isFinite(Date.parse(result.claimExpiresAt))) {
            throw new Error('Fleet did not return a valid native attachment reservation.');
        }

        // The configured Fleet endpoint owns the upload. Never accept a caller-supplied URL.
        const advertised = new URL(result.uploadUrl);
        const token = advertised.searchParams.get('token');
        if (advertised.pathname !== this.uploadEndpoint.pathname || advertised.username || advertised.password ||
            advertised.hash || [...advertised.searchParams.keys()].length !== 1 ||
            !token || !/^[A-Za-z0-9_-]{24,128}$/.test(token)) {
            throw new Error('Fleet returned an invalid attachment upload capability.');
        }

        const attachmentId = result.attachmentId + '.' + this._signature(result.attachmentId, routeId);
        const uploadTicket = this._seal({ routeId, id: result.attachmentId, token,
            mimeType: file.mimeType, sizeBytes: file.sizeBytes, expiresAt: Date.parse(result.expiresAt) });

        return { attachmentId, uploadTicket, name: result.name, mimeType: file.mimeType,
            sizeBytes: file.sizeBytes, expiresAt: result.expiresAt, claimExpiresAt: result.claimExpiresAt };
    }

    async upload(args) {
        const routeId = this._requireRoute(args.notificationRouteId);

        if (Object.keys(args).some((key) => !['notificationRouteId', 'uploadTicket', 'data'].includes(key))) {
            throw new Error('Invalid attachment upload arguments.');
        }

        const ticket = this._open(args.uploadTicket);
        if (ticket.routeId !== routeId || ticket.expiresAt <= Date.now()) {
            throw new Error('Attachment upload capability is expired or belongs to another assistant.');
        }

        if (typeof args.data !== 'string' || args.data.length > 4 * Math.ceil(WorkAttachmentService.maxBytes / 3)) {
            throw new Error('Invalid attachment bytes.');
        }

        const bytes = Buffer.from(args.data, 'base64');
        if (bytes.length !== ticket.sizeBytes || bytes.toString('base64') !== args.data) {
            throw new Error('Attachment bytes do not match the prepared size or encoding.');
        }

        const url = new URL(this.uploadEndpoint);
        url.searchParams.set('token', ticket.token);

        // Native Fleet spends the capability on use and verifies MIME signatures.
        let response;
        try {
            response = await fetch(url, { method: 'POST', body: bytes,
                headers: { 'content-type': ticket.mimeType }, redirect: 'error',
                signal: AbortSignal.timeout(30_000) });
        } catch (error) {
            throw new Error('Native attachment upload could not be confirmed. Prepare a new upload.', { cause: error });
        }

        if (response.status !== 201) {
            await response.body?.cancel();
            throw new Error('Native attachment upload was refused (HTTP ' + response.status + '). Prepare a new upload.');
        }

        let result;
        try {
            result = await response.json();
        } catch (error) {
            throw new Error('Native attachment upload returned an invalid receipt.', { cause: error });
        }

        if (result.attachmentId !== ticket.id || result.sizeBytes !== bytes.length ||
            result.mimeType !== ticket.mimeType || result.status !== 'uploaded') {
            throw new Error('Native attachment upload could not be confirmed. Prepare a new upload.');
        }

        return { uploaded: true, sizeBytes: bytes.length, mimeType: ticket.mimeType };
    }

    resolveReferences(args, routeId) {
        if (!Array.isArray(args?.attachments) || !routeId) {
            return args;
        }

        const attachments = args.attachments.map((item) => {
            if (!item || typeof item !== 'object' || !Object.hasOwn(item, 'attachmentId')) {
                return item; // Native inline bytes are still validated by Fleet.
            }

            const match = typeof item.attachmentId === 'string' && item.attachmentId.match(WorkAttachmentService.reference);
            if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(this._signature(match[1], routeId)))) {
                throw new Error('Attachment reference is invalid or belongs to another assistant.');
            }

            return { ...item, attachmentId: match[1] };
        });

        return { ...args, attachments };
    }
}

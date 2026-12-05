import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { AssistantIdentity } from './AssistantIdentity.js';
import { WorkNotificationAttribution } from './WorkNotificationAttribution.js';

const version = 1;
const pairingReceiptTtlMs = 30 * 24 * 60 * 60_000;

export class NotificationStore {
    constructor(config) {
        this.directory = config.notificationStateDirectory ?? null;
        this.secret = config.notificationStorageKey ?? config.clientToken;
        this.file = this.directory ? path.join(this.directory, 'assistant-webhooks.enc.json') : null;
        this.key = createHmac('sha256', this.secret).update('awg-webhook-store-v1').digest();
        this.data = {
            version, cursor: '0', profiles: {
                default: { name: '預設助理', tokenHash: null, preference: 'unset', webhook: null, enabledAt: null },
            }, jobs: {}, jobScopes: {}, sharedScopes: [], handoffs: {}, workTurns: {}, pending: [], initialCursors: {}, pairingReceipts: {},
        };
        this.writer = Promise.resolve();
    }

    get active() {
        return this.directory !== null;
    }

    _seal(data) {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.key, iv);
        cipher.setAAD(Buffer.from('awg-webhooks-v1'));
        const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
        return JSON.stringify({
            version, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'),
            payload: ciphertext.toString('base64'),
        }) + '\n';
    }

    _unseal(content) {
        const envelope = JSON.parse(content);
        if (envelope.version !== version) {
            throw new Error('Unsupported webhook storage version.');
        }
        const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(envelope.iv, 'base64'));
        decipher.setAAD(Buffer.from('awg-webhooks-v1'));
        decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
        const data = JSON.parse(Buffer.concat([
            decipher.update(Buffer.from(envelope.payload, 'base64')), decipher.final(),
        ]).toString('utf8'));
        if (!data || data.version !== version || !data.profiles?.default ||
            !Array.isArray(data.pending) || typeof data.jobs !== 'object' ||
            !/^\d{1,15}$/.test(data.cursor)) {
            throw new Error('Webhook storage is invalid.');
        }
        data.jobScopes ??= {};
        data.sharedScopes ??= [];

        if (!Array.isArray(data.sharedScopes) || !data.sharedScopes.every((pair) =>
            Array.isArray(pair) && pair.length === 2 && pair.every((scope) =>
                typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope)) && pair[0] < pair[1])) {
            throw new Error('Worker connection sharing storage is invalid.');
        }

        data.handoffs ??= {};

        if (!data.workTurns) {
            data.workTurns = {};
            if (Object.keys(data.jobs).length > 0) {
                console.warn('Existing Job routes preserved; pre-upgrade turn attribution is unknown. Inspect any in-flight work.');
            }
        }

        return data;
    }

    async load() {
        if (!this.active) {
            return;
        }
        const status = await fs.lstat(this.directory);
        if (!status.isDirectory() || status.isSymbolicLink()) {
            throw new Error('Notification directory must be a private ordinary directory.');
        }
        try {
            const fileStatus = await fs.lstat(this.file);
            if (!fileStatus.isFile() || fileStatus.isSymbolicLink()) {
                throw new Error('Webhook storage is not a regular file.');
            }
            this.data = this._unseal(await fs.readFile(this.file, 'utf8'));
        } catch (error) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
        }
    }

    async _save(state) {
        if (!this.active) {
            throw new Error('Webhook notifications are not configured on this Gateway.');
        }

        const temporary = this.file + '.' + randomUUID() + '.tmp';
        await fs.writeFile(temporary, this._seal(state), { flag: 'wx', mode: 0o600 });
        try {
            await fs.rename(temporary, this.file);
        } finally {
            await fs.rm(temporary, { force: true });
        }
    }

    async change(updater) {
        const operation = this.writer.then(async () => {
            const nextState = structuredClone(this.data);
            const result = await updater(nextState);
            await this._save(nextState);
            this.data = nextState;
            return result;
        });
        this.writer = operation.catch(() => {});
        return operation;
    }

    profileFor(id) {
        return this.data.profiles[id] ?? null;
    }

    async setPreference(id, preference) {
        if (!['off', 'unset', 'pending'].includes(preference)) {
            throw new Error('Invalid notification preference.');
        }
        await this.change((state) => {
            if (!state.profiles[id]) {
                throw new Error('Unknown assistant identity.');
            }
            state.profiles[id].preference = preference;
            state.profiles[id].webhook = null;
            state.profiles[id].enabledAt = null;
            state.pending = state.pending.filter((item) => item.profileId !== id);
        });
    }

    async configure(id, settings) {
        await this.change((state) => {
            const profile = state.profiles[id];
            if (!profile) {
                throw new Error('Unknown assistant identity.');
            }
            profile.name = settings.name;
            profile.webhook = settings.webhook;
            profile.preference = 'on';
            profile.enabledAt = new Date().toISOString();
        });
    }

    _routeHash(routeId) {
        if (typeof routeId !== 'string' || !/^[a-f0-9]{64}$/.test(routeId)) {
            throw new Error('Notification route identifier is invalid.');
        }
        return createHmac('sha256', this.secret).update('notification-route:' + routeId).digest('hex');
    }

    _findRoute(state, routeId) {
        const hashed = this._routeHash(routeId);

        for (const [id, profile] of Object.entries(state.profiles)) {
            if (typeof profile.routeHash === 'string' &&
                profile.routeHash.length === hashed.length &&
                timingSafeEqual(Buffer.from(profile.routeHash), Buffer.from(hashed))) {
                return id;
            }
        }

        return null;
    }

    resolveRoute(routeId) {
        const id = this._findRoute(this.data, routeId);
        if (!id) {
            throw new Error('Notification route is unknown. Pair the webhook again.');
        }

        return id;
    }

    assistantRoute(connectionId, identity) {
        const key = AssistantIdentity.scopedKey(connectionId, identity);

        return createHmac('sha256', this.secret).update('notification-assistant:' + key).digest('hex');
    }

    assistantStatus(connectionId, identity) {
        const routeId = this.assistantRoute(connectionId, identity);
        const id = this._findRoute(this.data, routeId);
        const profile = id && this.profileFor(id);

        if (!profile) {
            return { registered: false, enabled: false };
        }

        return { registered: true, enabled: profile.preference === 'on' && !!profile.webhook,
            notificationRouteId: routeId };
    }

    _connectionScope(connectionId) {
        if (typeof connectionId !== 'string' || !/^[a-f0-9]{64}$/.test(connectionId)) {
            throw new Error('Invalid authorized Worker connection.');
        }

        return createHmac('sha256', this.secret).update('notification-scope:' + connectionId).digest('hex');
    }

    sharingScopes(connectionId, sharedConnections) {
        if (sharedConnections === undefined) {
            return undefined;
        }

        if (!Array.isArray(sharedConnections) || sharedConnections.length > 64 ||
            new Set(sharedConnections).size !== sharedConnections.length ||
            sharedConnections.includes(connectionId)) {
            throw new Error('Select distinct existing Worker connections for sharing.');
        }

        return sharedConnections.map((connection) => this._connectionScope(connection));
    }

    permitsScope(requestScope, jobScope) {
        if (!requestScope || !jobScope) {
            return false;
        }

        return requestScope === jobScope || this.data.sharedScopes.some((pair) =>
            pair.includes(requestScope) && pair.includes(jobScope));
    }

    _replaceSharing(state, scope, sharedScopes) {
        if (sharedScopes === undefined) {
            return;
        }

        state.sharedScopes = state.sharedScopes.filter((pair) => !pair.includes(scope));

        for (const peer of sharedScopes) {
            state.sharedScopes.push([scope, peer].sort());
        }
    }

    _assignAssistantScope(state, id, scope) {
        const profile = state.profiles[id];
        if (profile.scope && profile.scope !== scope) {
            throw new Error('Assistant connection scope does not match.');
        }

        profile.scope = scope;

        for (const [jobId, profileId] of Object.entries(state.jobs)) {
            if (profileId === id && !state.jobScopes[jobId]) {
                state.jobScopes[jobId] = scope;
            }
        }
    }

    async recoverAssistantScope(connectionId, identity) {
        const routeId = this.assistantRoute(connectionId, identity);
        const id = this._findRoute(this.data, routeId);
        const scope = this._connectionScope(connectionId);

        if (id && !this.profileFor(id).scope) {
            await this.change((state) => this._assignAssistantScope(state, id, scope));
        }

        return this.assistantStatus(connectionId, identity);
    }

    async configureAssistant(connectionId, identity, webhook, sharedScopes) {
        const routeId = this.assistantRoute(connectionId, identity);

        await this.change((state) => {
            const id = this._findRoute(state, routeId) ?? randomUUID();
            const profile = this._profile(routeId, { name: '助理', webhook });
            profile.manual = webhook === null;
            profile.scope = state.profiles[id]?.scope;
            state.profiles[id] = profile;

            const scope = this._connectionScope(connectionId);
            this._assignAssistantScope(state, id, scope);
            this._replaceSharing(state, scope, sharedScopes);
        });

        return this.assistantStatus(connectionId, identity);
    }

    _profile(routeId, settings) {
        return {
            name: settings.name,
            routeHash: this._routeHash(routeId),
            tokenHash: null,
            preference: settings.webhook ? 'on' : 'off',
            webhook: settings.webhook ?? null,
            enabledAt: settings.webhook ? (settings.enabledAt ?? new Date().toISOString()) : null,
        };
    }

    _receiptHash(setupId) {
        if (typeof setupId !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(setupId)) {
            throw new Error('Invalid notification pairing identifier.');
        }

        return createHmac('sha256', this.secret).update('notification-receipt:' + setupId).digest('hex');
    }

    pairingReceipt(setupId) {
        const receipt = this.data.pairingReceipts?.[this._receiptHash(setupId)];

        if (!receipt || receipt.expiresAt <= Date.now()) {
            return null;
        }

        return { notificationRouteId: receipt.notificationRouteId, ...(receipt.jobId ? { jobId: receipt.jobId } : {}) };
    }

    _savePairingReceipt(state, settings, routeId) {
        const now = Date.now();
        state.pairingReceipts ??= {};

        for (const [hash, receipt] of Object.entries(state.pairingReceipts)) {
            if (receipt.expiresAt <= now) {
                delete state.pairingReceipts[hash];
            }
        }

        if (settings.setupId === undefined) {
            return;
        }

        const hash = this._receiptHash(settings.setupId);
        if (state.pairingReceipts[hash]) {
            throw new Error('Notification pairing already completed.');
        }
        if (Object.keys(state.pairingReceipts).length >= 5000) {
            throw new Error('Notification pairing receipt capacity reached.');
        }

        state.pairingReceipts[hash] = {
            notificationRouteId: routeId, jobId: settings.jobId ?? null, expiresAt: now + pairingReceiptTtlMs,
        };
    }

    async createRoute(settings) {
        const routeId = randomBytes(32).toString('hex');
        const profileId = randomUUID();
        await this.change((state) => {
            state.profiles[profileId] = this._profile(routeId, settings);

            this._savePairingReceipt(state, settings, routeId);

            if (settings.jobId) {
                if (state.jobs[settings.jobId]) {
                    throw new Error('The job is already associated with a different assistant.');
                }
                state.jobs[settings.jobId] = profileId;
                state.workTurns[settings.jobId] = settings.turnPhase;

                if (settings.baselineCursor !== undefined) {
                    state.initialCursors ??= {};
                    state.initialCursors[settings.jobId] = settings.baselineCursor;
                }
                if (settings.initial) {
                    state.pending.push({ ...settings.initial, profileId });
                }
            }
        });

        return routeId;
    }

    async declineRoute(routeId) {
        if (routeId === undefined) {
            return this.createRoute({ name: '助理', webhook: null });
        }

        const id = this.resolveRoute(routeId);
        await this.setPreference(id, 'off');
        return routeId;
    }

    async trackJob(id, jobId) {
        if (!/^[0-9a-z]{6,32}$/.test(jobId)) {
            throw new Error('Invalid worker job reference.');
        }

        await this.change((state) => {
            if (!state.profiles[id]) {
                throw new Error('Unknown assistant.');
            }
            if (state.jobs[jobId] && state.jobs[jobId] !== id) {
                throw new Error('The job is already associated with a different assistant.');
            }

            if (!state.jobs[jobId]) {
                state.workTurns[jobId] = WorkNotificationAttribution.Phase.Active;
            }
            state.jobs[jobId] = id;

            const scope = state.profiles[id].scope;
            if (scope) {
                state.jobScopes[jobId] = scope;
            }
        });
    }

    async beginHandoff(jobId, profileId, fingerprint) {
        await this.change((state) => {
            state.handoffs[jobId] = { profileId, fingerprint, events: [] };
        });
    }

    _stageNotifications(state, items) {
        const seen = new Set(state.pending.map((item) => item.id));

        for (const item of items) {
            if (!seen.has(item.id)) {
                state.pending.push(item);
                seen.add(item.id);
            }
        }

        if (state.pending.length > 5000) {
            throw new Error('Notification backlog limit reached; delivery must recover first.');
        }
    }

    async finishHandoff(jobId, profileId, items, turnChanges) {
        await this.change((state) => {
            state.jobs[jobId] = profileId;
            Object.assign(state.workTurns, turnChanges);
            this._stageNotifications(state, items);
            delete state.handoffs[jobId];
        });
    }

    async stageEvents(items, cursor, deferred, turnChanges) {
        if (!/^\d{1,15}$/.test(cursor)) {
            throw new Error('Invalid worker feed position.');
        }

        await this.change((state) => {
            this._stageNotifications(state, items);
            Object.assign(state.workTurns, turnChanges);

            for (const event of deferred) {
                const handoff = state.handoffs[event.jobId];
                handoff.events.push(event);
                if (handoff.events.length > 5000) {
                    throw new Error('Continuation event backlog limit reached; confirm the uncertain request.');
                }
            }

            state.cursor = cursor;
        });
    }

    async removeDelivered(id) {
        await this.change((state) => {
            state.pending = state.pending.filter((item) => item.id !== id);
        });
    }
}

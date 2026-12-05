import { createHash } from 'node:crypto';

/** Authorize a continuation independently of its recipient and transfer notifications only at a proven turn boundary. */
export class JobContinuationService {
    static jobIDPattern = /^[0-9a-z]{6,32}$/;
    static requestIDPattern = /^[A-Za-z0-9._:-]{1,128}$/;

    // Fleet exposes these stable pre-send error codes in its MCP text result, not a structured error code.
    static refusedCodes = new Set([
        'invalid_argument', 'not_found', 'insufficient_scope', 'job_state_conflict',
        'request_id_conflict', 'workspace_root_busy', 't3_unauthorized',
    ]);

    constructor(notifications, upstream) {
        this.notifications = notifications;
        this.store = notifications.store;
        this.upstream = upstream;
    }

    static fingerprint(args) {
        const canonical = JSON.stringify(args, (_key, value) =>
            value && typeof value === 'object' && !Array.isArray(value)
                ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value);

        return createHash('sha256').update(canonical).digest('hex');
    }

    static isRefused(result) {
        const text = result.content?.[0]?.text;
        const code = typeof text === 'string' ? text.split(':', 1)[0] : '';

        return JobContinuationService.refusedCodes.has(code);
    }

    static isTurnStart(event) {
        return (event.type === 'state_changed' && event.fromState === 'idle' &&
            event.toState === 'running' && event.reason === 'followup') ||
            (event.type === 'followup_sent' && event.reason === 'started');
    }

    async _requireIdle(jobId) {
        const job = (await this.upstream.callTool('work_status', { jobId })).structuredContent;

        if (job?.jobId !== jobId || job.state !== 'idle' || job.waitingOnDelegatedWork === true) {
            throw new Error('Cross-assistant continuation requires an idle Job with no delegated work. Wait for the current round; do not create a new Job.');
        }
    }

    _authorize(profileId, jobId) {
        const current = this.store.data.jobs[jobId];
        const scope = this.store.data.jobScopes[jobId];

        if (profileId === null) {
            if (scope) {
                throw new Error('Use your own locally registered assistant identity for this Job.');
            }

            return false;
        }

        const allowed = this.store.permitsScope(this.store.profileFor(profileId).scope, scope);

        if (current === profileId && (!scope || allowed)) {
            return false;
        }

        if (!current || !allowed) {
            throw new Error('This Job is not in the verified assistant connection scope or an explicitly owner-shared connection. For existing registered assistants, check the original assistant notification status to recover its scope. Do not start another Job.');
        }

        return true;
    }

    async _prepare(jobId, profileId, fingerprint) {
        await this._requireIdle(jobId);
        await this.notifications.stageFeed();
        await this._requireIdle(jobId);

        // The feed cursor is durable before the first send. Subsequent events for this Job are held until the result is known.
        await this.store.beginHandoff(jobId, profileId, fingerprint);
    }

    async _complete(jobId, profileId, result, recovering) {
        if (result.isError === true) {
            if (!recovering && JobContinuationService.isRefused(result)) {
                await this.notifications.finishHandoff(jobId);
            }

            return result;
        }

        const outcome = result.structuredContent;
        if (outcome?.job?.jobId !== jobId || typeof outcome.replayed !== 'boolean') {
            throw new Error('Continuation outcome is unknown. Inspect the original Job and retry only with the same requestId and arguments.');
        }

        if (outcome.replayed && !recovering) {
            // A replay of a previously delivered request is not a new turn and cannot transfer notifications.
            await this.notifications.finishHandoff(jobId);

            return result;
        }

        if (outcome.delivery !== 'started') {
            throw new Error('The instruction may have joined another turn. Notification attribution is unconfirmed; inspect the original Job, do not create another Job or resend with a new requestId.');
        }

        await this.notifications.stageFeed();
        const handoff = this.store.data.handoffs[jobId];
        const markers = handoff.events.filter(JobContinuationService.isTurnStart);

        if (markers.length !== 1) {
            throw new Error('The continuation turn boundary is unconfirmed. Inspect the original Job and retry only with the same requestId and arguments.');
        }

        await this.notifications.finishHandoff(jobId, profileId, markers[0].cursor);

        return result;
    }

    async run(routeId, args, send) {
        const jobId = args?.jobId;
        const profileId = this.notifications.resolveRoute(routeId);

        if (typeof jobId !== 'string' || !JobContinuationService.jobIDPattern.test(jobId)) {
            if (profileId === null) {
                return this.notifications.describeBinding(await send(args));
            }

            throw new Error('A valid existing Job ID is required for continuation.');
        }

        const cross = this._authorize(profileId, jobId);
        const pending = this.store.data.handoffs[jobId];

        if (!cross && !pending) {
            return this.notifications.describeBinding(await send(args), routeId);
        }

        if (typeof args.requestId !== 'string' || !JobContinuationService.requestIDPattern.test(args.requestId) ||
            typeof args.message !== 'string' || !args.message.trim()) {
            throw new Error('A valid message and requestId are required for cross-assistant continuation.');
        }

        if (Array.isArray(args.attachments) && args.attachments.length > 0) {
            throw new Error('Cross-assistant continuation with attachments cannot identify a separate Fleet turn. Continue with text, or use the current assistant for attachments. Do not create another Job.');
        }

        const fingerprint = JobContinuationService.fingerprint(args);

        if (pending) {
            if (pending.profileId !== profileId || pending.fingerprint !== fingerprint) {
                throw new Error('An earlier continuation is unconfirmed. Inspect the original Job and retry it using the same assistant and requestId; do not start another Job.');
            }
        } else {
            await this._prepare(jobId, profileId, fingerprint);
        }

        const result = await this._complete(jobId, profileId, await send(args), !!pending);

        return this.notifications.describeBinding(result, routeId);
    }
}

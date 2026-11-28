import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { UpstreamMCPClient } from './UpstreamMCPClient.js';
import { WorkspaceService } from './WorkspaceService.js';
import { TaskDispatchService } from './TaskDispatchService.js';
import { WorkspaceProvisionService } from './WorkspaceProvisionService.js';
import { DeliveryService } from './DeliveryService.js';
import { JobNotificationService } from './JobNotificationService.js';
import { AssistantIdentity } from './AssistantIdentity.js';
import { WebhookError } from './WebhookSender.js';

export class WorkerGateway {
    constructor(config, services = {}) {
        this.config = config;
        this.upstream = new UpstreamMCPClient(config.upstreamURL, config.upstreamToken, {
            defaultModelSelection: config.defaultModelSelection,
            defaultHost: config.provisionHost,
        });
        this.workspaces = new WorkspaceService(config.workspaceRoot);
        this.taskDispatch = new TaskDispatchService(this.upstream, config.generalProject);
        this.provision = new WorkspaceProvisionService(config, this.workspaces, this.upstream, services.projectAdapter);
        this.deliveries = new DeliveryService(config, this.upstream, { openFolder: services.openFolder });
        this.notifications = new JobNotificationService(config, this.upstream, { sender: services.webhookSender });
        this.server = createServer((request, response) => {
            this._handleRequest(request, response).catch((error) => {
                console.error('Worker Gateway request failed:', error.message);
                if (!response.headersSent) {
                    this._sendJSON(response, 502, { error: 'Gateway operation failed' });
                } else {
                    response.destroy(error);
                }
            });
        });
    }

    _sendJSON(response, status, body) {
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify(body));
    }

    _isAuthorized(request) {
        const provided = request.headers.authorization;
        const expected = 'Bearer ' + this.config.clientToken;
        if (typeof provided !== 'string' ||
            Buffer.byteLength(provided) !== Buffer.byteLength(expected)) {
            return false;
        }
        return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
    }

    async _readJSON(request, limit = 1_048_576) {
        const chunks = [];
        let size = 0;
        for await (const chunk of request) {
            size += chunk.length;
            if (size > limit) {
                throw new Error('Request exceeds maximum payload size');
            }
            chunks.push(chunk);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }

    async _readPayload(request) {
        const payload = await this._readJSON(request);
        if (Array.isArray(payload) || payload === null || typeof payload !== 'object' || payload.jsonrpc !== '2.0') {
            throw new Error('Expected one JSON-RPC 2.0 request');
        }

        return payload;
    }

    _routeFromArguments(args) {
        if (!args || typeof args !== 'object' || Array.isArray(args) ||
            !Object.prototype.hasOwnProperty.call(args, 'notificationRouteId')) {
            return { notificationRouteId: undefined, cleaned: args };
        }

        const notificationRouteId = args.notificationRouteId;
        this.notifications.resolveRoute(notificationRouteId);
        const { notificationRouteId: _omitted, ...cleaned } = args;
        return { notificationRouteId, cleaned };
    }

    _extensionTools() {
        return [
            ...this.taskDispatch.getTools(),
            this.provision.getTool(),
            this.deliveries.getTool(),
            this.deliveries.getOpenTool(),
            ...this.notifications.getTools(),
            {
                name: 'worker_workspace_plan',
                description: 'Inspect an approved local workspace slug without modifying files. It does not create a T3 Project.',
                inputSchema: {
                    type: 'object',
                    properties: { name: { type: 'string', description: 'Lowercase workspace slug' } },
                    required: ['name'],
                    additionalProperties: false,
                },
            },
            {
                name: 'worker_workspace_prepare',
                description: 'Create or reuse a folder under the operator-approved root. Does not register a T3 Project or start a Fleet job.',
                inputSchema: {
                    type: 'object',
                    properties: { name: { type: 'string', description: 'Lowercase workspace slug' } },
                    required: ['name'],
                    additionalProperties: false,
                },
            },
        ];
    }

    _toolResult(id, value, isError = false) {
        return {
            jsonrpc: '2.0',
            id,
            result: {
                content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
                isError,
            },
        };
    }

    _extensionResult(id, result) {
        return { jsonrpc: '2.0', id, result };
    }

    async _handleExtension(payload) {
        const { name, arguments: args } = payload.params;
        try {
            if (this.taskDispatch.handles(name)) {
                const route = name === 'worker_task_start'
                    ? this._routeFromArguments(args)
                    : { notificationRouteId: undefined, cleaned: args };
                const result = await this.taskDispatch.run(name, route.cleaned);
                const recorded = name === 'worker_task_start'
                    ? await this.notifications.recordDispatch(route.notificationRouteId, result) : result;

                return this._extensionResult(payload.id, recorded);
            }
            if (['worker_notification_status', 'worker_notification_setup',
                'worker_notification_pairing_status', 'worker_notification_decline'].includes(name)) {
                if (!args || typeof args !== 'object' || Array.isArray(args)) {
                    throw new Error('Notification tool arguments must be an object.');
                }
                const expected = name === 'worker_notification_setup' ? ['notificationSetupToken'] :
                    name === 'worker_notification_pairing_status' ? ['setupId'] : ['notificationRouteId'];
                if (Object.keys(args).some((key) => !expected.includes(key)) ||
                    (name === 'worker_notification_pairing_status' && typeof args.setupId !== 'string')) {
                    throw new Error('Unsupported notification tool arguments.');
                }
                const value = name === 'worker_notification_status'
                    ? this.notifications.status(args.notificationRouteId)
                    : name === 'worker_notification_setup'
                        ? this.notifications.setup(this.server.address().port, args.notificationSetupToken)
                        : name === 'worker_notification_pairing_status'
                            ? this.notifications.pairingStatus(args.setupId)
                            : await this.notifications.decline(args.notificationRouteId);
                return this._extensionResult(payload.id, {
                    content: [{ type: 'text', text: JSON.stringify(value) }],
                    structuredContent: value, isError: false,
                });
            }
            if (name === 'worker_delivery_link' || name === 'worker_delivery_open') {
                const value = name === 'worker_delivery_open'
                    ? await this.deliveries.openFor(args)
                    : await this.deliveries.linkFor(args, this.server.address().port);
                return this._extensionResult(payload.id, {
                    content: [{ type: 'text', text: JSON.stringify(value) }],
                    structuredContent: value,
                    isError: false,
                });
            }
            if (name === 'worker_workspace_ensure') {
                const value = await this.provision.ensure(args);
                return this._extensionResult(payload.id, {
                    content: [{ type: 'text', text: JSON.stringify(value) }],
                    structuredContent: value,
                    isError: false,
                });
            }
            if (!args || typeof args !== 'object' || Array.isArray(args) ||
                Object.keys(args).length !== 1 || typeof args.name !== 'string') {
                throw new Error('Expected exactly one name argument');
            }

            const value = name === 'worker_workspace_plan'
                ? await this.workspaces.plan(args.name)
                : await this.workspaces.prepare(args.name);
            return this._toolResult(payload.id, value);
        } catch (error) {
            return this._toolResult(payload.id, error.message, true);
        }
    }

    async _forwardContinuation(payload, protocolVersion, args) {
        try {
            const response = await this.upstream.forward({
                ...payload, params: { ...payload.params, arguments: args },
            }, protocolVersion);

            if (response.status !== 200 || !response.contentType.includes('application/json')) {
                throw new Error('Invalid continuation response.');
            }

            const message = JSON.parse(response.body);
            if (message.error || !Array.isArray(message.result?.content)) {
                throw new Error('Invalid continuation result.');
            }

            return message.result;
        } catch (error) {
            console.warn('Worker continuation could not be confirmed (errorType=' + error.name + ')');
            throw new Error('Worker continuation outcome is unknown. Inspect the original Job; retry only with the same requestId and arguments.');
        }
    }

    async _handleMCP(payload, protocolVersion) {
        const extensionNames = new Set(this._extensionTools().map((tool) => tool.name));
        if (payload.method === 'tools/call' && extensionNames.has(payload.params?.name)) {
            const result = await this._handleExtension(payload);
            return { status: 200, body: JSON.stringify(result), contentType: 'application/json' };
        }

        const directStart = payload.method === 'tools/call' && payload.params?.name === 'work_start';
        const directContinue = payload.method === 'tools/call' && payload.params?.name === 'work_continue';
        let route;
        try {
            route = directStart || directContinue
                ? this._routeFromArguments(payload.params.arguments)
                : { notificationRouteId: undefined, cleaned: null };

            if (directContinue) {
                const result = await this.notifications.continueWork(route.notificationRouteId, route.cleaned,
                    (args) => this._forwardContinuation(payload, protocolVersion, args));

                return { status: 200, body: JSON.stringify(this._extensionResult(payload.id, result)),
                    contentType: 'application/json' };
            }
        } catch (error) {
            return {
                status: 200,
                body: JSON.stringify(this._toolResult(payload.id, error.message, true)),
                contentType: 'application/json',
            };
        }
        const forwarded = directStart && route.notificationRouteId
            ? { ...payload, params: { ...payload.params, arguments: route.cleaned } }
            : payload;
        const upstreamResponse = await this.upstream.forward(forwarded, protocolVersion);
        if (directStart && upstreamResponse.status === 200 &&
            upstreamResponse.contentType.includes('application/json')) {
            const message = JSON.parse(upstreamResponse.body);
            if (message.result && message.result.isError !== true && !message.error) {
                message.result = await this.notifications.recordDispatch(route.notificationRouteId, message.result);

                return { ...upstreamResponse, body: JSON.stringify(message) };
            }
        }

        if (payload.method === 'initialize' && upstreamResponse.status === 200 &&
            upstreamResponse.contentType.includes('application/json')) {
            const message = JSON.parse(upstreamResponse.body);
            if (message.result && typeof message.result === 'object') {
                const guide = 'Follow the installed Session Router Skill for intent routing: first identify existing jobs, distinguish follow-ups from independent new work, and select a suitable authorized workspace. The gateway offers fleet_status, work_list, work_start, work_continue and optional worker_task_plan / worker_task_start helpers. If no suitable workspace exists, use worker_workspace_ensure only when the operator has enabled safe T3 provisioning; it returns a Fleet target and optional modelSelection when dispatchReady is true. A shortcut does not replace the Session Router routing policy. If no authorized workspace is available, report the missing capability instead of silently using an unrelated Pilot project.';
                message.result.instructions = [
                    message.result.instructions,
                    guide,
                    'User-facing delivery rule: hide job IDs, branches, worktrees and commit details unless asked. Workers should commit verified meaningful milestones automatically. Notifications are NOT linked to the shared MCP bearer. Studio authorizes each assistant’s native webhook receiver locally before dispatch. Studio resolves the supplied assistant identity to the private route. Assistants in the same verified connection scope may continue an idle original Job with their own identity; Gateway stages earlier events and transfers only the newly confirmed turn notification route. Never replace a blocked continuation with work_start or a new Job. Direct Gateway connections and existing shared connections use verified private routing capabilities only, never an inferred identity from a common key. Follow the installed Session Router Skill and actual tool catalog. Verify notificationBound on each start and continuation before promising callbacks. To deliver results on the local Worker PC, prefer worker_delivery_open to open Explorer directly and return the actual folderPath (no URL). The fallback worker_delivery_link also supplies folderPath and only provides a localhost link as an optional click action. The job state may be running even if files exist; do not claim completion without verified output.',
                ].filter(Boolean).join('\n\n');
                return { status: 200, body: JSON.stringify(message), contentType: 'application/json' };
            }
        }

        if (payload.method !== 'tools/list' || upstreamResponse.status !== 200) {
            return upstreamResponse;
        }
        if (!upstreamResponse.contentType.includes('application/json')) {
            throw new Error('Upstream tools/list must return a JSON response');
        }
        const message = JSON.parse(upstreamResponse.body);
        if (!Array.isArray(message.result?.tools)) {
            return upstreamResponse;
        }
        // This is Gateway-only routing metadata; the original Fleet never sees it.
        const workStartTool = message.result.tools.find((tool) => tool.name === 'work_start');

        if (workStartTool?.outputSchema?.properties) {
            workStartTool.outputSchema.properties.notificationSetupToken = {
                type: 'string', pattern: '^[a-f0-9]{64}$',
                description: 'Private short-lived capability returned only for a new unrouted Job.',
            };
        }

        for (const name of ['work_start', 'work_continue']) {
            const tool = message.result.tools.find((candidate) => candidate.name === name);
            if (tool?.inputSchema?.properties) {
                tool.inputSchema.properties.notificationRouteId = {
                    type: 'string', pattern: '^[a-f0-9]{64}
                tool.outputSchema.properties.notificationBound = {
                    type: 'boolean', description: 'Whether this response has a confirmed enabled notification route for the requesting assistant. A replay is not a new turn.',
                };
            }
        }

        const occupiedNames = new Set(message.result.tools.map((tool) => tool.name));
        for (const extension of this._extensionTools()) {
            if (occupiedNames.has(extension.name)) {
                throw new Error(`Upstream tool name collides with extension: ${extension.name}`);
            }
        }
        if (!message.result.nextCursor) {
            message.result.tools.push(...this._extensionTools());
        }

        return { status: 200, body: JSON.stringify(message), contentType: 'application/json' };
    }

    async _openDeliveryLink(request, response, pathname) {
        const port = this.server.address().port;
        const host = '127.0.0.1:' + port;
        const remote = request.socket.remoteAddress;
        if (request.headers.host !== host ||
            !['127.0.0.1', '::ffff:127.0.0.1'].includes(remote) ||
            request.headers.origin) {
            this._sendJSON(response, 403, { error: 'This link can only be opened locally.' });
            return;
        }

        response.setHeader('referrer-policy', 'no-referrer');
        response.setHeader('content-security-policy', "default-src 'none'; sandbox");
        response.setHeader('x-content-type-options', 'nosniff');
        try {
            await this.deliveries.openTicket(pathname.slice('/open-delivery/'.length));
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
            response.end('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>成果資料夾</title><p>已在這台電腦開啟成果資料夾，可以關閉此頁。</p></html>');
        } catch {
            this._sendJSON(response, 410, { error: 'This link is unavailable. Ask the assistant for a new folder link.' });
        }
    }

    async _handleNotificationPage(request, response, pathname) {
        const expectedHost = '127.0.0.1:' + this.server.address().port;
        const origin = 'http://' + expectedHost;
        const remote = request.socket.remoteAddress;
        if (request.headers.host !== expectedHost ||
            !['127.0.0.1', '::ffff:127.0.0.1'].includes(remote) ||
            (request.method === 'POST' && request.headers.origin !== origin)) {
            this._sendJSON(response, 403, { error: 'Notification setup is available only on this computer.' });
            return;
        }

        response.setHeader('cache-control', 'no-store');
        response.setHeader('referrer-policy', 'same-origin');
        response.setHeader('x-frame-options', 'DENY');
        response.setHeader('x-content-type-options', 'nosniff');
        response.setHeader('content-security-policy',
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
        const nonce = pathname.slice('/notifications/setup/'.length);
        try {
            let page;
            if (request.method === 'GET') {
                page = this.notifications.renderSetup(nonce);
            } else if (request.method === 'POST') {
                if (!String(request.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
                    throw new Error('Expected a form submission.');
                }
                let size = 0;
                const parts = [];
                for await (const part of request) {
                    size += part.length;
                    if (size > 8192) {
                        throw new Error('Notification settings exceed the supported form size.');
                    }
                    parts.push(part);
                }
                page = await this.notifications.submitSetup(nonce,
                    new URLSearchParams(Buffer.concat(parts).toString('utf8')));
            } else {
                response.writeHead(405, { allow: 'GET, POST' });
                response.end();
                return;
            }
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            response.end(page);
        } catch (error) {
            response.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
            response.end(this.notifications.renderSetupFailure(nonce, error));
        }
    }

    async _handleAssistantNotification(request, response, suffix) {
        const host = '127.0.0.1:' + this.server.address().port;

        if (request.headers.host !== host || request.headers.origin ||
            !['127.0.0.1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)) {
            this._sendJSON(response, 403, { error: 'Assistant notifications can only be configured locally by Studio.' });
            return;
        }

        const parts = suffix.split('/');
        let identity;

        try {
            if (parts.length !== 2 || !/^[a-f0-9]{64}$/.test(parts[0])) {
                throw new Error('Invalid authorized Worker connection.');
            }

            identity = AssistantIdentity.fromPath(parts[1]);
        } catch (error) {
            console.warn('Invalid local assistant identity: ' + error.name);
            this._sendJSON(response, 400, { error: 'Invalid assistant identity.' });
            return;
        }

        const connectionId = parts[0];

        if (request.method === 'GET') {
            this._sendJSON(response, 200, await this.notifications.assistantStatus(connectionId, identity));
            return;
        }
        if (request.method !== 'PUT') {
            response.setHeader('allow', 'GET, PUT');
            this._sendJSON(response, 405, { error: 'Method not allowed' });
            return;
        }

        try {
            if (!String(request.headers['content-type'] ?? '').startsWith('application/json')) {
                throw new WebhookError('請提供 JSON 通知設定。');
            }

            const settings = await this._readJSON(request, 8192);

            if (!settings || typeof settings !== 'object' || Object.keys(settings).length !== 1 ||
                !Object.hasOwn(settings, 'webhook')) {
                throw new WebhookError('請提供助理的通知接收端設定。');
            }

            const result = await this.notifications.configureAssistant(connectionId, identity, settings.webhook);

            this._sendJSON(response, 200, result);
        } catch (error) {
            const message = WebhookError.messageFor(error);
            console.warn('Assistant notification configuration failed: ' + message);
            this._sendJSON(response, 400, { error: message });
        }
    }

    async _handleRequest(request, response) {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        if (pathname.startsWith('/notifications/setup/')) {
            await this._handleNotificationPage(request, response, pathname);
            return;
        }
        if (request.method === 'GET' && pathname.startsWith('/open-delivery/')) {
            await this._openDeliveryLink(request, response, pathname);
            return;
        }

        if (!this._isAuthorized(request)) {
            response.setHeader('www-authenticate', 'Bearer');
            this._sendJSON(response, 401, { error: 'Authentication required' });
            return;
        }

        if (pathname.startsWith('/notifications/assistants/')) {
            await this._handleAssistantNotification(request, response, pathname.slice('/notifications/assistants/'.length));
            return;
        }

        if (pathname === '/healthz' && request.method === 'GET') {
            this._sendJSON(response, 200, { healthy: true, upstreamChecked: false });
            return;
        }
        if (pathname !== '/mcp') {
            this._sendJSON(response, 404, { error: 'Not found' });
            return;
        }
        if (request.method !== 'POST') {
            response.setHeader('allow', 'POST');
            this._sendJSON(response, 405, { error: 'Method not allowed' });
            return;
        }

        let payload;
        try {
            payload = await this._readPayload(request);
        } catch (error) {
            this._sendJSON(response, 400, { error: error.message });
            return;
        }
        const result = await this._handleMCP(payload, request.headers['mcp-protocol-version']);
        response.writeHead(result.status, {
            'content-type': result.contentType,
            'cache-control': 'no-store',
        });
        response.end(result.body);
    }

    async listen() {
        await this.notifications.initialize();
        await new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(this.config.listenPort, this.config.listenHost, resolve);
        });

        this.notifications.start();
        return this.server.address();
    }

    async close() {
        this.notifications.close();
        await new Promise((resolve, reject) => this.server.close((error) => error ? reject(error) : resolve()));
    }
}
,
                    description: 'Private verified route; Gateway strips this before calling Fleet.',
                };
            }

            if (tool) {
                tool.description += name === 'work_continue'
                    ? ' Continue the original Job even if another assistant in the same verified connection created it. Cross-assistant handoff requires idle with no delegated work. Never create a new Job as a fallback. Verify notificationBound for this requester.'
                    : ' Verify notificationBound before promising callbacks. Follow the Session Router Skill and the actual notification tools exposed by your connection.';
            }

            if (tool?.outputSchema?.properties) {
                tool.outputSchema.properties.notificationBound = {
                    type: 'boolean', description: 'Whether this Job actually has an enabled notification route. False means no automatic completion callback.',
                };
            }
        }

        const occupiedNames = new Set(message.result.tools.map((tool) => tool.name));
        for (const extension of this._extensionTools()) {
            if (occupiedNames.has(extension.name)) {
                throw new Error(`Upstream tool name collides with extension: ${extension.name}`);
            }
        }
        if (!message.result.nextCursor) {
            message.result.tools.push(...this._extensionTools());
        }

        return { status: 200, body: JSON.stringify(message), contentType: 'application/json' };
    }

    async _openDeliveryLink(request, response, pathname) {
        const port = this.server.address().port;
        const host = '127.0.0.1:' + port;
        const remote = request.socket.remoteAddress;
        if (request.headers.host !== host ||
            !['127.0.0.1', '::ffff:127.0.0.1'].includes(remote) ||
            request.headers.origin) {
            this._sendJSON(response, 403, { error: 'This link can only be opened locally.' });
            return;
        }

        response.setHeader('referrer-policy', 'no-referrer');
        response.setHeader('content-security-policy', "default-src 'none'; sandbox");
        response.setHeader('x-content-type-options', 'nosniff');
        try {
            await this.deliveries.openTicket(pathname.slice('/open-delivery/'.length));
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
            response.end('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>成果資料夾</title><p>已在這台電腦開啟成果資料夾，可以關閉此頁。</p></html>');
        } catch {
            this._sendJSON(response, 410, { error: 'This link is unavailable. Ask the assistant for a new folder link.' });
        }
    }

    async _handleNotificationPage(request, response, pathname) {
        const expectedHost = '127.0.0.1:' + this.server.address().port;
        const origin = 'http://' + expectedHost;
        const remote = request.socket.remoteAddress;
        if (request.headers.host !== expectedHost ||
            !['127.0.0.1', '::ffff:127.0.0.1'].includes(remote) ||
            (request.method === 'POST' && request.headers.origin !== origin)) {
            this._sendJSON(response, 403, { error: 'Notification setup is available only on this computer.' });
            return;
        }

        response.setHeader('cache-control', 'no-store');
        response.setHeader('referrer-policy', 'same-origin');
        response.setHeader('x-frame-options', 'DENY');
        response.setHeader('x-content-type-options', 'nosniff');
        response.setHeader('content-security-policy',
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
        const nonce = pathname.slice('/notifications/setup/'.length);
        try {
            let page;
            if (request.method === 'GET') {
                page = this.notifications.renderSetup(nonce);
            } else if (request.method === 'POST') {
                if (!String(request.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
                    throw new Error('Expected a form submission.');
                }
                let size = 0;
                const parts = [];
                for await (const part of request) {
                    size += part.length;
                    if (size > 8192) {
                        throw new Error('Notification settings exceed the supported form size.');
                    }
                    parts.push(part);
                }
                page = await this.notifications.submitSetup(nonce,
                    new URLSearchParams(Buffer.concat(parts).toString('utf8')));
            } else {
                response.writeHead(405, { allow: 'GET, POST' });
                response.end();
                return;
            }
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
            response.end(page);
        } catch (error) {
            response.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
            response.end(this.notifications.renderSetupFailure(nonce, error));
        }
    }

    async _handleAssistantNotification(request, response, suffix) {
        const host = '127.0.0.1:' + this.server.address().port;

        if (request.headers.host !== host || request.headers.origin ||
            !['127.0.0.1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)) {
            this._sendJSON(response, 403, { error: 'Assistant notifications can only be configured locally by Studio.' });
            return;
        }

        const parts = suffix.split('/');
        let identity;

        try {
            if (parts.length !== 2 || !/^[a-f0-9]{64}$/.test(parts[0])) {
                throw new Error('Invalid authorized Worker connection.');
            }

            identity = AssistantIdentity.fromPath(parts[1]);
        } catch (error) {
            console.warn('Invalid local assistant identity: ' + error.name);
            this._sendJSON(response, 400, { error: 'Invalid assistant identity.' });
            return;
        }

        const connectionId = parts[0];

        if (request.method === 'GET') {
            this._sendJSON(response, 200, this.notifications.assistantStatus(connectionId, identity));
            return;
        }
        if (request.method !== 'PUT') {
            response.setHeader('allow', 'GET, PUT');
            this._sendJSON(response, 405, { error: 'Method not allowed' });
            return;
        }

        try {
            if (!String(request.headers['content-type'] ?? '').startsWith('application/json')) {
                throw new WebhookError('請提供 JSON 通知設定。');
            }

            const settings = await this._readJSON(request, 8192);

            if (!settings || typeof settings !== 'object' || Object.keys(settings).length !== 1 ||
                !Object.hasOwn(settings, 'webhook')) {
                throw new WebhookError('請提供助理的通知接收端設定。');
            }

            const result = await this.notifications.configureAssistant(connectionId, identity, settings.webhook);

            this._sendJSON(response, 200, result);
        } catch (error) {
            const message = WebhookError.messageFor(error);
            console.warn('Assistant notification configuration failed: ' + message);
            this._sendJSON(response, 400, { error: message });
        }
    }

    async _handleRequest(request, response) {
        const pathname = new URL(request.url, 'http://localhost').pathname;
        if (pathname.startsWith('/notifications/setup/')) {
            await this._handleNotificationPage(request, response, pathname);
            return;
        }
        if (request.method === 'GET' && pathname.startsWith('/open-delivery/')) {
            await this._openDeliveryLink(request, response, pathname);
            return;
        }

        if (!this._isAuthorized(request)) {
            response.setHeader('www-authenticate', 'Bearer');
            this._sendJSON(response, 401, { error: 'Authentication required' });
            return;
        }

        if (pathname.startsWith('/notifications/assistants/')) {
            await this._handleAssistantNotification(request, response, pathname.slice('/notifications/assistants/'.length));
            return;
        }

        if (pathname === '/healthz' && request.method === 'GET') {
            this._sendJSON(response, 200, { healthy: true, upstreamChecked: false });
            return;
        }
        if (pathname !== '/mcp') {
            this._sendJSON(response, 404, { error: 'Not found' });
            return;
        }
        if (request.method !== 'POST') {
            response.setHeader('allow', 'POST');
            this._sendJSON(response, 405, { error: 'Method not allowed' });
            return;
        }

        let payload;
        try {
            payload = await this._readPayload(request);
        } catch (error) {
            this._sendJSON(response, 400, { error: error.message });
            return;
        }
        const result = await this._handleMCP(payload, request.headers['mcp-protocol-version']);
        response.writeHead(result.status, {
            'content-type': result.contentType,
            'cache-control': 'no-store',
        });
        response.end(result.body);
    }

    async listen() {
        await this.notifications.initialize();
        await new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(this.config.listenPort, this.config.listenHost, resolve);
        });

        this.notifications.start();
        return this.server.address();
    }

    async close() {
        this.notifications.close();
        await new Promise((resolve, reject) => this.server.close((error) => error ? reject(error) : resolve()));
    }
}

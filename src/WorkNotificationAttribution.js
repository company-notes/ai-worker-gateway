/** Tracks the observable Work lifecycle, not the lifetime of its native thread. */
export class WorkNotificationAttribution {
    static Phase = Object.freeze({ Idle: 0, Active: 1, Delegated: 2 });
    static outcomes = new Set(['idle', 'needs_input', 'failed', 'cancelled']);

    static isOutcome(event) {
        return (event.type === 'state_changed' && this.outcomes.has(event.toState)) ||
            (event.type === 'turn_finished' && event.fromState === 'idle' && event.toState === 'idle');
    }

    static observe(phase, event) {
        const { Idle, Active, Delegated } = this.Phase;

        if (event.type === 'created' ||
            (event.type === 'followup_sent' && ['started', 'steered', 'queued', 'accepted'].includes(event.reason)) ||
            (event.type === 'state_changed' && ['followup', 'cancel_requested'].includes(event.reason)) ||
            (event.type === 'state_changed' && event.fromState === 'queued' && event.toState === 'dispatching')) {
            return { phase: Active, notify: false };
        }

        if (event.type === 'delegated_work_ended') {
            return { phase: Idle, notify: false };
        }

        if (event.type === 'turn_finished' ||
            (event.type === 'state_changed' && event.fromState === 'idle' &&
                ['running', 'needs_input'].includes(event.toState))) {
            // The feed describes a native turn not started by Fleet. An open delegated Work may resume itself.
            phase = phase === Delegated ? Active : Idle;
        }

        if (!this.isOutcome(event)) {
            return { phase, notify: false };
        }
        if (event.reason === 'waiting_on_delegated_work') {
            return { phase: phase === Idle ? Idle : Delegated, notify: false };
        }

        return { phase: event.toState === 'needs_input' ? phase : Idle, notify: phase !== Idle };
    }

    static history(job) {
        const events = (job.recentEvents ?? []).filter((event) =>
            event.jobId === job.jobId && /^\d{1,15}$/.test(event.cursor))
            .sort((a, b) => Number(a.cursor) - Number(b.cursor));

        let phase = ['queued', 'dispatching'].includes(job.state) ? this.Phase.Active : this.Phase.Idle;
        let outcome = null;

        for (const event of events) {
            const observed = this.observe(phase, event);
            phase = observed.phase;
            if (this.isOutcome(event)) {
                outcome = observed.notify ? event : null;
            }
        }

        const initial = outcome?.toState === job.state && job.waitingOnDelegatedWork !== true ? outcome : null;

        return { phase, initial, cursor: events.at(-1)?.cursor };
    }
}

/** What a person types to start this program. Another bloodflow can be the one on the PATH. */
export const PROGRAM = process.env.BLOODFLOW_PROGRAM || 'bloodflow';

/** A failure that the caller can act on. `next` holds the commands that get past it. */
export class Fault extends Error {
    constructor(reason, message, { next = [], usage = false } = {}) {
        super(message);
        Object.assign(this, { reason, next, usage });
    }
}

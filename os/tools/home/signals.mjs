import { createHash } from 'node:crypto';
import { postSignal, reviewFindingSignal, settledSignal } from '../decision/index.mjs';

// A review can be wrong. Keep only a pointer to the saved result until someone checks it.
function parse(text) {
    try { return JSON.parse(text); } catch { return null; }
}

export function signals({ one, all, change }) {
    function pending(run, source, step, item, at, key = `run/${run}/${step}/${item}`) {
        change(`INSERT INTO home_findings(event,target,source,detector,observed_step,item,state,occurred_at,actor)
            SELECT ?,target,?,run,?,?,'pending',?,actor FROM home_runs WHERE run=? ON CONFLICT(event) DO NOTHING`,
            key, source, step, item, at, run);
    }
    function reviewPosts(run, step, posts, ended) {
        if (!Array.isArray(posts)) return;
        posts.forEach((post, index) => {
            const source = postSignal({
                trusted: post?.trusted === true,
                mine: !!post?.mine,
                hasId: !!post?.id,
                hasTextType: typeof post?.text === 'string',
                hasBody: typeof post?.text === 'string' && post.text.trim().length > 0,
                changesRequested: post?.state === 'changes_requested',
                isBot: !!post?.bot,
            });
            if (!source) return;
            // An earlier resolution can still be useful evidence. The post ID and edit time prevent duplicates.
            const key = 'post/' + createHash('sha256').update(JSON.stringify([post.id, post.at])).digest('hex');
            const at = Date.parse(post.at);
            pending(run, source, step, index + 1,
                Number.isFinite(at) && at <= Date.now() ? new Date(at).toISOString() : ended, key);
        });
    }
    function observed(run, position, result) {
        const row = one(`SELECT s.request,s.ended_at FROM steps s JOIN home_runs h ON h.run=s.run
            WHERE s.run=? AND s.position=? AND (json_extract(request,'$.role') IN ('reviewer','reviewer_fallback')
            OR (json_extract(request,'$.program')='os' AND json_extract(request,'$.args[0]')='pr'))`, run, position);
        if (!row) return;
        const request = parse(row.request), reply = parse(result), step = position + 1;
        if (request.kind === 'command' && reply?.code === 0) {
            reviewPosts(run, step, parse(reply.stdout)?.posts, row.ended_at);
        } else if (request.kind === 'agent') {
            const answer = parse(reply?.answer);
            if (!Array.isArray(answer?.findings)) return;
            answer.findings.forEach((item, index) => {
                const source = reviewFindingSignal(!reply?.error, item?.level);
                if (source) pending(run, source, step, index + 1, row.ended_at);
            });
        }
    }
    // These workflows can replace invalid evidence with a corrected answer. Wait for the verdict.
    function settled(run) {
        if (!['review-task', 'verify-deploy'].includes(run.workflow)) return;
        const output = parse(run.output), input = parse(run.input);
        const task = run.workflow === 'review-task';
        const outputMatch = task
            ? output?.status === 'flag' && !!output.reportPath && typeof output.reason === 'string'
            : input?.pr > 0 && Array.isArray(input.done) && output?.verdict === 'failed';
        if (!settledSignal(run.workflow, {
            trial: !!run.source_run, status: run.status, outputMatch, checkFailed: true, validCheck: true,
        })) return;
        const answers = all(`SELECT result,position,ended_at FROM steps WHERE run=? AND json_extract(request,'$.role')=?
            ORDER BY position DESC`, run.id, task ? 'task_reviewer' : 'verifier');
        for (const row of answers) {
            const checks = parse(parse(row.result)?.answer)?.checks;
            if (!Array.isArray(checks)) continue;
            checks.forEach((check, index) => {
                const checkFailed = task ? check?.result === 'fail' : check?.result === 'failed';
                const validCheck = task
                    ? output.reason.includes(`${check?.id} (fail)`)
                    : check?.number > 0 && check.number <= input.done.length
                        && checks.filter(other => other?.number === check.number).length === 1;
                const source = settledSignal(run.workflow, {
                    trial: !!run.source_run, status: run.status, outputMatch, checkFailed, validCheck,
                });
                if (source) pending(run.id, source, row.position + 1, index + 1, row.ended_at);
            });
            break;
        }
    }
    return { observed, settled };
}

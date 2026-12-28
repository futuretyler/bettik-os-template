import { candidateDecision, controlLimit, decideProposalAction, includeCase, judgment, replayAction, shouldSupersedeCandidate } from '../decision/index.mjs';
import { trialView } from '../bloodflow/src/views.mjs';
import { join } from 'node:path';
import { actor, bin } from './paths.mjs';
import { authorize, clean, fail, now, positive } from './evidence.mjs';
import { evaluations } from './evaluations.mjs';

// Repeating a trial replaces the measurement for that source, never the history.
export function latestTrials(store, workflow, version, sources) {
    return new Map(store.trialsOfVersion(workflow, version).filter(row => sources.has(row.source_run)).map(row => [row.source_run, row]));
}

export function replays(sql, supersede, rules) {
    const { all, one, change, together } = sql;
    const cases = evaluations(sql, rules);
    function versionAdded(workflow, version, corrections) {
        for (const id of corrections) {
            const older = all(`SELECT p.id, p.workflow, p.version, p.state FROM home_proposals p
                JOIN home_examples e ON e.workflow=p.workflow AND e.version=p.version
                WHERE p.workflow=?1 AND e.correction=?2`, workflow, id);
            for (const row of older) {
                if (shouldSupersedeCandidate({
                    sameWorkflow: row.workflow === workflow,
                    state: row.state,
                    sharesCorrection: true,
                    differentVersion: row.version !== version,
                })) {
                    change("UPDATE home_proposals SET state='superseded' WHERE id=?", row.id);
                }
            }
            change('INSERT OR IGNORE INTO home_examples VALUES (?,?,?)', workflow, version, id);
        }
    }
    const examples = (workflow, version) => all(`SELECT e.correction,f.category,c.run,c.version FROM home_examples e
        JOIN corrections c ON c.id=e.correction LEFT JOIN home_findings f ON f.correction=c.id
        WHERE e.workflow=? AND e.version=? ORDER BY e.correction`, workflow, version);
    function evidence(store, workflow, version, notes) {
        const linked = new Set(notes.map(row => row.correction));
        const byRun = Map.groupBy(cases.list(workflow).filter(item => includeCase(linked.has(item.correction), item.protected)), item => item.run);
        const selected = new Set(notes.map(row => row.run));
        const required = new Set([...selected, ...byRun.keys()]);
        if (!required.size) return [];
        // Freeze controls at staging time. Normal work can continue while a candidate is under review.
        const controls = all(`SELECT id FROM runs WHERE workflow=?1 AND source_run IS NULL AND status='completed'
            AND ended_at <= (SELECT created_at FROM versions WHERE workflow=?1 AND number=?2)
            ORDER BY started_at DESC, rowid DESC LIMIT ?3`, workflow, version, controlLimit(required.size));
        for (const row of controls) required.add(row.id);
        const latest = latestTrials(store, workflow, version, required);
        return [...required].map(source => {
            const trial = latest.get(source), corrected = selected.has(source);
            const same = trial ? trialView(store, trial).sameResult : false;
            const checks = (byRun.get(source) ?? []).map(item => ({ ...item, ...cases.score(trial, item) }));
            const action = replayAction(corrected, same, checks.length, checks.filter(item => item.verdict === 'pass').length);
            const control = action === 'control' ? cases.score(trial, null, same) : null;
            const passed = control ? control.verdict === 'pass' : action === 'passed';
            return { source, corrected, run: trial?.id, status: trial?.status ?? 'missing', same, passed, cases: checks, control };
        });
    }
    function selection(item) {
        if (!item) return 'missing';
        if (item.method === 'automatic') return 'automatic';
        return item.verdict === 'unjudged' ? 'open' : 'reviewed';
    }
    // Read approval facts from the caller's snapshot. Approval rechecks them
    // inside the same transaction that records the version and its proof.
    function assess(store, workflow, version, approving = false) {
        const previous = !!one('SELECT 1 FROM approved_versions WHERE workflow=? AND version=?', workflow, version);
        const notes = examples(workflow, version);
        const fixes = all(`SELECT id,category,target,workflow FROM home_proposals WHERE workflow=? AND version=? AND state='proposed'`, workflow, version);
        const categories = new Set(fixes.map(fix => fix.category));
        // Rollbacks must remain available even if old trial data cannot be read.
        const trials = approving && previous ? [] : evidence(store, workflow, version, notes);
        const decision = candidateDecision({
            previous, unclassified: notes.some(row => !row.category), superseded: notes.some(row => row.version !== version),
            uncovered: notes.some(row => !categories.has(row.category)),
            required: trials.length, passed: trials.filter(row => row.passed).length,
        });
        const sources = trials.map(row => row.source);
        const command = sources.length ? `${join(bin, 'bloodflow')} try ${workflow} --version ${version} --runs ${sources.join(',')}` : null;
        let awaiting = 0;
        for (const row of trials) {
            const status = row.status === 'missing' ? null : row.status;
            for (const item of row.control ? [row.control] : row.cases) {
                if (judgment(status, true, row.same, selection(item)) === 'record') awaiting++;
            }
        }
        return { fixes, replay: { required: trials.length > 0, ...decision, trials, awaiting, command } };
    }
    const measure = (store, workflow, version) => assess(store, workflow, version).replay;
    const judge = (store, id, verdict, options) => together(() => {
        if (!['pass', 'fail'].includes(verdict)) fail('Choose pass or fail.');
        const trial = store.run(id);
        const status = trial.source_run ? trial.status : null;
        authorize(rules, JSON.parse(trial.input).project);
        const replay = measure(store, trial.workflow, trial.version);
        const row = replay.trials.find(item => item.run === id);
        const correction = options.correction ? positive(options.correction, 'correction number') : null;
        const item = correction ? row?.cases.find(entry => entry.correction === correction)
            : row?.cases.length === 1 ? row.cases[0] : row?.control;
        switch (judgment(status, !!row, !!row?.same, selection(item))) {
            case 'incomplete': fail('Judge a completed replay trial.');
            case 'stale': fail('Only the latest required replay can be judged.');
            case 'unchanged': fail('An unchanged replay needs no judgment. The corrected result must change.');
            case 'select_case': fail('Specify --correction with a case from this trial.');
            case 'automatic': fail('An automatic check cannot be overridden.');
            case 'already_judged': fail('Already judged. Run a new replay to reassess.');
            case 'record': break;
            default: fail('Unknown judgment decision.');
        }
        const reason = clean(options.reason, '--reason');
        change('INSERT INTO home_grades VALUES (?,?,?,?,?,?)', id, item.correction ?? null, verdict, reason, actor, now());
        return { trial: id, correction: item.correction ?? null, verdict, reason };
    });
    function beforeApproval(store, workflow, version, at) {
        const { fixes, replay } = assess(store, workflow, version, true);
        switch (replay.approval.reason) {
            case 'rollback':
            case 'no_cases': return;
            case 'classify': fail(`Classify the untagged corrections with ${join(bin, 'os')} learn classify first.`);
            case 'superseded': fail('This candidate was superseded. Review the new version.');
            case 'missing_proposal': fail(`Each correction class needs a Bloodflow layer proposal. Use ${join(bin, 'os')} learn propose.`);
            case 'replay_required': {
                const ids = replay.trials.filter(item => !item.passed).map(item => item.source);
                fail(`Check the replay for ${ids.join(', ')}. Run ${join(bin, 'os')} eval check ${workflow} --version ${version}. Each case must pass. Review changed controls. Use ${replay.command}`);
            }
            case 'eligible': break;
            default: fail('Unknown approval decision.');
        }
        for (const fix of fixes) {
            const transition = decideProposalAction('proposed', 'bloodflow_ship', { isWorkflow: true });
            if (transition.reason) fail('Cannot ship workflow proposal.');
            supersede(fix);
        }
        change(`UPDATE home_proposals SET state='shipped',shipped_at=?,decision_at=?,decided_by=?,reference=?,proof=?
            WHERE workflow=? AND version=? AND state='proposed'`, at, at, actor, workflow + ' v' + version,
            JSON.stringify(replay.trials.map(item => item.run)), workflow, version);
    }
    return { cases, examples, measure, judge, beforeApproval, versionAdded };
}

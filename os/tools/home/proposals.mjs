import { join } from 'node:path';
import {
    PREVENTION_LAYERS, checkPreventionLayer, decideProposalAction, proposalEligibility,
    shouldReopenFix, shouldSupersedeShipped, versionAttributedToFix,
} from '../decision/index.mjs';
import { actor, bin } from './paths.mjs';
import { authorize, category, clean, fail, now, positive, within } from './evidence.mjs';
import { replays } from './replays.mjs';

export const layers = PREVENTION_LAYERS;

function reasons(layer, skips = []) {
    if (!layers.includes(layer)) fail('Choose a prevention layer from ' + layers.join(', ') + '.');
    const keys = [];
    const result = {};
    for (const skip of skips) {
        const key = skip.split('=')[0];
        keys.push(key);
        if (layers.includes(key) && !result[key]) {
            result[key] = clean(skip.slice(key.length + 1), 'the reason to skip ' + key);
        }
    }
    const check = checkPreventionLayer(layer, keys);
    if (!check.ok) {
        if (check.reason === 'unexpected_skip') fail('Unexpected or duplicate --skip layer.');
        fail(`Explain why ${check.missing} cannot prevent this class with --skip ${check.missing}=WHY.`);
    }
    return JSON.stringify(result);
}

const select = `SELECT id,category,target,layer,skipped,solution AS "change",test AS "check",workflow,version,state,
    proposed_at AS proposedAt,actor,decision_at AS decisionAt,decided_by AS decidedBy,reason,
    shipped_at AS shippedAt,reference AS ref,proof,reopened_by AS reopenedBy FROM home_proposals`;

export function proposals(sql, rules) {
    const { all, one, change, together } = sql;
    function supersede(fix) {
        for (const other of all(select + ' WHERE target=? AND category=? AND workflow IS ?', fix.target, fix.category, fix.workflow)) {
            if (shouldSupersedeShipped({
                sameScope: other.target === fix.target,
                sameCategory: other.category === fix.category,
                sameWorkflow: other.workflow === fix.workflow,
                differentId: other.id !== fix.id,
                state: other.state,
            })) {
                change("UPDATE home_proposals SET state='superseded' WHERE id=?", other.id);
            }
        }
    }
    const trials = replays(sql, supersede, rules);
    const get = id => one(select + ' WHERE id=?', positive(id));
    function history(scope, name, entries) {
        return all(select + ' WHERE (?1 IS NULL OR category=?1) ORDER BY id DESC', name ?? null)
            .filter(fix => !scope || within(fix.target, scope) || (within(scope, fix.target) &&
                entries.some(item => item.category === fix.category && (!fix.workflow || fix.workflow === item.workflow))));
    }
    // A rollback can put an earlier fix back in use. Attribute each run to its version's last applicable fix.
    function followingVersion(fix) {
        return one(`SELECT min(version) AS next FROM home_proposals
            WHERE category=? AND workflow=? AND version>? AND shipped_at IS NOT NULL`,
            fix.category, fix.workflow, fix.version).next ?? null;
    }
    function monitoring(fix) {
        if (fix.workflow) {
            const nextVersion = followingVersion(fix);
            const runRows = all(`SELECT r.id, r.version, r.ended_at FROM runs r
                WHERE r.workflow=? AND r.started_at>? AND r.source_run IS NULL`, fix.workflow, fix.shippedAt);
            const attributed = new Set();
            let runs = 0;
            for (const row of runRows) {
                if (!versionAttributedToFix({
                    runVersion: row.version, fixVersion: fix.version,
                    hasNextVersion: nextVersion !== null, nextVersion: nextVersion ?? 0,
                })) continue;
                attributed.add(row.id);
                if (row.ended_at !== null) runs++;
            }
            const incidentRows = all(`SELECT DISTINCT run FROM home_ledger
                WHERE category=? AND state='recorded' AND incidentAt>? AND workflow=? AND run IS NOT NULL`,
                fix.category, fix.shippedAt, fix.workflow);
            const incidents = incidentRows.filter(row => attributed.has(row.run)).length;
            return { runs, incidents };
        }
        const until = one(`SELECT min(shipped_at) AS at FROM home_proposals WHERE target=? AND category=?
            AND workflow IS NULL AND shipped_at>?`, fix.target, fix.category, fix.shippedAt).at ?? now();
        const incidents = one(`SELECT count(DISTINCT coalesce(run,event)) AS n FROM home_ledger
            WHERE state='recorded' AND category=?1 AND incidentAt>?2 AND incidentAt<=?3
            AND (?4='*' OR target=?4 OR target GLOB ?4 || ':*')`, fix.category, fix.shippedAt, until, fix.target).n;
        return { runs: null, incidents };
    }
    function describe(store, fix) {
        const result = { ...fix, skipped: JSON.parse(fix.skipped) };
        if (fix.workflow) {
            result.active = store.active(fix.workflow) === fix.version;
            if (fix.state === 'proposed') result.replay = trials.measure(store, fix.workflow, fix.version);
        }
        if (fix.shippedAt) result.monitoring = monitoring(fix);
        return result;
    }
    const propose = (store, name, scope, options) => together(() => {
        category(name);
        const { workflow = null, layer, shared } = options;
        const skipped = reasons(layer, options.skip);
        const target = shared || workflow ? '*' : scope;
        if (target) authorize(rules, target);
        const version = layer === 'bloodflow' && options.version !== undefined ? positive(options.version, 'workflow version') : null;
        if (layer === 'bloodflow' && workflow && version !== null) store.version(workflow, version);
        const versionApproved = layer === 'bloodflow' && !!workflow && version !== null
            && store.approvals(workflow).some(item => item.version === version);
        const hasLinkedCorrection = layer === 'bloodflow' && !!workflow && version !== null
            && trials.examples(workflow, version).some(row => row.category === name && row.version === version);
        const hasConfirmedEvidence = !!target && all('SELECT target FROM home_findings WHERE category=? AND state=?', name, 'recorded')
            .some(item => within(item.target, target));
        const hasOpenProposal = !!target && all(select + ' WHERE target=? AND category=? AND workflow IS ?', target, name, workflow)
            .some(item => ['proposed', 'approved'].includes(item.state));
        const elig = proposalEligibility({
            layer,
            hasTarget: !!target,
            hasWorkflow: workflow !== null,
            hasVersion: options.version !== undefined,
            versionApproved,
            hasLinkedCorrection,
            hasConfirmedEvidence,
            hasOpenProposal,
        });
        if (elig === 'missing_target') fail('Select --project, --home, --shared or a workflow.');
        if (elig === 'need_workflow_version') fail('Supply --workflow and --version for Bloodflow.');
        if (elig === 'already_approved') fail('This version has already been approved.');
        if (elig === 'need_linked_correction') fail('Stage a version with --corrects and a correction in this category.');
        if (elig === 'workflow_only_bloodflow') fail('Only the Bloodflow layer takes a workflow and version.');
        if (elig === 'no_confirmed_evidence') fail('There is no confirmed evidence for this category and scope.');
        if (elig === 'open_proposal_exists') fail('Resolve the open proposal in this scope first.');
        const { lastInsertRowid } = change(`INSERT INTO home_proposals
            (category,target,layer,skipped,solution,test,workflow,version,state,proposed_at,actor)
            VALUES (?,?,?,?,?,?,?,?,'proposed',?,?)`, name, target, layer, skipped, clean(options.change, '--change'),
            clean(options.check, '--check'), workflow, version, now(), actor);
        return describe(store, get(lastInsertRowid));
    });
    const resolve = (key, decision, options) => together(() => {
        const item = get(key);
        if (!item) fail('Unknown proposal.');
        authorize(rules, item.target);
        if (!['approve', 'defer', 'reject', 'finish'].includes(decision)) fail('Choose approve, defer or reject.');
        const hasRef = typeof options.ref === 'string' && options.ref.trim().length > 0;
        const hasProof = typeof options.proof === 'string' && options.proof.trim().length > 0;
        const hasReason = typeof options.reason === 'string' && options.reason.trim().length > 0;
        const result = decideProposalAction(item.state, decision, {
            isWorkflow: !!item.workflow,
            hasReason,
            hasRef,
            hasProof,
        });
        if (result.reason === 'bloodflow_only_ship') fail('Only Bloodflow approval ships a workflow version.');
        if (result.reason === 'needs_approval') fail('The proposal needs approval before it can ship.');
        if (result.reason === 'missing_ref') clean(options.ref, '--ref');
        if (result.reason === 'missing_proof') clean(options.proof, '--proof');
        if (result.reason === 'use_bloodflow_approve') fail(`Use ${join(bin, 'bloodflow')} approve after checking the replays.`);
        if (result.reason === 'already_decided') fail('This proposal has already been decided.');
        if (result.reason === 'missing_reason') clean(options.reason, '--reason');
        if (decision === 'finish') {
            const ref = clean(options.ref, '--ref'), proof = clean(options.proof, '--proof');
            supersede(item);
            change('UPDATE home_proposals SET state=?,shipped_at=?,reference=?,proof=? WHERE id=?',
                result.state, now(), ref, proof, item.id);
        } else {
            const reason = decision === 'approve' && !options.reason ? null : clean(options.reason, '--reason');
            change('UPDATE home_proposals SET state=?,decision_at=?,decided_by=?,reason=? WHERE id=?',
                result.state, now(), actor, reason, item.id);
        }
        return get(item.id);
    });
    function reopen(item) {
        for (const fix of all(select + ' WHERE category=? AND shipped_at IS NOT NULL', item.category)) {
            const nextVersion = fix.workflow ? followingVersion(fix) : null;
            if (!shouldReopenFix({
                state: fix.state,
                hasShipped: !!fix.shippedAt,
                sameCategory: fix.category === item.category,
                targetInScope: within(item.target, fix.target),
                incidentAfterShipped: item.incidentAt > fix.shippedAt,
                incidentAfterDecision: !!fix.decisionAt && item.incidentAt > fix.decisionAt,
                isWorkflowFix: !!fix.workflow,
                sameWorkflow: fix.workflow === item.workflow,
                hasRunVersion: Number.isInteger(item.runVersion),
                runVersion: Number.isInteger(item.runVersion) ? item.runVersion : 0,
                fixVersion: fix.version ?? 0,
                hasNextVersion: nextVersion !== null,
                nextVersion: nextVersion ?? 0,
            })) continue;
            change("UPDATE home_proposals SET state='reopened',reopened_by=? WHERE id=?", item.id, fix.id);
        }
    }
    return { propose, resolve, reopen, history, describe, ...trials };
}

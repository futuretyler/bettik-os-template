import {
    classNeedsAttention, findingClosedByFix, findingNeedsTriage, isRecurring,
    proposalNeedsAttention, workflowFlagged,
} from '../decision/index.mjs';
import { category, evidence, reviewCursor, within } from './evidence.mjs';
import { safeNote } from './safe-note.mjs';
import { layers, proposals } from './proposals.mjs';
import { signals } from './signals.mjs';
import { EVAL_SCHEMA } from './evaluations.mjs';

const schema = `
CREATE TABLE IF NOT EXISTS home_reviews (
    actor TEXT PRIMARY KEY, position INTEGER NOT NULL, reviewed_at TEXT NOT NULL, more INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS home_findings (
    id INTEGER PRIMARY KEY, event TEXT NOT NULL UNIQUE, target TEXT NOT NULL, source TEXT NOT NULL,
    detector TEXT REFERENCES runs(id), observed_step INTEGER, item INTEGER,
    correction INTEGER UNIQUE REFERENCES corrections(id), category TEXT, note TEXT,
    state TEXT NOT NULL CHECK(state IN ('pending','recorded','dismissed')), occurred_at TEXT NOT NULL, actor TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS home_findings_by_class ON home_findings(category, target, occurred_at);
CREATE TABLE IF NOT EXISTS home_proposals (
    id INTEGER PRIMARY KEY, category TEXT NOT NULL, target TEXT NOT NULL, layer TEXT NOT NULL, skipped TEXT NOT NULL,
    solution TEXT NOT NULL, test TEXT NOT NULL, workflow TEXT, version INTEGER, state TEXT NOT NULL,
    proposed_at TEXT NOT NULL, actor TEXT NOT NULL, decision_at TEXT, decided_by TEXT, reason TEXT,
    shipped_at TEXT, reference TEXT, proof TEXT, reopened_by INTEGER REFERENCES home_findings(id),
    FOREIGN KEY (workflow, version) REFERENCES versions (workflow, number)
) STRICT;
CREATE INDEX IF NOT EXISTS home_proposals_by_class ON home_proposals(category,workflow,version);
-- A later candidate can address the same correction. Keep the evidence for both versions.
CREATE TABLE IF NOT EXISTS home_examples (
    workflow TEXT NOT NULL, version INTEGER NOT NULL, correction INTEGER NOT NULL REFERENCES corrections(id),
    PRIMARY KEY(workflow, version, correction), FOREIGN KEY(workflow,version) REFERENCES versions(workflow,number)
) STRICT;`;

// Each connection owns its view. The dashboard opens the same history without creating tables.
const view = `CREATE TEMP VIEW home_ledger AS
    SELECT f.id, f.event, f.target, f.source, f.state, f.category, f.occurred_at AS at, f.actor,
        f.detector AS observedIn, f.observed_step AS observedStep, f.item, f.correction,
        coalesce(c.run,f.detector) AS run, CASE WHEN c.id IS NULL THEN f.observed_step ELSE c.position+1 END AS step,
        coalesce(f.note,c.text) AS note, r.workflow, r.version AS runVersion, c.version AS version,
        min(f.occurred_at,coalesce(r.started_at,f.occurred_at)) AS incidentAt
    FROM home_findings f LEFT JOIN corrections c ON c.id=f.correction
        LEFT JOIN runs r ON r.id=c.run;`;

/** Group confirmed observations for the selected projects and clock. */
export function summarizeLearning(entries, nowMs) {
    const cutoff = new Date(nowMs - 7 * 86_400_000).toISOString();
    /** @type {Map<string, {category: string, count: number, open: number, latest: string, incidents: Set<string | number>,
     * recent: Set<string | number>, targets: Set<string>, escaped: boolean}>} */
    const byName = new Map();
    const counts = new Map();
    for (const row of entries) {
        if (row.state !== 'recorded') continue;
        const closed = row.closedBy !== null;
        if (!closed && row.workflow) counts.set(row.workflow, (counts.get(row.workflow) ?? 0) + 1);
        if (!row.category) continue;
        const group = byName.get(row.category) ?? { category: row.category, count: 0, open: 0, latest: row.at,
            incidents: new Set(), recent: new Set(), targets: new Set(), escaped: false };
        group.count++;
        group.latest = group.latest > row.at ? group.latest : row.at;
        group.targets.add(row.target);
        group.incidents.add(row.run ?? row.id);
        if (!closed) {
            group.open++;
            if (row.at >= cutoff) group.recent.add(row.run ?? row.id);
            if (row.source === 'after-merge') group.escaped = true;
        }
        byName.set(row.category, group);
    }
    const groups = [...byName.values()].map(({ incidents, recent, targets, ...group }) => ({
        ...group, targets: [...targets], incidents: incidents.size, recent: recent.size, recurring: isRecurring(recent.size),
    })).sort((a, b) => Number(b.escaped) - Number(a.escaped) || b.recent - a.recent || b.latest.localeCompare(a.latest));
    const workflows = [...counts].filter(([, count]) => workflowFlagged(count)).map(([workflow, open]) => ({ workflow, open }));
    return { classes: groups, workflows };
}

export function ledgerReader({ db, all }, fixes) {
    db.exec(view);
    return function collect(scope, name, compact = false) {
        const fields = compact ? 'f.id, f.state, f.target, f.source, f.category, f.at, f.run, f.workflow, f.correction, f.incidentAt' : 'f.*';
        const rows = all(`SELECT ${fields} FROM home_ledger f WHERE state!='dismissed'
            AND (?1 IS NULL OR target=?1 OR target GLOB ?1 || ':*')
            AND (?2 IS NULL OR category=?2) ORDER BY id`, scope ?? null, name ?? null);
        const shippedFixes = all(`SELECT id, category, target, workflow, version, shipped_at AS shippedAt
            FROM home_proposals WHERE shipped_at IS NOT NULL ORDER BY id DESC`);
        const exampleRows = all('SELECT workflow, version, correction FROM home_examples');
        const examples = new Set(exampleRows.map(e => `${e.workflow}\0${e.version}\0${e.correction}`));
        // Blood decides whether a shipped fix closes each finding.
        const entries = rows.map(row => {
            const closer = shippedFixes.find(fix => findingClosedByFix({
                sameCategory: row.category !== null && fix.category === row.category,
                targetInScope: within(row.target, fix.target),
                isWorkflowFix: fix.workflow !== null,
                linkedExample: fix.workflow !== null && row.correction !== null
                    && examples.has(`${fix.workflow}\0${fix.version}\0${row.correction}`),
                shippedGeIncident: fix.shippedAt >= row.incidentAt,
            }));
            const closedBy = closer?.id ?? null;
            if (compact) {
                const { correction, incidentAt, ...rest } = row;
                return { ...rest, closedBy };
            }
            return { ...row, note: safeNote(row.note), closedBy };
        });
        const proposals = fixes.history(scope, name, entries);
        const pending = entries.filter(item => findingNeedsTriage(item.state, !!item.category));
        return { pending, proposals, entries };
    };
}

export function ledger(sql, rules) {
    const { db, one, all } = sql;
    const first = !one("SELECT 1 FROM sqlite_schema WHERE name='home_findings'");
    db.exec(schema + EVAL_SCHEMA);
    const fixes = proposals(sql, rules);
    const collect = ledgerReader(sql, fixes);
    const items = evidence(sql, rules, fixes.reopen);
    const { review, reviewed } = reviewCursor(sql);
    if (first) {
        for (const row of all(`SELECT c.id,c.version,r.workflow FROM corrections c JOIN runs r ON c.run=r.id
            WHERE r.source_run IS NULL ORDER BY c.id`)) {
            items.corrected(row.id, true);
            if (row.version) fixes.versionAdded(row.workflow, row.version, [row.id]);
        }
    }
    function list(store, scope, name) {
        if (name !== undefined) category(name);
        const { entries, proposals, pending } = collect(scope, name);
        const data = { ...summarizeLearning(entries, Date.now()), pending };
        const details = proposals.map(item => fixes.describe(store, item));
        if (name) return { category: name, ...data.classes[0], evidence: entries, proposals: details, layers };
        return { layers, review: review(), ...data, proposals: details };
    }
    function status(scope) {
        const { entries, proposals, pending } = collect(scope, undefined, true);
        const data = summarizeLearning(entries, Date.now());
        return { review: review(), pending: pending.length, workflows: data.workflows,
            attention: data.classes.filter(group => classNeedsAttention(group.escaped, group.recent)).map(group => group.category),
            proposals: proposals.filter(item => proposalNeedsAttention(item.state))
                .map(({ id, category, target, state, layer }) => ({ id, category, target, state, layer })) };
    }
    return { ...items, ...fixes, ...signals(sql), status, list, reviewed };
}

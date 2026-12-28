import { parseArgs } from 'node:util';
import { canRecordRetest, expectationAction, trialScore } from '../decision/index.mjs';
import { actor } from './paths.mjs';
import { authorize, clean, fail, now, positive } from './evidence.mjs';
import { safeNote } from './safe-note.mjs';

export const EVAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS home_expectations (
    correction INTEGER PRIMARY KEY REFERENCES corrections(id), path TEXT NOT NULL, expected TEXT NOT NULL,
    actor TEXT NOT NULL, at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS home_expectation_history (
    id INTEGER PRIMARY KEY, correction INTEGER NOT NULL REFERENCES corrections(id), path TEXT NOT NULL, expected TEXT NOT NULL,
    actor TEXT NOT NULL, at TEXT NOT NULL, replaced_by TEXT NOT NULL, replaced_at TEXT NOT NULL, reason TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS home_grades (
    trial TEXT NOT NULL REFERENCES runs(id), correction INTEGER REFERENCES corrections(id),
    verdict TEXT NOT NULL CHECK(verdict IN ('pass','fail')), reason TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS home_grade_once ON home_grades(trial,coalesce(correction,0));
CREATE TABLE IF NOT EXISTS home_retests (
    id INTEGER PRIMARY KEY, finding INTEGER NOT NULL REFERENCES home_findings(id),
    verdict TEXT NOT NULL CHECK(verdict IN ('pass','fail')), ref TEXT NOT NULL, reason TEXT NOT NULL,
    actor TEXT NOT NULL, at TEXT NOT NULL
) STRICT;`;

// A JSON pointer into the saved output. No expressions, coercion or inherited properties.
function matches(output, { path, equals }) {
    let value = JSON.parse(output);
    for (const part of path.slice(1).split('/')) {
        const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return false;
        if (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)) return false;
        value = value[key];
    }
    return value === equals;
}

function expectation(options) {
    const path = clean(options.path, '--path');
    if (!path.startsWith('/') || /~(?![01])/.test(path)) fail('Use a JSON pointer such as /verdict or /checks/0/passed.');
    const json = clean(options.equals, '--equals');
    let equals;
    try { equals = JSON.parse(json); } catch { fail('Supply a JSON scalar for --equals.'); }
    if (equals !== null && typeof equals === 'object' || typeof equals === 'number' && !Number.isFinite(equals)) {
        fail('Use a JSON string, number, boolean or null.');
    }
    if (typeof equals === 'string' && equals !== '') clean(equals, '--equals');
    return { path, equals };
}

export function evaluations({ all, one, change, together }, rules) {
    // A read-only dashboard may have opened the database before the first upgrade.
    const installed = !!one("SELECT 1 FROM sqlite_schema WHERE name='home_expectation_history'");
    function list(workflow) {
        const retests = !workflow && installed ? Map.groupBy(all(`SELECT finding,verdict,ref,reason,actor,at FROM home_retests
            ORDER BY id`), row => row.finding) : new Map();
        return all(`SELECT f.id AS finding,f.target,f.category,f.correction,f.workflow,f.run,f.step,f.note,
            ${installed ? 'x.path,x.expected,(SELECT count(*) FROM home_expectation_history WHERE correction=f.correction) AS revisions'
                : 'NULL AS path, NULL AS expected,0 AS revisions'},
            EXISTS(SELECT 1 FROM home_examples e JOIN approved_versions a ON a.workflow=e.workflow AND a.version=e.version
                WHERE e.correction=f.correction) AS protected
            FROM home_ledger f ${installed ? 'LEFT JOIN home_expectations x ON x.correction=f.correction' : ''}
            WHERE f.state='recorded' AND f.category IS NOT NULL
            AND (?1 IS NULL OR f.workflow=?1) ORDER BY f.id`, workflow ?? null).map(({ note, path, expected, protected: active, ...item }) => {
            return { ...item, expected: safeNote(note)?.replace(/^\[[a-z0-9-]+\] /, '') ?? null, protected: !!active,
                rule: path ? { path, equals: JSON.parse(expected) } : null,
                ...(!item.correction ? { retests: retests.get(item.finding) ?? [] } : {}) };
        });
    }
    const retest = (key, verdict, options) => together(() => {
        const finding = positive(key, 'finding number');
        const row = one(`SELECT target, correction FROM home_findings WHERE id=? AND state='recorded' AND category IS NOT NULL`, finding);
        const decision = canRecordRetest(!!row, !!row?.correction, ['pass', 'fail'].includes(verdict));
        if (decision === 'unconfirmed_finding') fail('Choose a confirmed finding from os eval list.');
        if (decision === 'use_eval_judge') fail('Use os eval judge for a replay case.');
        authorize(rules, row.target);
        if (decision === 'invalid_verdict') fail('Choose pass or fail.');
        const ref = clean(options.ref, '--ref'), reason = clean(options.reason, '--reason');
        change('INSERT INTO home_retests(finding,verdict,ref,reason,actor,at) VALUES (?,?,?,?,?,?)', finding, verdict, ref, reason, actor, now());
        return { finding, verdict, ref, reason };
    });
    const expect = (key, options) => together(() => {
        const correction = positive(key, 'correction number');
        const item = one(`SELECT f.target,r.output,r.status FROM home_findings f JOIN corrections c ON c.id=f.correction
            JOIN runs r ON r.id=c.run WHERE f.state='recorded' AND f.category IS NOT NULL AND f.correction=?`, correction);
        if (!item) fail('Choose a classified correction from os eval list.');
        authorize(rules, item.target);
        const rule = expectation(options);
        const existing = !!one('SELECT 1 FROM home_expectations WHERE correction=?', correction);
        const action = expectationAction(item.status === 'completed' && matches(item.output, rule), existing,
            options['replace-reason'] !== undefined);
        if (action === 'already_passes') fail('That check already passes on the original mistake.');
        if (action === 'need_reason') fail('This correction already has an automatic check. Explain changes with --replace-reason.');
        if (action === 'no_rule') fail('There is no automatic check to replace.');
        const at = now();
        if (action === 'replace') {
            change(`INSERT INTO home_expectation_history(correction,path,expected,actor,at,replaced_by,replaced_at,reason)
                SELECT correction,path,expected,actor,at,?,?,? FROM home_expectations WHERE correction=?`,
                actor, at, clean(options['replace-reason'], '--replace-reason'), correction);
        }
        change(`INSERT INTO home_expectations VALUES (?,?,?,?,?) ON CONFLICT(correction) DO UPDATE SET
            path=excluded.path,expected=excluded.expected,actor=excluded.actor,at=excluded.at`, correction, rule.path, JSON.stringify(rule.equals), actor, at);
        return { correction, ...rule };
    });
    function score(trial, item, unchangedControl = false) {
        const grade = trial && installed && one('SELECT verdict,reason,actor,at FROM home_grades WHERE trial=? AND correction IS ?',
            trial.id, item?.correction ?? null);
        const automatic = item?.rule && trial?.status === 'completed' ? (matches(trial.output, item.rule) ? 'pass' : 'fail') : null;
        const result = trialScore(trial?.status ?? null, unchangedControl, automatic, grade?.verdict ?? null);
        return result.method === 'review' ? { ...grade, reason: safeNote(grade.reason), ...result } : result;
    }
    return { list, expect, score, retest };
}

const text = { type: 'string' };
const actions = {
    list: ['[WORKFLOW]', {}],
    expect: ['CORRECTION --path /field --equals JSON [--replace-reason TEXT]', { path: text, equals: text, 'replace-reason': text }],
    check: ['WORKFLOW --version N', { version: text }],
    judge: ['TRIAL pass|fail --reason TEXT [--correction N]', { reason: text, correction: text }],
    retest: ['FINDING pass|fail --ref REFERENCE --reason TEXT', { ref: text, reason: text }],
};

export function evalCommand(store, [action, ...args]) {
    if (!action || action === '--help' || action === 'help') {
        return Object.entries(actions).map(([name, [syntax]]) => `os eval ${name} ${syntax}`).join('\n');
    }
    if (!Object.hasOwn(actions, action)) fail('Run os eval --help for evaluation actions.');
    const [syntax, options] = actions[action];
    const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
    const arity = action === 'judge' || action === 'retest' ? 2 : 1;
    if (positionals.length > arity || (action !== 'list' && positionals.length !== arity)) {
        fail(`Usage: os eval ${action} ${syntax}`);
    }
    const [key, verdict] = positionals;
    const { cases, measure, judge } = store.host.learning;
    if (action === 'list') return cases.list(key);
    if (action === 'expect') return cases.expect(key, values);
    if (action === 'retest') return cases.retest(key, verdict, values);
    if (action === 'judge') return judge(store, key, verdict, values);
    const version = positive(values.version, 'workflow version');
    store.version(key, version);
    return { workflow: key, version, ...measure(store, key, version) };
}

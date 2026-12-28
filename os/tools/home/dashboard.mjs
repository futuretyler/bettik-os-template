import { missedMessages } from '../bloodflow/src/delivery.mjs';
import { replayReader } from '../bloodflow/src/store.mjs';
import { ledgerReader } from './ledger.mjs';
import { proposals } from './proposals.mjs';
import { controls } from './policy.mjs';
import { queue } from './queue.mjs';

// The dashboard supplies its read-only connection and snapshot transaction.
function readers(db) {
    const one = (sql, ...args) => db.prepare(sql).get(...args);
    const all = (sql, ...args) => db.prepare(sql).all(...args);
    const has = table => one("SELECT name FROM sqlite_master WHERE type='table' AND name=?", table);
    return { db, one, all, has };
}

// Don't import old corrections or run migrations just to view the history.
export function readLearning(db) {
    const sql = readers(db);
    if (!sql.has('home_findings')) {
        const legacy = sql.one('SELECT count(*) AS n FROM corrections c JOIN runs r ON c.run=r.id WHERE r.source_run IS NULL').n;
        return { legacy, entries: [], proposals: [] };
    }
    const fixes = proposals(sql);
    const read = ledgerReader(sql, fixes);
    const history = read();
    const reader = replayReader(sql);
    return { legacy: 0, entries: history.entries, proposals: history.proposals.map(fix => fixes.describe(reader, fix)) };
}

// Names include unclaimed projects with no task yet.
export function readBoard(db, names) {
    const { one, all, has } = readers(db);
    const missed = has('deliveries') ? missedMessages(all) : [];
    if (!has('home_tasks')) return { projects: names.map(name => ({ name })), missed };
    const rules = controls({ one, all });
    const tasks = queue({ one, all }, rules).list();
    const projects = new Set([...names, ...all('SELECT name FROM home_projects').map(row => row.name)]);
    for (const item of [...tasks.tasks, ...tasks.decisions]) projects.add(item.target.split(':')[0]);
    return { projects: [...projects].sort().map(name => rules.state(name)), missed, ...tasks,
        active: rules.active(), ...rules.limits() };
}

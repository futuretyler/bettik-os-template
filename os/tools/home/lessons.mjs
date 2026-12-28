import { join } from 'node:path';
import { isRecurring } from '../decision/index.mjs';
import { safeNote } from './safe-note.mjs';
import { latestTrials } from './replays.mjs';
import { bin } from './paths.mjs';
import { Fault } from '../bloodflow/src/fault.mjs';
import { trialView } from '../bloodflow/src/views.mjs';

function interval({ days = '30', month }) {
    if (month !== undefined) {
        if (!/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw new Fault('usage', 'Use --month YYYY-MM.');
        const [year, number] = month.split('-').map(Number);
        return [new Date(year, number - 1, 1).toISOString(), new Date(year, number, 1).toISOString()];
    }
    if (!/^[1-9]\d{0,3}$/.test(days)) throw new Fault('usage', 'Use --days with a positive number.');
    return [new Date(Date.now() - Number(days) * 86_400_000).toISOString(), new Date(Date.now() + 1).toISOString()];
}

function proposals(store, notes) {
    const rows = [];
    for (const workflow of store.workflows()) {
        const active = store.active(workflow) ?? null;
        for (const { number: version } of store.versions(workflow)) {
            if (version === active) continue;
            const sources = new Set(notes.filter(note => note.workflow === workflow && note.version === version).map(note => note.run));
            if (!sources.size) continue;
            const latest = latestTrials(store, workflow, version, sources);
            const tested = [...latest.values()].filter(row => ['failed', 'completed'].includes(row.status));
            const same = tested.filter(row => trialView(store, row).sameResult).length;
            rows.push({ workflow, version, active, examples: sources.size, tested: tested.length, same, changed: tested.length - same,
                failed: tested.filter(row => row.status === 'failed').length, unknown: latest.size - tested.length,
                runs: [...sources] });
        }
    }
    return rows;
}

export function report({ all }, store, project, options) {
    if (options.days && options.month) throw new Fault('usage', 'Use --month or --days.');
    const [from, until] = interval(options);
    const filter = `r.source_run IS NULL AND (?3 IS NULL OR json_extract(r.input,'$.project')=?3
        OR json_extract(r.input,'$.project') GLOB ?3 || ':*')`;
    const query = (sql) => all(sql, from, until, project ?? null);
    const notes = query(`SELECT correction AS id, id AS finding, category, run, note AS text, version, workflow
        FROM home_ledger WHERE state='recorded' AND at>=?1 AND at<?2 AND (?3 IS NULL OR target=?3
        OR target GLOB ?3 || ':*') ORDER BY finding`);
    const groups = new Map();
    for (const item of notes) {
        const tag = item.category;
        if (!tag && !safeNote(item.text)) continue;
        const category = tag ?? item.text.toLowerCase().replace(/\s+/g, ' ').trim();
        const key = JSON.stringify([tag ? 'tag' : 'text', category]);
        const group = groups.get(key) ?? { category, runs: new Set(), workflows: new Set(), corrections: [], findings: [] };
        group.runs.add(item.run ?? `finding-${item.finding}`);
        if (item.workflow) group.workflows.add(item.workflow);
        if (item.id) group.corrections.push(item.id);
        else group.findings.push(item.finding);
        groups.set(key, group);
    }
    const repeated = [...groups.values()].filter(group => isRecurring(group.runs.size)).sort((a, b) => b.runs.size - a.runs.size)
        .map(group => ({ category: group.category, runs: group.runs.size, workflows: [...group.workflows], corrections: group.corrections, findings: group.findings }));
    const workflows = query(`SELECT workflow, version, count(*) AS runs, sum(status='completed') AS completed,
        sum(status='failed') AS failed, sum(ended_at IS NULL) AS open FROM runs r
        WHERE started_at>=?1 AND started_at<?2 AND ${filter} GROUP BY workflow, version ORDER BY workflow, version`);
    const models = query(`SELECT json_extract(s.request,'$.role') AS role,
        coalesce(nullif(json_extract(s.result,'$.model'),''),'unknown') AS model, count(*) AS calls,
        sum(coalesce(json_extract(s.result,'$.error'),'')!='') AS errors,
        round(sum((julianday(s.ended_at)-julianday(s.started_at))*86400),1) AS seconds
        FROM steps s JOIN runs r ON r.id=s.run WHERE json_extract(s.request,'$.kind')='agent' AND s.result IS NOT NULL
        AND s.started_at>=?1 AND s.started_at<?2 AND ${filter} GROUP BY role, model ORDER BY role, model`);
    return { from, until, workflows, models, repeated, corrections: notes.length, proposals: proposals(store, notes) };
}

export function describeLessons(data) {
    const lines = [`${data.corrections} corrections since ${data.from.slice(0, 10)} · ${data.repeated.length} recurring issues`];
    for (const item of data.repeated) {
        const ids = [];
        if (item.corrections.length) ids.push('corrections ' + item.corrections.join(', '));
        if (item.findings.length) ids.push('findings ' + item.findings.join(', '));
        lines.push(`${item.category} · ${item.runs} incidents · ${ids.join(' · ')}`);
    }
    for (const item of data.workflows) lines.push(`${item.workflow} v${item.version} · ${item.completed} completed · ${item.failed} failed · ${item.open} open`);
    for (const model of data.models) lines.push(`${model.role} · ${model.model} · ${model.errors} errors in ${model.calls} calls · ${model.seconds}s`);
    for (const row of data.proposals) {
        lines.push(`${row.workflow} v${row.version} · ${row.tested}/${row.examples} replayed · ${row.changed} changed · ${row.failed} failed · ${row.unknown} unknown`);
        lines.push(`  ${join(bin, 'bloodflow')} try ${row.workflow} --version ${row.version} --runs ${row.runs.join(',')}`);
    }
    return lines.join('\n');
}

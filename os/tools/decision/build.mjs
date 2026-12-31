// Build once per source revision, outside the SQLite transaction. Use the installed
// toolchain directly so a project on PATH cannot substitute a decision program.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const folder = import.meta.dirname;
const cache = join(folder, '.blood');
// BETTIK_BLOOD names a compiler in another place. Blood is never looked up on the PATH.
export const BLOOD = process.env.BETTIK_BLOOD || join(homedir(), '.blood/bin/blood');
export const NO_BLOOD = `Couldn't find the Blood compiler at ${BLOOD}. Install it there, or set BETTIK_BLOOD to its absolute path.`;
const inputs = ['package.blood', 'package.lock', 'engine.blood', 'execution.blood', 'delivery.blood', 'evaluation.blood', 'outcomes.blood', 'reviews.blood', 'launch.blood', 'learning.blood', 'github.blood', 'governance.blood', 'snapshot.blood', 'machine.blood', 'tool_verify.blood', 'bindings.blood'];
const digest = () => {
    const hash = createHash('sha256');
    for (const name of inputs) hash.update(readFileSync(join(folder, name))).update('\0');
    return hash.digest('hex');
};

function build(file) {
    const env = { ...process.env };
    // Rust also ships wasm-ld, on Macs without a standalone LLVM linker.
    const rustc = join(homedir(), '.cargo/bin/rustc');
    if (!env.BLOOD_WASM_LD && existsSync(rustc)) {
        const rust = spawnSync(rustc, ['--print', 'target-libdir'], { cwd: folder, encoding: 'utf8', timeout: 5000 });
        if (rust.status === 0) {
            const linker = join(rust.stdout.trim(), '../bin/gcc-ld/wasm-ld');
            if (existsSync(linker)) env.BLOOD_WASM_LD = linker;
        }
    }
    mkdirSync(cache, { recursive: true });
    const dir = mkdtempSync(join(cache, 'build-'));
    try {
        const output = join(dir, 'decision.wasm');
        const result = spawnSync(BLOOD,
            ['build', 'decision', '--target', 'wasm32-unknown-unknown', '--emit', 'cdylib', '-o', output],
            { cwd: folder, encoding: 'utf8', env, timeout: 120_000 });
        if (result.error?.code === 'ENOENT') throw new Error(NO_BLOOD);
        if (result.status !== 0) {
            throw new Error('Cannot build the Blood decision engine. Check Blood and BLOOD_WASM_LD.\n' +
                (result.error?.message ?? (result.stderr || result.stdout).trim()));
        }
        if (file !== artifact()) throw new Error('Decision sources changed during the build. Retry the command.');
        instantiate(output);
        renameSync(output, file);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const artifact = () => join(cache, 'decision-' + digest() + '.wasm');
const functions = ['transition', 'authorize', 'readiness', 'dispatchable', 'slots', 'agent', 'recovery',
    'run_start', 'run_change', 'run_ended', 'program_reply', 'step_action', 'job_action',
    'message_action', 'thread_action', 'message_result', 'message_status', 'retry_message', 'retry_receipt',
    'include_case', 'control_limit', 'expectation', 'trial_score', 'replay_result', 'judgment', 'evidence_ready', 'approval',
    'workflow_advances', 'settlement_action', 'initial_review_state', 'apply_review', 'review_validity',
    'review_valid', 'head_update', 'task_needs_review', 'finish_build',
    'launch_access_mode', 'resource_key', 'decide_request_key', 'decide_task_launch',
    'parent_authorized', 'launch_authorize', 'allow_build_intake',
    'post_signal', 'review_finding_signal', 'settled_signal', 'attach_run_evidence',
    'record_event_action', 'triage_finding', 'review_cursor_due', 'advance_review_cursor',
    'check_prevention_layer', 'proposal_eligibility', 'decide_proposal_action',
    'should_supersede_shipped', 'should_supersede_candidate', 'should_reopen_fix',
    'version_attributed_to_fix', 'finding_closed_by_fix', 'is_recurring', 'workflow_flagged',
    'class_needs_attention', 'finding_needs_triage', 'proposal_needs_attention',
    'lesson_priority', 'is_learning_evidence', 'scorecard_repeat_after_fix',
    'scorecard_workflow_fix_live', 'scorecard_incident_bucket', 'can_record_retest',
    'check_run_state', 'status_context_state', 'aggregate_ci', 'pull_mergeable_retry',
    'post_trust', 'post_is_mine', 'include_review_post', 'poll_step_outcome', 'poll_step_quiet',
    'wait_fault_action', 'decide_push', 'verify_push', 'decide_open_pull', 'decide_ready_pull', 'decide_merge_pull',
    'decide_comment', 'decide_reply', 'account_boundary',
    'effective_pause', 'decide_governance', 'decide_setup_governance',
    'snapshot_github_identity', 'snapshot_checkout_ready', 'snapshot_run_authorized',
    'snapshot_fast_path', 'snapshot_base_check', 'snapshot_publish_action',
    'machine_limits_valid', 'machine_preflight_state', 'machine_preflight_workers',
    'cache_path_eligible', 'cache_entry_protection', 'decide_cache_clean',
    'decide_tool_verify', 'audit_step_summary'];

function instantiate(file) {
    const instance = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file)));
    instance.exports.__wasm_call_ctors?.();
    if (functions.some(name => typeof instance.exports[name] !== 'function')) throw new Error('Missing decision export.');
    return instance.exports;
}

// Runtime callers, including the read-only dashboard, never invoke the compiler.
export function loadEngine() {
    try {
        return instantiate(artifact());
    } catch (cause) {
        throw new Error(`Missing, stale or invalid decision engine. Run node "${import.meta.filename}" to rebuild.`, { cause });
    }
}

if (process.argv[1] === import.meta.filename) {
    try {
        if (process.argv.length === 2) build(artifact());
        else if (process.argv.length !== 3 || process.argv[2] !== '--check') throw new Error('Usage: node build.mjs [--check]');
        loadEngine();
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

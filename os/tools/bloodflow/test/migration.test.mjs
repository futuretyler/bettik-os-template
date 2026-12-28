import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { bloodflow, here, home, ok } from './harness.mjs';

test('old automatic activations stay in history but cannot authorize the first run', () => {
    for (const name of ['unused', 'used', 'rollback']) {
        for (let i = 0; i < 2; i++) ok('add', name, '--file', here('patience.blood'));
    }
    const db = new DatabaseSync(join(home, 'bloodflow.sqlite'));
    db.exec(`DROP VIEW IF EXISTS approved_versions;
        DROP TABLE approvals;
        CREATE TABLE approvals (id INTEGER PRIMARY KEY, workflow TEXT NOT NULL, version INTEGER NOT NULL, at TEXT NOT NULL,
            FOREIGN KEY (workflow, version) REFERENCES versions (workflow, number)) STRICT;
        INSERT INTO approvals(workflow, version, at) SELECT workflow,number,created_at FROM versions ORDER BY workflow,number;
        INSERT INTO approvals(workflow, version, at) VALUES ('rollback',1,CURRENT_TIMESTAMP);
        INSERT INTO runs(id,workflow,version,input,status,started_at,ended_at)
          VALUES ('finished','used',2,'{}','completed',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
        PRAGMA user_version = 1;`);
    db.close();
    const versions = () => Object.fromEntries(ok('list').workflows.map(w => [w.name, w.activeVersion]));
    assert.deepEqual(versions(), { unused: null, used: 2, rollback: 1 });
    assert.equal(bloodflow('run', 'unused').error.reason, 'not_approved');
    assert.equal(ok('inspect', 'unused').workflow.automaticApprovals.length, 2);
    ok('approve', 'unused', '--version', '2');
    assert.equal(versions().unused, 2);
    assert.equal(ok('inspect', 'unused').workflow.approvals.length, 1);
});

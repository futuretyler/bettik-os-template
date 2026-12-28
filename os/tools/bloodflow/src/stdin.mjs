import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * `spawnSync` with a text on stdin. The text goes through a file and not through the `input` option: on macOS, Node
 * sometimes never sends the end of a large `input`, and the program then waits for it with no end.
 */
export function runWith(text, program, args, options) {
    const folder = mkdtempSync(join(tmpdir(), 'bloodflow-in-')), file = join(folder, 'in');
    writeFileSync(file, text);
    const stdin = openSync(file, 'r');
    // An open file stays readable after its name is gone, so a stop in the middle leaves nothing behind.
    rmSync(folder, { recursive: true });
    try { return spawnSync(program, args, { ...options, encoding: 'utf8', stdio: [stdin, 'pipe', 'pipe'] }); } finally { closeSync(stdin); }
}

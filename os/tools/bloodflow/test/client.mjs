// An agent client and a message client for tests. It logs each request. A text with "crash" in it makes it fail.
import { appendFileSync, readFileSync } from 'node:fs';

const request = JSON.parse(readFileSync(0, 'utf8'));
appendFileSync(process.argv[2], `${JSON.stringify(request)}\n`);
if ((request.prompt ?? request.text).includes('crash')) {
    console.error('the client crashed');
    process.exit(3);
}
if (request.prompt) console.log(JSON.stringify({ answer: { good: request.prompt.includes('sunny'), reason: `read ${request.prompt.length} characters` }, session: 'session-1', model: 'test' }));

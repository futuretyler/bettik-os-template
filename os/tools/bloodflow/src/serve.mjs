// The local server of the page. It listens on this computer only, and it accepts a change only from its own page.
import { createServer } from 'node:http';
import { Fault } from './fault.mjs';
import { faultPage, runPage, runsPage, workflowPage, workflowsPage } from './page.mjs';

const HEADERS = {
    'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'same-origin', 'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};
const LONGEST_FORM = 1024 * 1024;

async function formOf(request) {
    let text = '';
    for await (const part of request.setEncoding('utf8')) {
        text += part;
        if (text.length > LONGEST_FORM) throw new Fault('too_long', 'The text is too long.');
    }
    return new URLSearchParams(text);
}

/** `actions` does what a form asks for: `correct`, `answer` and `approve`. Each gives the path to show next. */
export function serve(app, port, actions) {
    const server = createServer(async (request, response) => {
        const reply = (status, body, more = {}) => response.writeHead(status, { ...HEADERS, ...more }).end(body);
        try {
            const own = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`];
            // Another site can point its own name at this computer, and it can send a form to it. The browser says who asks.
            if (!own.includes(request.headers.host)) return reply(403, faultPage('This address is not the address of bloodflow.'));
            const [kind, name, action] = new URL(request.url, `http://${request.headers.host}`).pathname.split('/').slice(1).map(decodeURIComponent);
            if (request.method === 'POST') {
                if (request.headers.origin !== `http://${request.headers.host}`) return reply(403, faultPage('This form did not come from the page of bloodflow.'));
                if (!actions[`${kind}/${action}`]) return reply(404, faultPage('This page does not exist.'));
                return reply(303, '', { location: await actions[`${kind}/${action}`](name, await formOf(request)) });
            }
            if (request.method !== 'GET') return reply(405, faultPage('The page reads and sends forms only.'));
            if (action !== undefined) return reply(404, faultPage('This page does not exist.'));
            if (kind === '' && name === undefined) return reply(200, runsPage(app));
            if (kind === 'runs' && name) return reply(200, runPage(app, name));
            if (kind === 'workflows') return reply(200, name ? workflowPage(app, name) : workflowsPage(app));
            return reply(404, faultPage('This page does not exist.'));
        } catch (error) {
            if (!(error instanceof Fault)) console.error(error);
            return reply(error instanceof Fault ? (error.reason === 'not_found' ? 404 : 400) : 500, faultPage(error.message));
        }
    });
    return new Promise((resolve, reject) => {
        server.once('error', (error) => reject(error.code === 'EADDRINUSE' ? new Fault('port_in_use', `Another program uses the port ${port}. Give another one with --port.`) : error));
        server.listen(port, '127.0.0.1', () => resolve(server));
    });
}

// Reject the entire note when it could expose credentials or a personal address.
// The Bloodflow redaction tests exercise these rules and lib/secrets.blood with the same examples.
const sensitive = [
    /-----BEGIN [A-Z ]*PRIVATE KEY|(?:AKIA|ASIA)[A-Z0-9]{16}/,
    /(?:gh[pousr]_|github_pat_|sk-|[sr]k_(?:live|test)_|xox[baprs]-|xapp-\d-|npm_|whsec_)[\w+/=-]{10,}/,
    /(?:AIza|hf_|glpat-|gsk_|lin_api_|dop_v1_|ya29\.|AGE-SECRET-KEY-1)[\w-]{16,}/,
    /\beyJ[\w-]+\.[\w-]+\.[\w-]+|\bSG\.[\w-]{16,}\.[\w-]{16,}/,
    /hooks\.slack\.com\/services\/|discord(?:app)?\.com\/api\/webhooks\//i,
    /\bbearer\s+[a-z0-9+/_.=-]{8,}|authorization["'\\]*:\s*["'\\]*(?:basic|bearer)\s+\S+/i,
    /cookie["'\\]*:[ \t]*["'\\]*[^\s="']+=[^\s;"'`]+/i,
    /(?:password|passwd|secret|private[_-]?key|api[_-]?key|token)[\w-]*["'`]?\s*[:=]\s*["'`]?(?![=$<*{\[]|https?:\/\/|(?:process|os|import)\.)[^\s"'`]{8,}/i,
    /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s/@<>$*{}\[\]]{3,}@/i,
    /(?<![a-z0-9._%+-])(?!git@github\.com:)[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i,
];

export function safeNote(value) {
    return value && (value.length > 4096 || sensitive.some(pattern => pattern.test(value))) ? null : value;
}

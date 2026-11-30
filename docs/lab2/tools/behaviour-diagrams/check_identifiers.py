#!/usr/bin/env python3
"""Checks that every code identifier written on the behaviour diagrams 03-06 exists in the code.

Extracts from each .puml (comment lines and PlantUML syntax removed):
  * REST routes  (GET|POST|PATCH|PUT|DELETE /api/v1/...)  -> matched against @Controller + @Get/... decorators
  * external URLs/paths (Atlassian, Jira REST, SPA routes) -> grep of the literal parts
  * identifiers: camelCase / PascalCase, snake_case, UPPER_CASE, called names `name(`
  * dotted names (card.moved, board.jiraProjectKey, ...), quoted literals ('TRANSITION_ISSUE', ...)
  * HTTP header names, multi-word error messages after an HTTP status
and greps the backend/frontend source (tests excluded) for each. Also checks that every source
file named in the .puml header comments exists. Prints a report; exit code 1 if anything is missing.
"""
import os
import re
import sys
from pathlib import Path

BE = Path(__file__).resolve().parents[4]
FE = Path(os.environ.get('FE_REPO', str(Path(__file__).resolve().parents[5] / '3-course-sd-lifecycle-fe')))
DIAGRAMS = [BE / 'docs/declarative' / f for f in (
    '03-sequence-jira-sync.puml', '04-state.puml', '05-sequence-oauth.puml', '06-sequence-realtime.puml')]

# Natural-language labels / product names that look like identifiers but are not code.
NATURAL = {
    'BoardSync', 'PostgreSQL', 'OAuth', 'JavaScript', 'TypeScript', 'NestJS', 'TypeORM', 'SocketIO',
    'SPA', 'JWT', 'PKCE', 'HMAC', 'WS', 'FR', 'UML', 'API', 'REST', 'HTTP', 'URL', 'UUID', 'GCM', 'AES',
    'ColumnType',  # checked below as identifier anyway
}
# Names of states that the state machine (04) itself defines; each is mapped in the diagram to a
# condition on real data (jiraIssueKey, sync_outbox.status), so they are labels, not code names.
DIAGRAM_STATE_NAMES = {'InSync', 'SyncPending', 'DeadLetter'}
NATURAL |= DIAGRAM_STATE_NAMES
PLANT_KEYWORDS = {
    'startuml', 'enduml', 'participant', 'actor', 'database', 'box', 'end', 'alt', 'else', 'opt', 'loop',
    'par', 'group', 'break', 'note', 'over', 'left', 'right', 'of', 'bottom', 'top', 'activate',
    'deactivate', 'autonumber', 'title', 'legend', 'endlegend', 'state', 'as', 'skinparam', 'theme',
    'choice', 'jira', 'outbox',
}


def source_files():
    files = []
    for root in (BE / 'src', FE / 'src'):
        for p in root.rglob('*'):
            if p.suffix not in ('.ts', '.tsx') or not p.is_file():
                continue
            name = p.name
            if '.spec.' in name or '.test.' in name or name == 'api.generated.ts' or name.endswith('.d.ts'):
                continue
            files.append(p)
    return files


FILES = source_files()
CORPUS = '\n'.join(p.read_text(encoding='utf-8') for p in FILES)
CORPUS_LOWER = CORPUS.lower()


def found(pattern, flags=0):
    return re.search(pattern, CORPUS, flags) is not None


def controller_routes():
    routes = set()
    for p in FILES:
        if not p.name.endswith('.controller.ts'):
            continue
        text = p.read_text(encoding='utf-8')
        m = re.search(r"@Controller\(\s*'([^']*)'\s*\)", text)
        prefix = m.group(1) if m else ''
        for mm in re.finditer(r"@(Get|Post|Patch|Put|Delete)\(\s*(?:'([^']*)')?\s*\)", text):
            path = '/'.join(s for s in (prefix, mm.group(2) or '') if s)
            routes.add(f"{mm.group(1).upper()} /{path}")
    return routes


ROUTES = controller_routes()


def strip_plantuml(text):
    """Text of a diagram that a reader sees, without comments, skinparams and aliases."""
    aliases = set(re.findall(r'\bas\s+(\w+)', text))
    out = []
    in_skin = 0
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("'") or s.startswith('!') or s.startswith('@'):
            continue
        if s.startswith('skinparam'):
            if s.endswith('{'):
                in_skin += 1
            continue
        if in_skin:
            if s == '}':
                in_skin -= 1
            continue
        s = re.sub(r'\bas\s+\w+', ' ', s)
        s = re.sub(r'<<\w+>>', ' ', s)
        s = re.sub(r'#[0-9A-Fa-f]{6}', ' ', s)
        s = re.sub(r'</?(b|size:\d+|back:[^>]*)>', ' ', s)
        out.append(s)
    body = '\n'.join(out)
    for a in sorted(aliases, key=len, reverse=True):
        body = re.sub(rf'(?<![\w.\'"/{{:]){re.escape(a)}(?![\w\'"}}])', ' ', body)
    # a participant name broken over two lines ("JiraStatusSync\\nListener") is one identifier
    body = re.sub(r'\b([a-z]\w*[A-Z]\w*|[A-Z][a-z]+[A-Z]\w*)\\n([A-Z])', r'\1\2', body)
    return body.replace('\\n', ' ')


def header_paths(text):
    paths = set()
    for line in text.splitlines():
        if line.strip().startswith("'"):
            paths.update(re.findall(r'(src/[\w./-]+\.tsx?)', line))
    return paths


def check_header_paths(text):
    results = []
    for rel in sorted(header_paths(text)):
        ok = (BE / rel).exists() or (FE / rel).exists()
        results.append(('file', rel, ok))
    return results


def placeholder_regex(literal):
    """'board:{boardId}' -> regex matching board:${boardId} / board:{boardId}; '…' is a wildcard."""
    parts = re.split(r'(\{[^}]*\}|…|\.\.\.)', literal)
    rx = ''
    for part in parts:
        if not part:
            continue
        if part.startswith('{') or part in ('…', '...'):
            rx += r'(?:\$\{[^}]*\}|\{[^}]*\}|:\w+|[^\s\'"`]*)'
        else:
            rx += re.escape(part)
    return rx


def check_routes(body):
    results = []
    for method, path in re.findall(r'\b(GET|POST|PATCH|PUT|DELETE)\s+(/api/v1/[^\s?,)]+)', body):
        norm = re.sub(r'^/api/v1', '', path).rstrip('.')
        norm = re.sub(r'\{(\w+)\}', r':\1', norm)
        cand = f'{method} {norm}'
        ok = cand in ROUTES or any(
            r.split(' ')[0] == method and re.fullmatch(re.sub(r':\w+', r'(?::\\w+|\\{\\w+\\})', re.escape(r.split(' ')[1]).replace('\\:', ':')), norm)
            for r in ROUTES)
        results.append(('route', cand, ok))
    # routes mentioned without a method (e.g. "GET .../requeue, POST .../requeue-dead" second item)
    for path in re.findall(r'(?<![A-Z] )(/api/v1/[^\s?,)]+)', body):
        norm = re.sub(r'^/api/v1', '', path)
        ok = any(r.split(' ')[1] == norm for r in ROUTES)
        results.append(('route', norm, ok))
    return results


EXTERNAL = {
    # literal on the diagram -> regex that must be found in the code
    'https://auth.atlassian.com/authorize': r"auth\.atlassian\.com'|/authorize`",
    'auth.atlassian.com': r'https://auth\.atlassian\.com',
    'api.atlassian.com': r'api\.atlassian\.com',
    '/oauth/token/accessible-resources': r'/oauth/token/accessible-resources',
    '/oauth/token': r'/oauth/token`',
    '/authorize': r'/authorize`',
    '/rest/api/3': r'/rest/api/3`',
    '/ex/jira/{cloudId}/rest/api/3/webhook': [r"/ex/jira/\$\{[^}]*cloudId[^}]*\}/rest/api/3`", r"path: '/webhook'"],
    '/issue/{key}?fields=status': r'\?fields=status`',
    '/issue/{key}/transitions': r'/transitions`',
    '/issue/{key}/comment': r'/comment`',
    '/jira/callback': r"path=\"/jira/callback\"",
    '/realtime': r"namespace: '/realtime'|/realtime`",
}


def check_external(body):
    results = []
    for lit, rx in EXTERNAL.items():
        if lit in body:
            rxs = rx if isinstance(rx, list) else [rx]
            results.append(('external', lit, all(found(r) for r in rxs)))
    return results


def check_headers(body):
    results = []
    for h in sorted(set(re.findall(r'\b(X-[A-Za-z-]+)', body))):
        results.append(('header', h, h.lower() in CORPUS_LOWER))
    if 'Authorization' in body:
        results.append(('header', 'Authorization', 'authorization' in CORPUS_LOWER))
    return results


def check_quoted(body):
    results = []
    for lit in sorted(set(re.findall(r"'([^'\n]{1,80})'", body))):
        if not re.search(r'[A-Za-z]', lit):
            continue
        rx = placeholder_regex(lit)
        ok = found(rf"['\"`]{rx}") or found(rf"{rx}['\"`]")
        results.append(('literal', f"'{lit}'", ok))
    return results


EVENT_RX = re.compile(r'\b(card|board|notification|member|jira|auth)\.(?:[a-z]+\.)*[a-z]+\b')


def check_dotted(body):
    results = []
    seen = set()
    for m in re.finditer(r'(?<![\w/@.-])((?:[A-Za-z_$][\w$]*\.)+[A-Za-z_$][\w$]*)(?![\w.-]*(?:\.com|/))', body):
        chain = m.group(1)
        if chain in seen or re.search(r'\.(com|ts|tsx|md)$', chain) or chain.startswith('api.atlassian'):
            continue
        seen.add(chain)
        if EVENT_RX.fullmatch(chain) and chain.split('.')[0] in ('card', 'board', 'notification', 'member', 'jira', 'auth') and chain.split('.')[1][0].islower() and all(s.islower() for s in chain.split('.')):
            # event / notification type literal: must exist exactly as a string
            ok = found(rf"['\"`]{re.escape(chain)}['\"`]") or found(rf"\b{re.escape(chain)}\b")
            results.append(('event/dotted', chain, ok))
            continue
        if found(rf'\b{re.escape(chain)}\b'):
            results.append(('dotted', chain, True))
            continue
        segs = chain.split('.')
        ok = all(found(rf'\b{re.escape(s)}\b') for s in segs)
        owner = class_file(segs[0])
        if owner is not None and len(segs) == 2:
            # Class.method: the method must be declared in that class's file
            ok = ok and re.search(rf'(?<![\w$.]){re.escape(segs[1])}\s*(?:<[^>]*>)?\(', owner) is not None
            results.append(('class.method', chain, ok))
            continue
        results.append(('dotted(segments)', chain, ok))
    return results


def class_file(name):
    for p in FILES:
        text = p.read_text(encoding='utf-8')
        if re.search(rf'\bclass\s+{re.escape(name)}\b', text):
            return text
    return None


def is_codeish(tok):
    if tok in NATURAL or tok.lower() in PLANT_KEYWORDS and tok.islower():
        return False
    if '_' in tok and re.search(r'[A-Za-z]', tok):
        return True
    if re.search(r'[a-z][A-Z]', tok):  # camelCase / PascalCase with an inner capital
        return True
    return False


def check_identifiers(body):
    results = []
    toks = set(re.findall(r'(?<![\w$])[A-Za-z_$][\w$]*', body))
    for t in sorted(toks):
        if not is_codeish(t):
            continue
        results.append(('identifier', t, found(rf'(?<![\w$]){re.escape(t)}(?![\w$])')))
    calls = set(re.findall(r'(?<![\w$.])([a-z][\w$]*)\(', body))
    calls |= set(re.findall(r'\.([a-z][\w$]*)\(', body))
    for c in sorted(calls):
        ok = found(rf'(?<![\w$]){re.escape(c)}\s*(?:<[^>]*>)?\s*\(')
        results.append(('call', f'{c}()', ok))
    return results


def check_messages(body):
    results = []
    for msg in re.findall(r'\b(?:40[0-9]|502)\s+([A-Z][a-z]+(?: [a-zA-Z]+){2,})', body):
        results.append(('message', msg, msg in CORPUS))
    return results


def check_fe_texts(body):
    results = []
    for lit in ('Connect Jira', 'Connected to'):
        if lit in body:
            results.append(('ui-text', lit, lit in CORPUS))
    return results


def main():
    total_missing = 0
    total = 0
    for d in DIAGRAMS:
        text = d.read_text(encoding='utf-8')
        body = strip_plantuml(text)
        results = []
        results += check_header_paths(text)
        results += check_routes(body)
        results += check_external(body)
        results += check_headers(body)
        results += check_quoted(body)
        results += check_dotted(body)
        results += check_identifiers(body)
        results += check_messages(body)
        results += check_fe_texts(body)
        uniq = {}
        for kind, item, ok in results:
            key = (kind, item)
            uniq[key] = uniq.get(key, True) and ok
        missing = [k for k, ok in uniq.items() if not ok]
        total += len(uniq)
        total_missing += len(missing)
        print(f'== {d.name}: {len(uniq)} items checked, not found: {len(missing)}')
        by_kind = {}
        for (kind, _), _ok in uniq.items():
            by_kind[kind] = by_kind.get(kind, 0) + 1
        print('   ' + ', '.join(f'{k}={v}' for k, v in sorted(by_kind.items())))
        for kind, item in missing:
            print(f'   NOT FOUND [{kind}] {item}')
        if '-v' in sys.argv:
            for (kind, item), ok in sorted(uniq.items()):
                print(f'   {"ok " if ok else "MISS"} [{kind}] {item}')
    print(f'TOTAL: {total} items checked across {len(DIAGRAMS)} diagrams, not found: {total_missing}')
    print('Exceptions, not checked: natural-language/product words: ' + ', '.join(sorted(NATURAL - DIAGRAM_STATE_NAMES - {"ColumnType"})))
    print('Exceptions, not checked: state names defined by diagram 04: ' + ', '.join(sorted(DIAGRAM_STATE_NAMES)))
    return 1 if total_missing else 0


if __name__ == '__main__':
    sys.exit(main())

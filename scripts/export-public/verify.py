"""Checks an exported repository before it goes anywhere. Exits 1 if any check fails.

  python3 -I verify.py <export-repo> <source-bare-repo> <work-dir>

Configuration comes from $EXPORT_PUBLIC_CONFIG (see rewrite.py). The report never prints a
matched phrase, only which rule matched (file:line) and where, so it can be pasted anywhere.
"""

import json
import os
import re
import subprocess
import sys
import threading
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import home_paths  # noqa: E402
import rewrite  # noqa: E402

EMAIL = re.compile(rb'[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}')
NOT_EMAIL_TLDS = {b'png', b'jpg', b'jpeg', b'gif', b'svg', b'webp', b'pdf', b'ico', b'icns'}
FIXTURE_DOMAINS = (b'example.com', b'example.org', b'example.net', b'.example', b'.invalid',
                   b'.test', b'.local', b'.localhost', b'users.noreply.github.com')
AUTOLINK = re.compile(rb'(?<![&\w])#\d+\b|\bGH-\d+\b', re.I)

failures = []


def git(repo, *args, env=None):
    return subprocess.run(['git', '-C', repo, *args], capture_output=True, check=True,
                          env=env).stdout


def check(name, ok, detail=''):
    print(f"{'PASS' if ok else 'FAIL'}  {name}{': ' + detail if detail else ''}")
    if not ok:
        failures.append(name)


def objects(repo, ids=None):
    """Yield (oid, type, data) for the given ids, or for every object in the store."""
    args = ['git', '-C', repo, 'cat-file']
    args += ['--batch'] if ids is not None else ['--batch-all-objects', '--batch', '--unordered']
    p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def feed():
        if ids is not None:
            p.stdin.write(b''.join(i + b'\n' for i in ids))
        p.stdin.close()

    threading.Thread(target=feed, daemon=True).start()
    while True:
        head = p.stdout.readline()
        if not head:
            break
        oid, kind, size = head.split()
        data = p.stdout.read(int(size))
        p.stdout.read(1)
        yield oid, kind, data
    p.wait()


def load_list(path):
    if not os.path.exists(path):
        return []
    with open(path, 'rb') as f:
        return [(line.rstrip(b'\r'), f'{os.path.basename(path)}:{n}')
                for n, line in enumerate(f.read().split(b'\n'), 1)
                if line.strip() and not line.startswith(b'#')]


def main():
    export, source, work = sys.argv[1:4]
    c = rewrite.config()
    me = f"{c['name']} <{c['email']}>".encode()
    maps = c['maps_dir']

    # 1. refs: main only, no remote to push to, and the guard hook in place
    # (--check-clone: a fresh clone of what was published, so origin's main may be there too)
    published = os.environ.get('EXPORT_PUBLIC_PUBLISHED') == '1'
    refs = git(export, 'for-each-ref', '--format=%(refname)').split()
    ok_refs = {b'refs/heads/main'}
    if published:
        ok_refs |= {b'refs/remotes/origin/main', b'refs/remotes/origin/HEAD'}
    check('only main', set(refs) <= ok_refs and b'refs/heads/main' in refs,
          ' '.join(r.decode() for r in refs))
    check('no refs/pull, tags or notes', not any(r.startswith((b'refs/pull/', b'refs/tags/',
                                                                b'refs/notes/')) for r in refs))
    if not published:
        remotes = git(export, 'remote').split()
        check('no remotes', remotes == [], ' '.join(r.decode() for r in remotes))
        hooks = git(export, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks').strip()
        check('pre-push guard installed and in effect',
              os.access(os.path.join(hooks.decode(), 'pre-push'), os.X_OK))

    # 2. identities: every author, committer and trailer
    people = Counter(git(export, 'log', '--all', '--format=%an <%ae>%n%cn <%ce>').splitlines())
    print('      authors and committers:', ', '.join(
        f"{k.decode() if k == me else '(another identity)'} x{v}" for k, v in people.items()))
    check('every author and committer is the publishing identity', set(people) == {me})
    trailers = Counter()
    for m in rewrite.TRAILER.finditer(git(export, 'log', '--all', '--format=%B')):
        trailers[m.group(0).strip()] += 1
    bad = [t for t in trailers if not (t.lower().endswith(b'<' + c['email'].lower().encode() + b'>')
                                       or any(t.lower().endswith(b'<' + e + b'>')
                                              for e in rewrite.AI_TRAILER_EMAILS))]
    for t, n in sorted(trailers.items()):
        # an identity that should not be there is counted, not printed
        print(f"      trailer x{n}: {'(another identity)' if t in bad else t.decode()}")
    check('no trailer names anyone but the publishing identity or the AI co-author',
          not bad, f'{len(bad)} other')

    # 3 and 4. every object in the store: emails and forbidden phrases
    reach = {}
    for line in git(export, 'rev-list', '--all', '--objects').splitlines():
        oid, _, path = line.partition(b' ')
        reach.setdefault(oid, path)
    allowed = {e.lower() for e, _ in load_list(os.path.join(maps, 'emails-allowed.txt'))}
    allowed.add(c['email'].lower().encode())
    allowed |= rewrite.AI_TRAILER_EMAILS
    insensitive = [(p.lower(), i) for p, i in load_list(os.path.join(maps, 'forbidden.txt'))]
    insensitive += [(p.lower(), f'generated:{i}') for p, i in load_list(c['generated_forbidden'])]
    sensitive = load_list(os.path.join(maps, 'forbidden-case.txt'))
    sensitive += [(p, f'notes:{i}') for p, i in load_list(c['notes_lines'])]
    print(f'      phrases searched: {len(insensitive)} any case, {len(sensitive)} exact '
          f'({len(load_list(c["notes_lines"]))} of them lines of the removed owner notes)')
    def safe(path):
        """A path for the report, unless it holds a phrase it must not print."""
        low = path.lower()
        if any(p in low for p, _ in insensitive) or any(p in path for p, _ in sensitive):
            return '(path withheld: it matches a rule)'
        return path.decode(errors='replace')

    hits = defaultdict(set)
    emails = defaultdict(set)
    counts = Counter()
    for oid, kind, data in objects(export):
        counts[kind] += 1
        where = f'{kind.decode()} {oid[:10].decode()} {safe(reach.get(oid) or b"(unreachable)")}'
        low = data.lower()
        for p, i in insensitive:
            if p in low:
                hits[i].add(where)
        for p, i in sensitive:
            if p in data:
                hits[i].add(where)
        for m in EMAIL.finditer(data):  # binary blobs too: the rules don't rewrite them
            e = m.group(0).lower().rstrip(b'.')
            if e.rsplit(b'.', 1)[-1] in NOT_EMAIL_TLDS or e in allowed:
                continue
            if e.split(b'@', 1)[1].endswith(FIXTURE_DOMAINS):
                continue
            emails[e].add(where)
    print('      objects searched:', ', '.join(f'{v} {k.decode()}s' for k, v in counts.items()),
          '(git cat-file --batch-all-objects: reachable or not, blobs, trees, commits)')
    for i, wheres in sorted(hits.items()):
        print(f'      {i}: {len(wheres)} objects, e.g. {sorted(wheres)[0]}')
    check('no forbidden phrase in any blob, path, commit message or identity', not hits,
          f'{sum(len(w) for w in hits.values())} matches')
    for e, wheres in sorted(emails.items()):
        print(f'      email not on the fixture list ({len(wheres)} objects, e.g. {sorted(wheres)[0]})')
    check('no email address but fixtures and the publishing identity', not emails,
          f'{len(emails)} other')

    # 5. commit messages: nothing GitHub will turn into a link to a new, unrelated issue
    refs_left = AUTOLINK.findall(git(export, 'log', '--all', '--format=%B'))
    check('no #123 or GH-123 left in commit messages', not refs_left, f'{len(refs_left)} left')

    # 6. no home folder path (/Users/<name>) in origin/main's files. The rewrite maps only this
    # Mac's user name, so another account name would go out as it is: fix it on main instead.
    tip = os.path.join(work, 'source-tip')
    homes = home_paths.scan(tip)
    for rel, n in homes:
        print(f'      home folder path: {safe(rel.encode())}:{n}')
    check("no home folder path in origin/main's files (use ~/ or /Users/sam)", not homes,
          f'{len(homes)} found')

    # 7. gitleaks: nothing in history that is not also in origin/main's tree
    def leaks(args, out):
        subprocess.run(['gitleaks', *args, '--no-banner', '--log-level', 'error',
                        '--report-format', 'json', '--report-path', out, '--exit-code', '0'],
                       check=True)
        with open(out, encoding='utf-8') as f:
            found = json.load(f) or []
        os.remove(out)  # unredacted: holds the matched values
        return found
    base = leaks(['dir', tip], os.path.join(work, 'leaks-tip.json'))
    hist = leaks(['git', '--log-opts=--all', export], os.path.join(work, 'leaks-export.json'))
    known = {f['Secret'] for f in base}
    new = [f for f in hist if f['Secret'] not in known]
    print(f"      gitleaks: {len(hist)} findings in the export's history "
          f'({len({f["Secret"] for f in hist})} distinct values); origin/main tree: {len(base)}')
    for f in new:
        print(f"      only in history: {f['RuleID']} {safe(f['File'].encode())}:{f['StartLine']} "
              f"{f['Commit'][:10]}")
    check('gitleaks: every finding is also in origin/main\'s tree (known fixtures)', not new,
          f'{len(new)} new')

    # 8. the tip: origin/main's tree with the rules applied, byte for byte
    def tree(repo, rev):
        out = {}
        for e in git(repo, 'ls-tree', '-r', '-z', '--full-tree', rev).split(b'\0'):
            if e:
                meta, path = e.split(b'\t', 1)
                mode, _, oid = meta.split()
                out[path] = (mode, oid)
        return out
    src, exp = tree(source, 'main'), tree(export, 'main')
    check('same paths and modes as origin/main', set(src) == set(exp) and
          all(src[p][0] == exp[p][0] for p in src),
          f'{len(set(src) ^ set(exp))} paths differ')
    src_data = {oid: d for oid, _, d in objects(source, [v[1] for v in src.values()])}
    exp_data = {oid: d for oid, _, d in objects(export, [v[1] for v in exp.values()])}
    changed, wrong = [], []
    for p in sorted(set(src) & set(exp)):
        a, b = src_data[src[p][1]], exp_data[exp[p][1]]
        if src[p][0] == b'160000':
            continue
        if rewrite.rewrite_blob(a) != b:
            wrong.append(p)
        elif a != b:
            changed.append(p)
            old, new = a.split(b'\n'), b.split(b'\n')
            n = sum(1 for x, y in zip(old, new) if x != y) + abs(len(old) - len(new))
            print(f'      changed by a rule: {safe(p)} ({n} lines)')
    for p in wrong:
        print(f'      differs from the rules: {safe(p)}')
    check("tip is origin/main's tree, changed only by the rules", not wrong,
          f'{len(changed)} files changed by rules, {len(wrong)} otherwise')

    with open(os.path.join(work, 'paths.txt'), 'wb') as f:
        paths = set(git(export, 'log', '--all', '--name-only', '--format=').splitlines())
        f.write(b''.join(p + b'\n' for p in sorted(paths) if p))
    print('FAILED: ' + '; '.join(failures) if failures else 'ALL CHECKS PASSED')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())

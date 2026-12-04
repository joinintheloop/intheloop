"""Generates what the export needs from the repository itself, next to the private maps.

  python3 -I maps.py <source-bare-repo> <work-dir>   (settings in $EXPORT_PUBLIC_SETTINGS)

Writes into <work-dir>: config.json (read by rewrite.py and verify.py), the owner-notes
pointer, the old notes' lines (searched for, never printed), generated rules (home paths,
the workers.dev address) and generated forbidden phrases (identity names and emails).
Prints counts only, never a name or a phrase.
"""

import json
import os
import re
import subprocess
import sys

NOTES = 'docs/brain/owner-notes.md'
WORKERS = re.compile(rb'[a-z0-9-]+\.([a-z0-9-]+)\.workers\.dev')
TRAILER = re.compile(rb'^[A-Za-z][A-Za-z-]*-by:[ \t]*(.*?)[ \t]*<([^>]*)>[ \t]*$', re.M | re.I)


def git(repo, *args):
    return subprocess.run(['git', '-C', repo, *args], capture_output=True, check=True).stdout


def main():
    source, work = sys.argv[1:3]
    s = json.loads(os.environ['EXPORT_PUBLIC_SETTINGS'])
    me_name, me_email = s['name'].encode(), s['email'].encode().lower()

    def path(name):
        return os.path.join(work, name)

    # the pointer that replaced the owner's notes, and every line the notes ever had
    pointer = git(source, 'show', f'main:{NOTES}')
    with open(path('notes-pointer.md'), 'wb') as f:
        f.write(pointer)
    keep = {line.strip() for line in pointer.split(b'\n')}
    lines = set()
    for c in git(source, 'log', '--format=%H', 'main', '--', NOTES).split():
        try:
            old = git(source, 'show', f'{c.decode()}:{NOTES}')
        except subprocess.CalledProcessError:
            continue
        lines |= {x.strip() for x in old.split(b'\n') if len(x.strip()) >= 30}
    lines -= keep
    with open(path('notes-lines.txt'), 'wb') as f:
        f.write(b''.join(x + b'\n' for x in sorted(lines)))

    # identities on main: authors, committers and trailers
    people = set()
    for line in git(source, 'log', 'main', '--format=%an%x00%ae%n%cn%x00%ce').splitlines():
        n, _, e = line.partition(b'\0')
        people.add((n.strip(), e.strip().lower()))
    for m in TRAILER.finditer(git(source, 'log', 'main', '--format=%B')):
        people.add((m.group(1).strip(), m.group(2).strip().lower()))
    forbid = set()
    for n, e in people:
        bot = n.startswith((b'Claude', b'GitHub')) or e in (b'noreply@anthropic.com',
                                                            b'noreply@github.com')
        if bot:
            continue
        if b' ' in n and n != me_name:  # a full name; its last word too
            forbid.add(n)
            if len(n.split()[-1]) >= 4:
                forbid.add(n.split()[-1])
        if e != me_email and b'noreply' not in e and b'.' in e.partition(b'@')[2]:
            forbid.add(e)
    print(f'      identities on main before: {len(people)} distinct '
          f'({len(forbid)} names or addresses to keep out of every file and message)')

    # the workers.dev account and the home folder's user name
    accounts = set()
    found = subprocess.run(['git', '-C', source, 'grep', '-h', '-o', '-I', '-E',
                            r'[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev', 'main'], capture_output=True)
    if found.returncode > 1:  # 1 is "no match"
        raise SystemExit(found.stderr.decode())
    for line in found.stdout.splitlines():
        m = WORKERS.fullmatch(line)
        if m:
            accounts.add(m.group(1))
    user = s['home_user'].encode()
    rules = [b'regex:/Users/' + re.escape(user) + rb'(?![A-Za-z0-9_-])==>/Users/sam',
             b'regex:-Users-' + re.escape(user) + b'-==>-Users-sam-']
    for a in sorted(accounts):
        rules += [b'regex:https?://[a-z0-9-]+\\.' + re.escape(a) + b'\\.workers\\.dev==>https://'
                  + s['site_host'].encode(),
                  b'regex:[a-z0-9-]+\\.' + re.escape(a) + b'\\.workers\\.dev==>'
                  + s['site_host'].encode()]
        forbid.add(a)
    forbid |= {b'/Users/' + user, b'-Users-' + user + b'-'}
    print(f'      workers.dev accounts: {len(accounts)}, moved to {s["site_host"]}')
    with open(path('generated-rules.txt'), 'wb') as f:
        f.write(b''.join(r + b'\n' for r in rules))
    with open(path('generated-forbidden.txt'), 'wb') as f:
        f.write(b''.join(x + b'\n' for x in sorted(forbid)))

    # pull request numbers, so "#123" becomes "old PR 123" or "old issue 123"
    prs = sorted({int(m) for m in re.findall(rb'refs/pull/(\d+)/head', subprocess.run(
        ['git', 'ls-remote', s['source'], 'refs/pull/*/head'], capture_output=True,
        check=True).stdout)})
    print(f'      pull requests in the source: {len(prs)}')

    maps = s['maps_dir']
    config = {
        'name': s['name'], 'email': s['email'], 'source_slug': s['slug'], 'maps_dir': maps,
        'pr_numbers': prs, 'notes_pointer': path('notes-pointer.md'),
        'notes_lines': path('notes-lines.txt'),
        'generated_forbidden': path('generated-forbidden.txt'),
        'blob_rule_files': [os.path.join(maps, 'replace.txt'), path('generated-rules.txt')],
        'message_rule_files': [os.path.join(maps, 'messages.txt')],
    }
    with open(path('config.json'), 'w', encoding='utf-8') as f:
        json.dump(config, f, indent=1)


if __name__ == '__main__':
    main()

"""Finds home folder paths (/Users/<name>/...) in files. Exits 1 if any is found.

  python3 -I home_paths.py <root> [file ...]

With files, checks those (relative to <root>); without, every file under <root>. Placeholder
names (/Users/sam, /Users/you, ...) are allowed: tests and docs use them on purpose. Anything
else is someone's real account name, so the report gives file:line and never the name.
"""

import os
import re
import sys

HOME = re.compile(rb'/Users/([A-Za-z0-9._-]+)')
PLACEHOLDERS = {b'sam', b'you', b'me', b'x', b'name', b'NAME', b'Shared', b'USER', b'user',
                b'someone', b'example'}


def scan(root, files=None):
    """Return [(path, line)] for every home path that isn't a placeholder."""
    if files is None:
        files = []
        for d, dirs, names in os.walk(root):
            dirs[:] = [x for x in dirs if x != '.git']
            files += [os.path.relpath(os.path.join(d, n), root) for n in names]
    hits = []
    for rel in sorted(files):
        path = os.path.join(root, rel)
        if os.path.islink(path) or not os.path.isfile(path):
            continue
        with open(path, 'rb') as f:
            data = f.read()
        for n, line in enumerate(data.split(b'\n'), 1):
            if any(m.group(1) not in PLACEHOLDERS for m in HOME.finditer(line)):
                hits.append((rel, n))
    return hits


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    hits = scan(sys.argv[1], sys.argv[2:] or None)
    for rel, n in hits:
        print(f'home folder path: {rel}:{n}')
    sys.exit(1 if hits else 0)


if __name__ == '__main__':
    main()

#!/usr/bin/env python3
"""Pin the Clerk SwiftPM requirement to a revision.

The local mirror's 1.8.0 tag moves as the vendored manifest changes, and Xcode
keeps a recorded revision in Package.resolved; a moving tag then fails resolution
with "does not match previously recorded value". A revision pin has no such
conflict.
"""

import re
import sys

path, revision = sys.argv[1], sys.argv[2]
source = open(path).read()
pattern = re.compile(
    r"requirement = \{\s*kind = exactVersion;\s*version = 1\.8\.0;\s*\};"
)
replacement = (
    "requirement = {\n\t\t\t\tkind = revision;\n"
    f"\t\t\t\trevision = {revision};\n\t\t\t}};"
)
patched, count = pattern.subn(replacement, source)
if count:
    open(path, "w").write(patched)
print(f"clerk revision pin: {count} replacement(s)")

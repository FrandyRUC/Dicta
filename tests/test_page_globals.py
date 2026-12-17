"""The page's scripts share one global scope: a name declared at the top level of
two of them stops the second from loading at all."""
import re
from pathlib import Path

STATIC = Path(__file__).parent.parent / "static"
TOP = re.compile(r"^(?:const|let|var|function|async function|class)\s+([A-Za-z_$][\w$]*)", re.M)


def test_no_name_declared_twice():
    seen = {}
    clashes = []
    for path in sorted(STATIC.glob("*.js")):
        for name in TOP.findall(path.read_text(encoding="utf-8")):
            if name in seen and seen[name] != path.name:
                clashes.append(f"{name}: {seen[name]} and {path.name}")
            seen.setdefault(name, path.name)
    assert not clashes, clashes

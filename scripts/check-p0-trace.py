"""Join each P0 issue and upgrade fixture to a mandatory test and a source assertion."""
import ast
from collections import Counter
from functools import cache
from pathlib import Path
import re
import runpy

from fault_verdict import REQUIRED as FAULTS
from upgrade_verdict import CASES as HISTORY

ROOT = Path(__file__).resolve().parents[1]
BLOOD = runpy.run_path(str(ROOT / "scripts/check-core-verdict.py"))
CASES = {f"C{i:03}" for i in [*range(1, 71), 96, 98, 99, 100]}
UPGRADES = {f"U{i:02}" for i in range(1, 13)}


def require(ok, message):
    if not ok:
        raise ValueError(message)


# Independent entry points for the Python campaigns. Some groups share a module.
PYTHON_CASES = {
    "fault/active_wake": ("scripts/fault_race.py", "active_wake"),
    "fault/wait_registration": ("scripts/fault_race.py", "wait_registration"),
    "fault/three_way": ("scripts/fault_race.py", "three_way"),
    "fault/catalogue": ("scripts/fault_catalogue.py", "catalogue"),
    "fault/payment_commit": ("scripts/fault_commit.py", "interrupted_payment"),
    "fault/compensation": ("scripts/fault_compensation.py", "compensate"),
    "fault/journal": ("scripts/fault_transactions.py", "Expected.verify"),
    "fault/completion": ("scripts/fault_boundaries.py", "completion"),
    "fault/children": ("scripts/fault_boundaries.py", "children"),
    "fault/lease_boundary": ("scripts/fault_expiry.py", "historical_expiry"),
    "fault/retry-and-lease": ("scripts/fault_retry.py", "retry_and_lease"),
    "fault/legacy_collision": ("scripts/fault_collision.py", "legacy_collision"),
    "fault/submission": ("scripts/fault_submission.py", "submission"),
    "history/upgrade": ("scripts/test-journal-upgrade.py", "__main__"),
    "history/protocol": ("scripts/definition-protocol.py", "verify_protocol"),
    "history/old": ("docs/core-tickets/upgrade-probes/old_pool.py", "probe"),
    "history/pre": ("docs/core-tickets/upgrade-probes/pre_send.py", "probe"),
    "history/migration": ("docs/core-tickets/upgrade-probes/migration.py", "run"),
    "history/relay": ("docs/core-tickets/upgrade-probes/late_sender.py", "probe"),
}


def reachable(graph, start):
    pending, visited = [start], set()
    while pending:
        name = pending.pop()
        if name in graph and name not in visited:
            visited.add(name)
            pending.extend(graph[name])
    return visited


@cache
def python_witnesses(text, entry):
    tree = ast.parse(text)
    functions = {}
    for item in tree.body:
        if isinstance(item, ast.FunctionDef):
            functions[item.name] = item
        elif isinstance(item, ast.ClassDef):
            for method in item.body:
                if isinstance(method, ast.FunctionDef):
                    functions[f"{item.name}.{method.name}"] = method
        elif isinstance(item, ast.If) and ast.unparse(item.test) == "__name__ == '__main__'":
            functions["__main__"] = item
    graph = {}
    for name, node in functions.items():
        graph[name] = {n.func.id for n in ast.walk(node)
                       if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}
        # The protocol driver iterates a tuple of named probes.
        for loop in ast.walk(node):
            if (isinstance(loop, ast.For) and isinstance(loop.iter, ast.Tuple)
                    and isinstance(loop.target, ast.Name)
                    and any(isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
                            and n.func.id == loop.target.id for n in ast.walk(loop))):
                graph[name].update(n.id for n in loop.iter.elts if isinstance(n, ast.Name))
    return Counter(ast.unparse(n.test) for name in reachable(graph, entry)
                   for n in ast.walk(functions[name]) if isinstance(n, ast.Assert))


def blood_names(label):
    paired = [s for s in BLOOD["STORE_CASES"] if s.startswith(label)]
    if paired:
        require(len(paired) == 1, f"Ambiguous store selection {label}")
        return {store: f"flatline.store.{store}.{store} {paired[0]}" for store in ("sqlite", "pg")}
    matches = [s for s in BLOOD["REQUIRED"]["sqlite"] if label in s]
    require(len(matches) == 1, f"Missing or ambiguous selection {label}")
    return {"sqlite": matches[0]}


@cache
def blood_fixtures(read):
    # Only the top-level tests and ordinary helper declarations used by this
    # register. Unknown forms must fail closed instead of matching a whole file.
    bodies, graph = {}, {}
    for directory in ("packages/stores", "packages/runner", "apps/demo"):
        for path in (ROOT / directory).rglob("*.blood"):
            source = str(path.relative_to(ROOT))
            text = read(source)
            namespace = re.search(r"^namespace ([\w.]+)", text, re.M)
            if not namespace:
                continue
            for block in re.finditer(r'^(?:test "([^"]+)"|(?:pub|priv) fn (\w+)\().*?^\}$', text, re.M | re.S):
                name = namespace[1] + "." + (block[1] or block[2])
                body = block[0]
                bodies[name] = (source, body)
                code = re.sub(r'//[^\n]*|""".*?"""|"(?:\\.|[^"\\])*"', '', body, flags=re.S)
                graph[name] = {call if "." in call else namespace[1] + "." + call
                               for call in re.findall(r'\b([\w.]+)\s*\(', code)}
    return bodies, graph


@cache
def witnesses(label, source, read):
    if label.startswith(("fault/", "history/")):
        campaign = FAULTS if label.startswith("fault/") else HISTORY
        require(label.split("/", 1)[1] in campaign and label in PYTHON_CASES,
                f"Missing campaign {label}")
        path, entry = PYTHON_CASES[label]
        return [python_witnesses(read(path), entry)] if source == path else []
    bodies, graph = blood_fixtures(read)
    results = []
    for store, name in blood_names(label).items():
        require(name in BLOOD["REQUIRED"][store], f"Missing mandatory test {name}")
        path = source.replace("{store}", store)
        found = Counter()
        for helper in reachable(graph, name):
            file, body = bodies[helper]
            if file == path:
                found.update(assertions(file, body))
        results.append(found)
    return results


@cache
def assertions(source, text):
    if source.endswith(".py"):
        return Counter(ast.unparse(node.test) for node in ast.walk(ast.parse(text))
                       if isinstance(node, ast.Assert))
    require(source.endswith(".blood"), source)
    # Include preceding context where two refusal checks use the same expression.
    lines = [s.strip() for s in text.splitlines()]
    found = Counter()
    for index, line in enumerate(lines):
        if line.startswith("assert "):
            found[line] += 1
            if index:
                found[lines[index-1] + " " + line] += 1
    return found


@cache
def read_source(source):
    return (ROOT / source).read_text()


def verify(rows, read=read_source):
    tickets = (ROOT / "docs/core-tickets/p0.md").read_text()
    register = (ROOT / "docs/workflow-engine-issues.md").read_text()
    coverage = (ROOT / "docs/p0-coverage.md").read_text()
    issues = dict(re.findall(r"^\| (C\d+) \| .*?https://github.com/([^)]+)\)", tickets, re.M))
    require(set(issues) == CASES, "P0 issue index differs")
    require(Counter(row[0] for row in rows) == Counter(CASES | UPGRADES), "Missing or repeated mapping")
    links = re.findall(r"https://github.com/([^)\s]+/(?:issues|pull)/\d+)", register)
    outcomes = dict(re.findall(r"^(?:\| |- \*\*)([CU]\d+)\b(.+)$", coverage, re.M))
    require(set(outcomes) == CASES | UPGRADES, "Missing case boundary")
    seen = set()
    for case, issue, label, source, marker in rows:
        require(issue == issues.get(case, "upgrade") and
                (case in UPGRADES or links.count(issue) == 1), f"{case} issue mismatch")
        require(marker and marker not in seen, f"{case} assertion reused")
        seen.add(marker)
        matched = witnesses(label, source, read)
        require(matched and all(group[marker] == 1 for group in matched),
                f"{case} assertion outside release selection {label}")
        for store in ("sqlite", "pg") if "{store}" in source else ("",):
            path = source.replace("{store}", store)
            require(assertions(path, read(path))[marker] == 1,
                    f"{case} changed assertion in {source}")


def expect_failure(rows, expected, read=read_source):
    try:
        verify(rows, read)
    except ValueError as error:
        if expected in str(error):
            return
        raise
    raise ValueError(f"Gate accepted a broken trace: {expected}")


if __name__ == "__main__":
    lines = (ROOT / "docs/p0-assertions.tsv").read_text().splitlines()
    rows = [line.split("\t") for line in lines[1:]]
    verify(rows)
    expect_failure(rows[1:], "Missing or repeated mapping")
    # Remove just the C006 assertion. C004 and the rest of this shared fixture survive.
    _, _, _, path, assertion = next(row for row in rows if row[0] == "C006")
    original = (ROOT / path).read_text()
    changed = original.replace("assert " + assertion, "pass")
    require(changed != original, "Expected the active-wake assertion")
    expect_failure(rows, "C006 assertion outside release selection",
                   lambda source: changed if source == path else read_source(source))
    # Leave the assertion intact but disconnect the nested helper on just one store.
    path = "packages/stores/pg/start_tests.blood"
    changed = read_source(path).replace("flatline.store.conformance.verify_purchase_rollback()?",
                                        "// flatline.store.conformance.verify_purchase_rollback()?")
    expect_failure(rows, "C001 assertion outside release selection",
                   lambda source: changed if source == path else read_source(source))
    # Swap both unrelated tests and adjacent tests in the same fixture.
    for left, right in (("C001", "C003"), ("C001", "C002"), ("C004", "C005"),
                        ("C045", "C048"), ("C053", "C058")):
        changed_rows = {row[0]: row.copy() for row in rows}
        a, b = changed_rows[left], changed_rows[right]
        a[2], b[2] = b[2], a[2]
        expect_failure(list(changed_rows.values()), "assertion outside release selection")
    print("Verified 74 P0 issue links and 12 upgrade fixtures. Missing, deleted and swapped evidence rejected.")

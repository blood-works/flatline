"""Extract ordered AWS Smithy waiters from the extract-contracts.py archive.

No remote requests, source execution or archive extraction. The ordered matcher
union and delay defaults follow https://smithy.io/2.0/additional-specs/waiters.html.
"""
import argparse
import json
import re
import tarfile
from pathlib import Path

REVISION = "88ab1a994561feb7bb5b19a15c159646b392e552"
OUTPUT = Path(__file__).resolve().parents[1] / "src/catalogue/waiters.ts"
EXCLUDED = {
    "abuse-signal", "account-access", "acm", "acm-pca", "credentialbroker-control",
    "iam", "inspector2", "macie2", "omics", "signer", "ssm",
}


def slug(value):
    value = re.sub(r"([a-z0-9])([A-Z])", r"\1-\2", value)
    value = re.sub(r"([A-Z])([A-Z][a-z])", r"\1-\2", value)
    return re.sub("[^a-z0-9]+", "-", value.lower()).strip("-")


def project(acceptor):
    state = acceptor["state"]
    if state not in ("success", "retry", "failure"):
        raise ValueError(acceptor)
    ((kind, value),) = acceptor["matcher"].items()
    path = comparator = ""
    if kind == "output":
        path, comparator, value = value["path"], value["comparator"], value["expected"]
        if not path or comparator not in ("stringEquals", "booleanEquals", "allStringEquals", "anyStringEquals"):
            raise ValueError(acceptor)
    elif kind == "success" and isinstance(value, bool):
        value = json.dumps(value)
    elif kind != "errorType":
        raise ValueError(acceptor)
    if not isinstance(value, str) or not value or (comparator == "booleanEquals" and value not in ("true", "false")):
        raise ValueError(acceptor)
    return dict(state=state, kind=kind, path=path, comparator=comparator, expected=value)


def read(directory):
    with tarfile.open(directory / "aws.tgz", "r|gz") as archive:
        for member in archive:
            root, _, path = member.name.partition("/")
            if root != "api-models-aws-" + REVISION:
                raise ValueError("Unexpected AWS archive revision")
            match = re.fullmatch(r"models/([^/]+)/service/[^/]+/[^/]+\.json", path)
            if not member.isfile() or not match or match[1] in EXCLUDED:
                continue
            data = archive.extractfile(member).read()
            if b"smithy.waiters#waitable" not in data:
                continue
            shapes = json.loads(data)["shapes"]
            service, = (s["traits"]["aws.api#service"]["sdkId"] for s in shapes.values() if s["type"] == "service")
            for operation, shape in shapes.items():
                if shape["type"] != "operation":
                    continue
                for name, rule in shape.get("traits", {}).get("smithy.waiters#waitable", {}).items():
                    if re.search("scan|keypair|password|credential|certificate|secret|encrypt|genom|malware|exploit|vulnerabil", operation + name, re.I):
                        continue
                    predicates = [project(a) for a in rule["acceptors"]]
                    low, high = rule.get("minDelay", 2), rule.get("maxDelay", 120)
                    if not 1 <= low <= high or not any(a["state"] == "success" for a in predicates):
                        raise ValueError(name)
                    yield dict(id="waiter." + slug(service + " " + name), name=name, service=service,
                               operation=operation, publication=f"https://github.com/aws/api-models-aws/blob/{REVISION}/{path}",
                               minDelay=low, maxDelay=high, acceptors=predicates)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Source cache populated by extract-contracts.py --download")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    unique = {}
    for row in sorted(read(args.directory), key=lambda r: (r["id"], r["operation"], r["publication"])):
        # Keep one source for identical ordered decisions, even if timing differs.
        unique.setdefault(json.dumps(row["acceptors"], sort_keys=True), row)
    rows = list(unique.values())
    if not rows or len({r["id"] for r in rows}) != len(rows):
        raise ValueError("Empty projection or conflicting waiter IDs")
    content = ('// Generated from AWS Smithy models by apps/web/scripts/extract-waiters.py.\n'
               'import type { WaitRule } from "./types.ts";\n\nexport const waiters: WaitRule[] = [\n'
               + ",\n".join(json.dumps(r, separators=(",", ":")) for r in rows) + "\n];\n")
    if args.check:
        if OUTPUT.read_bytes() != content.encode():
            raise ValueError("Published waiters differ from the pinned models")
    else:
        OUTPUT.write_bytes(content.encode())
    print(len(rows), "distinct waiters,", sum(len(r["acceptors"]) for r in rows), "ordered acceptors")


if __name__ == "__main__":
    main()

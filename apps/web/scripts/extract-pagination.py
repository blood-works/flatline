"""Extract cursor and collection guards from pinned AWS and Google models.

Use the cache downloaded by extract-contracts.py. Archive members are read
as JSON only. Keep SDK field names and a stable source location.
"""
import argparse
import json
import re
import runpy
from collections import Counter
from pathlib import Path

helpers = runpy.run_path(str(Path(__file__).with_name("extract-contracts.py")))
output = Path(__file__).resolve().parents[1] / "src/catalogue/pagination.ts"

# A page adapter normalises a finite list, never a stream, map or offset query.
# Exclude sensitive data paths, diagnostic tools and credential administration.
exclude = re.compile(
    "dnskeys|credential|password|secret|keypair|accesskey|apikey|privatekey|certificat|"
    "genom|omics|sequenceread|sequencefile|biolog|penetration|vulnerab|scanner|"
    "malware|exploit|bruteforce|reconnaissance|decrypt|encrypt|inspector|"
    "hsm|identitystore|cloudidentity|guardduty|securityhub|websecurity|"
    "signin|sessiontoken|logevents|scanresults|impersonat|healthrecord|patient", re.I)


def aws(model):
    shapes = model.get("shapes", {})
    for name, op in shapes.items():
        traits = op.get("traits", {})
        rule = traits.get("smithy.api#paginated")
        if op.get("type") != "operation" or not rule or "smithy.api#deprecated" in traits:
            continue
        if not re.match(r"(List|Describe|Get|Search)", name.partition("#")[2]):
            continue
        params = shapes.get(op.get("input", {}).get("target"), {}).get("members", {})
        result = shapes.get(op.get("output", {}).get("target"), {}).get("members", {})
        request, response, items = (rule.get(k) for k in ("inputToken", "outputToken", "items"))
        if request not in params or response not in result or items not in result:
            continue
        def kind(v):
            target = v["target"]
            return shapes.get(target, {}).get("type", target.partition("#")[2].lower())
        if kind(params[request]) != "string" or kind(result[response]) != "string" or kind(result[items]) != "list":
            continue
        # Additional exit conditions and streaming/tail cursors need their own policy.
        if any(re.match(r"^(ismore|hasmore|istruncated|truncated|moreresults|partial|incomplete|moredata)", k, re.I) for k in result):
            continue
        required = [k for k, v in params.items() if "smithy.api#required" in v.get("traits", {})]
        must = "smithy.api#required" in result[items].get("traits", {})
        yield name, required, request, response, items, must, rule.get("pageSize", ""), []


def google(model):
    def methods(node):
        yield from node.get("methods", {}).values()
        for group in node.get("resources", {}).values():
            yield from methods(group)
    for op in methods(model):
        if op.get("deprecated") or op.get("httpMethod") != "GET" or not op["id"].endswith(".list"):
            continue
        params = op.get("parameters", {})
        result = model.get("schemas", {}).get(op.get("response", {}).get("$ref"), {}).get("properties", {})
        if params.get("pageToken", {}).get("type") != "string" or result.get("nextPageToken", {}).get("type") != "string":
            continue
        partial = [k for k in ("unreachable", "unreachableLocations", "unreachableResources", "failedLocations", "incompleteSearch") if k in result]
        arrays = [k for k,v in result.items() if v.get("type") == "array" and k not in partial]
        if len(arrays) != 1 or "nextSyncToken" in result:
            continue
        required = [k for k,v in params.items() if v.get("required")]
        size = next((key for key in ("pageSize", "maxResults") if key in params), "")
        yield op["id"], required, "pageToken", "nextPageToken", arrays[0], False, size, partial


def project(cache):
    seen = set()
    for src, extract in [("aws", aws), ("google", google)]:
        publisher, repo, sha = helpers["SOURCES"][src]
        for filename, model in helpers["models"](cache, src):
            service = filename.split("/")[1] if src == "aws" else model["name"]
            if exclude.search(service) or service in {"iam", "kms", "ssm", "acm", "macie", "cloudkms"}:
                continue
            for op, required, request, response, items, must, size, partial in extract(model):
                if request in required or exclude.search(" ".join([op, items, *required])):
                    continue
                # Exclude equivalent decision signatures across vendors, versions
                # and names. The operation and service are not part of this key.
                required.sort()
                fields = [*required, request, response, items, size, *partial]
                if any(not re.fullmatch(r"[A-Za-z0-9_.-]*", f) for f in fields):
                    continue
                signature = json.dumps([required, request, response, items, must, size, partial]).lower()
                if signature in seen:
                    continue
                seen.add(signature)
                name = op.split("#")[-1] if src == "aws" else model["version"] + " " + op.partition(".")[2]
                ident = "pages." + helpers["slug"](src + " " + service + " " + name)
                url = f"https://github.com/{repo}/blob/{sha}/{filename}"
                rule = dict(id=ident, publication=url, required=required, inputToken=request, outputToken=response,
                            items=items, mandatory=must, pageSize=size, partial=partial)
                yield [publisher, service, helpers["category"](src, service, op), op, rule]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    rows = sorted(project(args.directory), key=lambda row:row[-1]["id"])
    ids = Counter(row[-1]["id"] for row in rows)
    if not rows or max(ids.values()) > 1:
        raise ValueError(ids.most_common(3))
    text = ('// Generated by apps/web/scripts/extract-pagination.py from pinned service models.\n'
            'import type { PageRule } from "./types.ts";\n'
            'export const pagination: [string, string, string, string, PageRule][] = [];\n')
    # Bound TypeScript inference on the large table of distinct literal records.
    for i in range(0, len(rows), 100):
        text += "pagination.push(\n" + ",\n".join(json.dumps(row,separators=(",",":")) for row in rows[i:i+100]) + "\n);\n"
    if args.check:
        if output.read_text() != text:
            raise ValueError("Page rules differ from their pinned models")
    else:
        output.write_text(text)
    print(Counter(row[0] for row in rows), len(rows))

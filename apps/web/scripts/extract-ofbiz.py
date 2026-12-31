"""Project all production StatusType, StatusItem and StatusValidChange seed rows.
The framework and optional plugin releases stay distinct. No upstream source
code is executed or unpacked. Demo rows are deliberately outside this model.
"""
import argparse
import hashlib
import json
import subprocess
import tarfile
from pathlib import Path
from xml.etree import ElementTree

SHA = "71067f24d15fb567b00af4dedba5b6a626d2051b"
PLUGIN_SHA = "340eebfba4752ad704e49a90612611ddc7c0090d"
# Sorted uncompressed XML members, independent of archive metadata and compression.
SOURCES = [
    ("framework", "model.tgz", SHA, "8953b9b13e4d2dd8ce77a1c9ce1f0b62d0ad9026413a6f7653dec1cc79c2bc59"),
    ("plugins", "plugins.tgz", PLUGIN_SHA, "5568b9e08a0f2ca5667b77a59d3bb4e869853a3af09c7ca710741ca994835247"),
]
TARGET = Path(__file__).resolve().parents[1] / "src/catalogue/ofbizTables.ts"


def seed_files(archive, repo, sha, expected):
    digest = hashlib.sha256()
    prefix = f"ofbiz-{repo}-{sha}/"
    with tarfile.open(archive) as tar:
        for member in sorted(tar.getmembers(), key=lambda m: m.name):
            if not member.name.endswith(".xml") or not member.isfile():
                continue
            raw = tar.extractfile(member).read()
            if not any(tag in raw for tag in (b"<StatusType ", b"<StatusItem ", b"<StatusValidChange ")):
                continue
            root = ElementTree.fromstring(raw)
            if not any(root.find(tag) is not None for tag in ("StatusType","StatusItem","StatusValidChange")):
                continue
            if not member.name.startswith(prefix):
                raise ValueError("Wrong OFBiz source revision")
            path = member.name[len(prefix):]
            if path in {"applications/datamodel/data/demo/MarketingDemoData.xml",
                        "example/data/ExampleDemoData.xml", "birt/data/example/ExampleDemoData.xml"}:
                continue
            digest.update(raw)
            yield path, root
    if digest.hexdigest() != expected:
        raise ValueError("Unexpected OFBiz status sources in " + repo)


def project(cache, download):
    files, types, items, changes, seen = [], {}, {}, [], set()
    raw_counts = {}
    for repo, name, sha, digest in SOURCES:
        archive = cache / "ofbiz" / name
        if download:
            archive.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["curl", "-fsSL", "--retry", "3", "-o", str(archive),
                            f"https://codeload.github.com/apache/ofbiz-{repo}/tar.gz/{sha}"], check=True)
        raw_counts[repo] = 0
        for path, root in seed_files(archive, repo, sha, digest):
            module = "framework" if repo == "framework" else path.split("/")[0]
            file = len(files)
            files.append(dict(module=module, path=path, url=f"https://github.com/apache/ofbiz-{repo}/blob/{sha}/{path}"))
            for node in root.findall("StatusType"):
                key = node.attrib["statusTypeId"]
                if key in types:
                    raise ValueError("Duplicate type " + key)
                types[key] = dict(file=file, parent=node.get("parentTypeId"), name=node.get("description", key))
            for node in root.findall("StatusItem"):
                key, kind = node.attrib["statusId"], node.attrib["statusTypeId"]
                item = items.setdefault(key, dict(type=kind, files=[]))
                if item["type"] != kind:
                    raise ValueError("Conflicting status type for " + key)
                item["files"].append(file)
            for node in root.findall("StatusValidChange"):
                pair = (node.attrib["statusId"], node.attrib["statusIdTo"])
                raw_counts[repo] += 1
                if pair in seen:
                    if pair != ("INVOICE_IN_PROCESS", "INVOICE_RECEIVED"):
                        raise ValueError("Unexpected repeated pair " + str(pair))
                    continue
                seen.add(pair)
                changes.append(dict(before=pair[0], after=pair[1], file=file))
    if any(item["type"] not in types for item in items.values()):
        raise ValueError("Undeclared status family")
    if any(a not in items or b not in items for a,b in seen):
        raise ValueError("Missing status endpoint")
    # Curated framework-only examples use the unmodified base release. A plugin
    # can contribute additional changes to an existing type such as CUSTREQ_STTS.
    tables = {}
    for row in changes:
        a,b,i = row["before"], row["after"], row["file"]
        group = items[a]["type"]
        if group == items[b]["type"] and files[i]["module"] == "framework":
            table = tables.setdefault(group, dict(file=files[i]["path"], edges=[]))
            if table["file"] != files[i]["path"]:
                raise ValueError("Ambiguous framework table " + group)
            table["edges"].append((a,b))
    for table in tables.values():
        table["edges"].sort()
    return tables, dict(version="24.09.09", framework=SHA, plugins=PLUGIN_SHA, rawRows=raw_counts,
                        files=files, types=types, items=items, changes=changes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--download", action="store_true")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    tables, model = project(args.cache, args.download)
    text = ("// Generated by apps/web/scripts/extract-ofbiz.py from Apache OFBiz 24.09.09. See catalogue-notices.txt.\n"
            'export const ofbizRelease = "' + SHA + '";\n'
            'export const tables: Record<string,{file:string; edges:[string,string][]}> = {\n')
    for group, data in sorted(tables.items()):
        text += "  " + group + ": " + json.dumps(data, separators=(",", ":")) + ",\n"
    text += "};\nexport const ofbizModel = " + json.dumps(model, indent=2, sort_keys=True) + ";\n"
    if args.check:
        if TARGET.read_text() != text:
            raise ValueError("OFBiz status tables differ from their source")
    else:
        TARGET.write_text(text)
    for module in sorted({f["module"] for f in model["files"]}):
        rows = [r for r in model["changes"] if model["files"][r["file"]]["module"] == module]
        print(module, len(rows), "distinct moves,",
              sum(model["items"][r["before"]]["type"] != model["items"][r["after"]]["type"] for r in rows), "cross-type")
    print(len(model["types"]), "types,", len(model["items"]), "status IDs,", len(model["changes"]), "distinct moves")


if __name__ == "__main__":
    main()

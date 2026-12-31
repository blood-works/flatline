"""Build a portable reading pack from the same offline CLI used by agents."""

import argparse
import json
import subprocess
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parents[2]


def export(binary, destination):
    def cli(*args):
        return subprocess.check_output([binary, *args], cwd=root)

    systems = []
    while True:
        page = json.loads(cli("--json", "catalogue", "search", "", "--level", "System",
                              "--offset", str(len(systems)), "--limit", "100"))
        if not page["results"]:
            raise ValueError("Empty or incomplete system index")
        systems.extend(page["results"])
        if len(systems) == page["total"]:
            break

    files = {"LICENSE-APACHE", "LICENSE-MIT", "web/public/catalogue-notices.txt"}
    records = {}
    status = json.loads(cli("--json", "catalogue", "show", "ofbiz.status-change"))
    if status["excerpt"] not in (root / status["reference"]["file"]).read_text():
        raise ValueError("Rebuild CLI for the OFBiz release")
    files.add(status["reference"]["file"])
    rules = json.loads(cli("--json", "catalogue", "show", status["ofbiz"]["ruleMachine"]))
    if rules["excerpt"] not in (root / rules["reference"]["file"]).read_text():
        raise ValueError("Rebuild CLI for the OFBiz eligibility checker")
    files.update([rules["reference"]["file"], "examples/demo/ofbiz_rule_cases_tests.blood"])
    contents = {"ofbiz.json": json.dumps(status["ofbiz"], ensure_ascii=False, indent=2).encode()}
    lifecycle_index = json.loads(subprocess.check_output([
        "node", "--input-type=module", "-e",
        "import {lifecycleIndex} from './web/src/catalogue/lifecycleStack.ts';"
        "process.stdout.write(JSON.stringify(lifecycleIndex))"
    ], cwd=root))
    contents["lifecycles.json"] = json.dumps(lifecycle_index, ensure_ascii=False, indent=2).encode()
    files.update(["web/scripts/extract-lifecycles.py", "web/src/catalogue/lifecycleTables.ts"])
    manifest = []
    overview = [
        "# Flatline system catalogue", "",
        "Open a system below. Its Markdown page gives the operating boundaries, transitions and recovery rules. "
        "Use the two Mermaid files for the component diagram and the system statechart.", "",
        "For an agent, start with index.json and open the named bundle. Follow architecture.links to find each "
        "component contract. Read sources[record.sourceIndex].code beside its scenarios and reference.scope.", "",
        "Use [ofbiz.json](ofbiz.json) to look up status pairs and registered service and entity rules. "
        "Run the complete status check with `" + status["reference"]["command"] + "`. "
        "Check rule eligibility with `" + rules["reference"]["command"] + "`. "
        "These cases take predicate results from the adapter and do not invoke any services.", "",
        "[lifecycles.json](lifecycles.json) maps the pinned Sylius, Plone, Apache Helix and ROS 2 definitions "
        "to catalogue IDs. Compare named actions, source states, target states and permissions against the "
        "matching version before adapting the Blood tests.", "",
        "Run the commands in the matching Flatline checkout after blood pkg fetch. "
        "This archive includes the referenced source files and test fixtures. It needs the full checkout to compile. "
        "The tests use synthetic events. Validate the cited edition, adapter and storage guarantees before deployment.", "",
        "| Industry | System | Focused test |", "| --- | --- | --- |",
    ]
    for row in sorted(systems, key=lambda s: (s["industry"], s["title"])):
        key = row["id"]
        contents[key + "/bundle.json"] = cli("catalogue", "show", key, "--format", "bundle")
        bundle = json.loads(contents[key + "/bundle.json"])
        if key != bundle["root"] or key in records:
            raise ValueError("Duplicate or mismatched system " + key)
        for item in bundle["records"]:
            ref = item["reference"]
            if item.get("lifecycle"):
                binding = lifecycle_index["mappings"][item["id"]]
                release = lifecycle_index["releases"][binding["repo"]]
                if (item["lifecycle"]["sha"] != release["sha"]
                        or item["lifecycle"]["model"] != binding["model"]):
                    raise ValueError("Stale lifecycle for " + item["id"])
            source = bundle["sources"][item["sourceIndex"]]
            if source["file"] != ref["file"] or source["code"] not in (root / ref["file"]).read_text():
                raise ValueError("Rebuild CLI for " + ref["file"])
            files.update([ref["file"], ref["test"]])
            if item.get("durability"):
                restart = item["durability"]
                if restart["excerpt"] not in (root / restart["file"]).read_text():
                    raise ValueError("Stale restart test for " + item["id"])
                files.add(restart["file"])
            if item.get("pagination"):
                files.add("patterns/page_cases_tests.blood")
            if item.get("waiter"):
                files.add("patterns/waiter_cases_tests.blood")
            if records.setdefault(item["id"], ref) != ref:
                raise ValueError("Conflicting references for " + item["id"])
        for fmt, name in (("markdown", "system.md"), ("architecture", "architecture.mmd"), ("mermaid", "statechart.mmd")):
            contents[key + "/" + name] = cli("catalogue", "show", key, "--format", fmt)
        manifest.append(dict(row, bundle=key + "/bundle.json", test=records[key]["command"],
                             components=[r["id"] for r in bundle["records"] if r["id"] != key]))
        overview.append(f'| {row["industry"]} | [{row["title"]}]({key}/system.md) | `{records[key]["command"]}` |')

    missing = lifecycle_index["mappings"].keys() - records.keys()
    if missing:
        raise ValueError("Lifecycle outside all system bundles: " + str(sorted(missing)))
    metadata = {name: bundle[name] for name in ("schema", "flatline", "blood")}
    contents["index.json"] = json.dumps(dict(metadata, systems=manifest), indent=2, ensure_ascii=False).encode()
    contents["README.md"] = ("\n".join(overview) + "\n").encode()
    for file in files:
        contents[file] = (root / file).read_bytes()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(destination, "w") as archive:
        for name, data in sorted(contents.items()):
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    with ZipFile(destination) as archive:
        if archive.testzip() or set(archive.namelist()) != contents.keys():
            raise ValueError("Invalid system archive")
    sources = sum(name.endswith(".blood") for name in files)
    print(f"{len(systems)} systems, {len(records)} distinct records, {sources} Blood files in {destination}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    export(args.binary.resolve(), args.output)

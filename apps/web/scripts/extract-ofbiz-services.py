"""Project OFBiz service and entity ECAs from extract-ofbiz.py's cache.

Static XML declarations only. No archive extraction, schema loading or service execution.
"""
import argparse
import hashlib
import json
import re
import tarfile
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree
from xml.parsers import expat

VERSION = "24.09.09"
SHA = "71067f24d15fb567b00af4dedba5b6a626d2051b"
PLUGIN_SHA = "340eebfba4752ad704e49a90612611ddc7c0090d"
# Sorted path NUL content NUL for component descriptors, registered service ECA
# files and the framework and application loaders. Independent of gzip / tar metadata.
CORE_DIGEST = "5dc76c4ca0c0b81c63c35156eecc44c9aaad84fb779258fa8d4275dd95123c07"
PLUGIN_DIGEST = "f16dca6e38dd83de44daf402fed878b7549fdb3bab8784f8fd474e23c8d299f4"
TEST_RESOURCES = {"framework/common/servicedef/secas_test.xml", "framework/service/servicedef/secas_test_se.xml"}
TARGET = Path(__file__).resolve().parents[1] / "src/catalogue"
EXPORTS = {"service": "ofbizServices", "entity": "ofbizEntities"}
STEPS = {"condition", "condition-field", "condition-service", "action", "set"}


def document(data):
    """Pair parsed elements with exact source lines, ignoring XML comments."""
    if b"<!DOCTYPE" in data:
        raise ValueError("Unexpected document type")
    parser = expat.ParserCreate()
    starts, ends, stack = [], [], []

    def start(tag, attrs):
        stack.append(len(starts))
        starts.append(parser.CurrentLineNumber)
        ends.append(None)

    def end(tag):
        ends[stack.pop()] = parser.CurrentLineNumber

    parser.StartElementHandler, parser.EndElementHandler = start, end
    parser.Parse(data, True)
    root = ElementTree.fromstring(data)
    spans = dict(zip(root.iter(), zip(starts, ends), strict=True))
    return root, spans


def project(archive, plugin):
    repo = "ofbiz-plugins" if plugin else "ofbiz-framework"
    revision = PLUGIN_SHA if plugin else SHA
    prefix = f"{repo}-{revision}/"
    base = f"https://github.com/apache/{repo}/blob/{revision}/"
    contents = {}

    def read(path):
        contents[path] = archive.extractfile(prefix + path).read()
        return document(contents[path])

    folders = [""] if plugin else ["framework/", "applications/"]
    descriptors = []
    names = archive.getnames()
    for folder in folders:
        found = sorted(name[len(prefix):] for name in names
                       if re.fullmatch(prefix + folder + r"[^/]+/ofbiz-component.xml", name))
        if plugin:
            descriptors.extend(found)
            continue
        loader, _ = read(folder + "component-load.xml")
        configured = [folder + n.attrib["component-location"] + "/ofbiz-component.xml"
                      for n in loader.findall("load-component")]
        if sorted(configured) != found:
            raise ValueError("Descriptor list differs from component loader in " + folder)
        descriptors.extend(configured)

    tables = {kind: ([], []) for kind in EXPORTS}
    for descriptor in descriptors:
        component, lines = read(descriptor)
        for resource in component.findall("*[@type='eca']"):
            kind = resource.tag.removesuffix("-resource")
            files, rules = tables[kind]
            if resource.attrib["loader"] != "main":
                raise ValueError("Unexpected resource loader")
            path = descriptor.rsplit("/", 1)[0] + "/" + resource.attrib["location"]
            root, spans = read(path)
            if root.tag != kind + "-eca":
                raise ValueError("Unexpected root in " + path)
            if path in TEST_RESOURCES:
                continue
            name = component.attrib["name"]
            meta = dict(component=name, plugin=plugin, example=plugin and name == "example",
                        framework=descriptor.startswith("framework/"), enabled=component.get("enabled"))
            if kind == "entity":
                meta["reader"] = resource.attrib["reader-name"]
            files.append(dict(**meta, path=path, url=base + path, rules=len(root),
                              registration=base + descriptor + "#L" + str(lines[resource][0])))
            for node in root:
                if node.tag != "eca" or any(child.tag not in STEPS or len(child) for child in node):
                    raise ValueError("Unrecognised ECA structure in " + path)
                if any(text.strip() for text in node.itertext()):
                    raise ValueError("Unexpected text content in " + path)
                line, last = spans[node]
                attributes = dict(node.attrib)
                trigger = {kind: attributes.pop(kind), "event": attributes.pop("event")}
                if kind == "entity":
                    trigger["operation"] = attributes.pop("operation")
                steps = [dict(kind=child.tag, line=spans[child][0], attributes=child.attrib) for child in node]
                rules.append(dict(id=f"{repo}/{path}#L{line}", **meta, **trigger,
                                  file=path, line=line, url=f"{base}{path}#L{line}-L{last}",
                                  attributes=attributes, steps=steps))
    digest = hashlib.sha256()
    for path, data in sorted(contents.items()):
        digest.update(path.encode() + b"\0" + data + b"\0")
    if digest.hexdigest() != (PLUGIN_DIGEST if plugin else CORE_DIGEST):
        raise ValueError(f"Unexpected {repo} XML source content")
    return tables


def inventory(kind, core, plugins):
    files, rules = core
    plugin_files, plugin_rules = plugins
    files = files + plugin_files
    rules = rules + plugin_rules
    framework_rules = sum(rule["framework"] for rule in rules)
    plural = "services" if kind == "service" else "entities"
    if len({rule["id"] for rule in rules}) != len(rules):
        raise ValueError("Duplicate rule locations")
    kinds = Counter(step["kind"] for rule in rules for step in rule["steps"])
    counts = dict(files=len(files), rules=len(rules), frameworkRules=framework_rules,
                  applicationRules=len(rules) - len(plugin_rules) - framework_rules,
                  pluginRules=len(plugin_rules), exampleRules=sum(rule["example"] for rule in rules),
                  disabledComponentRules=sum(rule["enabled"] == "false" for rule in rules),
                  conditions=sum(value for key, value in kinds.items() if key.startswith("condition")),
                  actions=kinds["action"], sets=kinds["set"], stepsByKind=dict(sorted(kinds.items())),
                  events=dict(sorted(Counter(rule["event"] for rule in rules).items())))
    counts[plural] = len({rule[kind] for rule in rules})
    if kind == "entity":
        counts["operations"] = dict(sorted(Counter(rule["operation"] for rule in rules).items()))
    scope = (f"Apache OFBiz {kind} event-condition-action declarations registered by framework, application "
             f"and optional plugin {kind}-resource elements. Excludes test resources, comments and "
             "unregistered XML. ")
    if kind == "service":
        scope += ("Includes empty resources, three labelled example plugin declarations and four "
                  "declarations from the disabled ebaystore plugin.")
    else:
        scope += "Reader names and operation combinations are preserved as declared."
    return dict(version=VERSION, sha=SHA, pluginSha=PLUGIN_SHA, scope=scope,
                limits=(f"Static source index only. counts.{plural} records distinct trigger names. Steps "
                        "retain XML order and explicit attributes. The enabled field records the component "
                        "attribute verbatim or null when absent. Deployment, execution order, permission "
                        "checks, service behaviour and transaction outcomes are not inferred or tested."),
                attribution="Apache OFBiz, Apache Software Foundation. Apache-2.0. Adapted XML declarations.",
                counts=counts, files=files, rules=rules)


def render(data, symbol):
    def encode(value):
        return json.dumps(value, separators=(",", ":"))

    lines = ["// Generated by apps/web/scripts/extract-ofbiz-services.py from Apache OFBiz. See catalogue-notices.txt.",
             "export const " + symbol + " = {"]
    for key, value in data.items():
        if isinstance(value, list):
            lines.append(f"  {key}: [")
            lines.extend("    " + encode(item) + "," for item in value)
            lines.append("  ],")
        else:
            lines.append(f"  {key}: {encode(value)},")
    return "\n".join(lines + ["};", ""])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    with tarfile.open(args.cache / "ofbiz/model.tgz") as archive:
        core = project(archive, False)
    with tarfile.open(args.cache / "ofbiz/plugins.tgz") as archive:
        plugins = project(archive, True)
    for kind, symbol in EXPORTS.items():
        data = inventory(kind, core[kind], plugins[kind])
        text = render(data, symbol)
        target = TARGET / (symbol + ".ts")
        if args.check:
            if target.read_text() != text:
                raise ValueError(f"OFBiz {kind} rules differ from their sources")
        else:
            target.write_text(text)
        print(kind, json.dumps(data["counts"]))

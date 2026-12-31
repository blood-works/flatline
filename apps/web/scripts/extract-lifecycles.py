"""Read published lifecycle declarations without executing the upstream projects.

Only exact identifiers, state adjacency and permission names are projected.
Language fragments are deliberately restricted to the pinned file layouts.
Hash every declaration file and every PHP constant source used by the reader.
"""
import argparse
import hashlib
import json
import re
import subprocess
import tarfile
from pathlib import Path
from xml.etree import ElementTree

RELEASES = {
    "sylius": ("Sylius/Sylius", "v2.3.6", "bb6b6eed37d8b4f2fdd42bffed591495136425cd", "402f911da5a176e500dad5a89a7bbab75b8af451f17d0a71dabd32c3359376be"),
    "plone": ("plone/Products.CMFPlone", "6.2.4", "578f2e27642f4e7688c227ba23ee0f013b9186d1", "4d9dc04136dd5d1c8dcae9b9acb0e81ccfab0c64f19308339fb106804c4219e8"),
    "helix": ("apache/helix", "helix-2.0.1", "300ca8435f3c958585f07fe64f21b3f9ad209ab4", "39fc813b2b0cff1e17388e029a65774f593a2c467ca38e214dc2411875ffe5a0"),
    "ros": ("ros2/rcl", "10.6.3", "35df16672b5c529bf75fc2fd243c995f987e1547", "83f99e003cfb3386b80349be1ca1e35ae75ff1d2097af7479feaf9f409e8ab69"),
}
TARGET = Path(__file__).resolve().parents[1] / "src/catalogue/lifecycleTables.ts"


def require(ok, detail):
    if not ok:
        raise ValueError(detail)


def graph(source, initial, rows, states=None):
    require(len({(a,e) for a,e,b,p in rows}) == len(rows), "Non-deterministic actions in " + source)
    endpoints = {s for a,e,b,p in rows for s in (a,b)} | {initial}
    states = sorted(endpoints if states is None else states)
    require(endpoints.issubset(states), "Undeclared state in " + source)
    require(all(re.fullmatch(r"\w+",name) for row in rows for name in row[:3]), source)
    return dict(file=source,initial=initial,states=states,edges=sorted(rows))


def sylius(paths, read):
    # Resolve the concrete values of PHP constant references. No PHP or YAML constructors.
    def constant(m):
        path = "src/" + m[1].replace("\\", "/") + ".php"
        values = re.findall(r"const (?:string )?" + m[2] + r"\s*=\s*'([^']+)'", read(path))
        require(len(values) == 1, path + "::" + m[2])
        return values[0]

    result = {}
    for path in sorted(p for p in paths if p.startswith("src/") and "/workflow/" in p and p.endswith(".yaml")):
        data = re.sub(r"!php/const ([\w\\]+)::(\w+)", constant, read(path))
        require("!php" not in data and "type: state_machine" in data, path)
        name = re.search(r"workflows:\n +(\w+):", data)[1]
        initial = re.search(r"initial_marking: (\w+)", data)[1]
        places, actions = data.split("places:")[1].split("transitions:")
        states = re.findall(r"- (\w+)", places)
        rows = []
        for block in re.split(r"(?m)^ {16}(?=\w+:)", actions.strip("\n")):
            if not block.strip():
                continue
            action, body = block.split(":",1)
            before, after = body.split("to:")
            require(action.isidentifier() and before.strip().startswith("from:"),block)
            for state in re.findall(r"\w+", before.split("from:")[1]):
                rows.append((state,action,after.strip(),""))
        entry = graph(path,initial,rows,states)
        alias = path.split("/")[3].removesuffix("Bundle").lower()
        result[name if alias=="core" else name+"_"+alias] = entry
    require(len(result)==13,"Check all core and component workflow files")
    return result


def plone(paths, read):
    result = {}
    for path in sorted(p for p in paths if "/profiles/default/workflows/" in p and p.endswith("/definition.xml")):
        root = ElementTree.fromstring(read(path))
        states = {s.attrib["state_id"]:s for s in root.findall("state")}
        actions = {}
        for t in root.findall("transition"):
            require(t.get("trigger")=="USER" and len(t.findall("guard/*"))==1, path)
            actions[t.attrib["transition_id"]] = (t.attrib["new_state"],t.find("guard/guard-permission").text)
        rows = [(name,child.attrib["transition_id"],*actions[child.attrib["transition_id"]])
                for name,state in states.items() for child in state.findall("exit-transition")]
        require(set(actions)=={x[1] for x in rows},path)
        result[root.attrib["workflow_id"]] = graph(path,root.attrib["initial_state"],rows,states)
    require(len(result)==6,"Check DCWorkflow profiles")
    return result


def helix(paths, read):
    base = "helix-core/src/main/java/org/apache/helix/model/"
    registry = read(base+"BuiltInStateModelDefinitions.java")
    result = {}
    for name in re.findall(r"^  (\w+)\((?:new )?\w+SMD",registry,re.M):
        path = base+name+"SMD.java"
        data = read(path)
        links = re.findall(r"builder\.addTransition\(\w+\.(\w+)\.name\(\),\s*\w+\.(\w+)\.name\(\)",data)
        require(len(links)==data.count("builder.addTransition(") and links,path)
        initial = re.search(r"builder.initialState\(\w+\.(\w+)\.name\(",data)[1]
        rows = [(a,b,b,"") for a,b in links]
        result[name] = graph(path,initial,rows)
    require(len(result)==7,"Check the built-in model registry")
    return result


def ros(paths, read):
    node = "rcl_lifecycle/src/default_state_machine.c"
    goal = "rcl_action/src/rcl_action/goal_state_machine.c"
    lifecycle = read(node)
    rows = []
    for body in re.findall(r"rcl_lifecycle_transition_t\s+\w+\s*=\s*\{(.+?)\};",lifecycle,re.S):
        _,identifier,a,b = [part.strip() for part in body.split(",")]
        rows.append((a.removesuffix("_state"),identifier.split("__TRANSITION_")[1],b.removesuffix("_state"),""))
    require(len(rows)==lifecycle.count("rcl_lifecycle_register_transition("),node)
    data = read(goal)
    handlers = dict(re.findall(r"(_\w+_event_handler)\([^{}]+\)\s*\{[^{}]*?return GOAL_STATE_(\w+);",data))
    links = [(a,e,handlers[handler],"") for a,body in re.findall(r"\[GOAL_STATE_(\w+)\] = \{([^{}]+)\}",data)
             for e,handler in re.findall(r"\[GOAL_EVENT_(\w+)\] = (_\w+_event_handler)",body)]
    require(len(links)==8,goal)
    return {"Node":graph(node,"unconfigured",rows),"Goal":graph(goal,"ACCEPTED",links)}


def extract(cache,download):
    result = {}
    for key,parser in [("sylius",sylius),("plone",plone),("helix",helix),("ros",ros)]:
        repo,version,sha,expected = RELEASES[key]
        name = repo.split("/")[-1]
        archive = cache / "engines" / (name+".tgz")
        if download:
            archive.parent.mkdir(parents=True,exist_ok=True)
            subprocess.run(["curl","-fsSL","--retry","3","-o",str(archive),
                            f"https://codeload.github.com/{repo}/tar.gz/{sha}"],check=True)
        docs = {}
        with tarfile.open(archive) as tar:
            base = name+"-"+sha+"/"
            paths = {m.name[len(base):] for m in tar if m.name.startswith(base) and m.isfile()}

            def read(file):
                require(file in paths,file)
                if file not in docs:
                    docs[file] = tar.extractfile(base+file).read()
                return docs[file].decode()

            graphs = parser(paths,read)
        digest = hashlib.sha256()
        for file in sorted(docs):
            digest.update(file.encode()+b"\0"+docs[file]+b"\0")
        print(key,len(graphs),sum(len(g["edges"]) for g in graphs.values()),digest.hexdigest())
        require(digest.hexdigest()==expected,repo+" source drift")
        result[key] = dict(repo=repo,version=version,sha=sha,graphs=graphs)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache",type=Path)
    parser.add_argument("--download",action="store_true")
    parser.add_argument("--check",action="store_true")
    args = parser.parse_args()
    data = extract(args.cache,args.download)
    text = """// Generated from the pinned releases by apps/web/scripts/extract-lifecycles.py. See catalogue-notices.txt.
export type PublishedLifecycle = {file:string; initial:string; states:string[]; edges:[string,string,string,string][]};
export const releases: Record<string,{repo:string;version:string;sha:string;graphs:Record<string,PublishedLifecycle>}> = {
"""
    for engine,d in data.items():
        text += f'  {engine}: {{repo:"{d["repo"]}", version:"{d["version"]}", sha:"{d["sha"]}", graphs:{{\n'
        for name,record in sorted(d["graphs"].items()):
            text += "    "+name+": "+json.dumps(record,separators=(",",":"))+",\n"
        text += "  }},\n"
    text += "};\n"
    if args.check:
        require(TARGET.read_text()==text,"Published lifecycle drift")
    else:
        TARGET.write_text(text)

"""Project versioned API specifications onto the command/receipt boundary.

No credentials, requests to providers, or executable code from a source tree.
The script works offline given the pinned archives. See docs/catalogue.md.
"""
from collections import Counter
from pathlib import Path
import argparse
import json
import re
import subprocess
import tarfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
SOURCES = {
    "seller": ("Amazon Selling Partner", "amzn/selling-partner-api-models", "036245af936731d2e4157d04ad1af93671988b69"),
    "adyen": ("Adyen", "Adyen/adyen-openapi", "80459a281fe4e41a5d81e5ff4545196fac04a3f6"),
    "stripe": ("Stripe", "stripe/openapi", "c5e0ff9a895ac37de637b4f97ff0c0df47c86a5a"),
    "meraki": ("Cisco Meraki", "meraki/openapi", "fb8015cc0f90d2c687af9ff0a7b2d13a672a4db6"),
    "xero": ("Xero", "XeroAPI/Xero-OpenAPI", "154bf85f474d233d4d65d224690774e5e2504b95"),
    "twilio": ("Twilio", "twilio/twilio-oai", "a3e114330c3a24cf88118553ce9d4c69b7c0b67c"),
    "google": ("Google", "googleapis/google-api-go-client", "a5326bf20360a5360177851704aa3bced6e87985"),
    "aws": ("AWS", "aws/api-models-aws", "88ab1a994561feb7bb5b19a15c159646b392e552"),
}


def models(base, src):
    if src == "stripe":
        yield "openapi/spec3.json", json.loads((base / "stripe.spec.json").read_bytes())
        return
    with tarfile.open(base / (src + ".tgz"), "r|gz") as archive:
        for member in archive:
            path = member.name.partition("/")[2]
            if not member.isfile():
                continue
            if src == "xero" and re.fullmatch(r"xero[-_][^/]+\.yaml", path):
                # Parse untrusted YAML in safe mode with date and time scalars.
                cmd = ["ruby", "-rjson", "-ryaml", "-rdate", "-e", "print JSON.generate(YAML.safe_load(STDIN.read, permitted_classes: [Time, Date]))"]
                data = subprocess.check_output(cmd, input=archive.extractfile(member).read())
                yield path, json.loads(data)
            elif path.endswith(".json") and (
                (src in ("seller", "aws") and path.startswith("models/"))
                or (src == "adyen" and path.startswith("json/"))
                or (src == "meraki" and path == "openapi/spec3.json")
                or (src == "twilio" and path.startswith("spec/json/"))
                or (src == "google" and re.fullmatch(r"[^/]+/v\d+/[^/]+-api.json", path))
            ):
                yield path, json.load(archive.extractfile(member))


def category(src, service, op):
    if src == "seller":
        return "Logistics" if re.search("shipment|fulfillment|shipping|warehouse|inbound|delivery|packing|transport", op, re.I) else "E-commerce"
    if src == "meraki":
        return "Networking"
    if src == "xero":
        return "Payroll" if "payroll" in service else "Accounting"
    if src in ("stripe", "adyen"):
        if re.search("tax|invoice|creditnote|accounting", op, re.I):
            return "Accounting"
        if re.search("subscription|usage|meter|plan", op, re.I):
            return "Software subscriptions"
        if re.search("checkout|promotion|shipping|coupon|product|price|cart", op, re.I):
            return "E-commerce"
        return "Payments"
    if src == "twilio":
        return "Telecommunications"
    for name, match in [
        ("Networking", "route-53|global-accelerator|api-gateway|app-mesh|direct-connect|interconnect|^domains$|internetmonitor|elasticloadbalancing|^elb"),
        ("Cybersecurity", "acm-pca|^privateca|^dlp$|pca-connector|^acm$|signer|verifiedaccess"),
        ("Healthcare administration", "medical-imaging|healthlake|healthcare|connecthealth"),
        ("Media", "dfareporting|realtimebidding|searchads|doubleclick|rtbfabric|blogger|games|gamelift"),
        ("Logistics", "supplychain"),
        ("Software delivery", "codeconnections|developerconnect|devops-agent|cloudbuild|^container$|^testing$|^imagebuilder"),
        ("Finance operations", "bcm-dashboards"),
        ("Marketplaces", "retail|authorizedbuyersmarketplace|^marketplace|cloudchannel"),
        ("Data platforms", "kafkaconnect|firebasedataconnect|timestream|^emr|firestore|^mq$|^eventbridge|^schemas|^pipes$"),
        ("Enterprise software", "^gmail$|^connectors$|^workflowexecutions|^ssm-guiconnect|^service-catalog|^customer-profiles"),
        ("Machine learning", "^sagemaker|^ml$|documentai|elementalinference"),
        ("Media", "media|video|streaming|ivs|transcoder|broadcast|youtube|livestream|elastictranscoder|chime|nimble|deadline|interactivevideo"),
        ("Telecommunications", "connect|voice|pinpoint|enduser|sip|telecom|contactcenter|dialogflow|chat|workmail|^ses|messaging|sms|mailmanager|wickr"),
        ("Earth observation", "earthengine|groundstation|geospatial|lookoutvision|location|maps|routes"),
        ("Industrial IoT", "iot|twinmaker|sitewise|greengrass|fleetwise|robomaker|lookoutequipment"),
        ("Healthcare administration", "healthlake|healthcare|medicalimaging|healthimaging"),
        ("Networking", "network|vpc|privateca|directconnect|route53|dns|loadbalanc|interconnect|cloudfront|globalaccelerator|appmesh|servicedirectory|apigateway|serviceconnect|cloudwan|apigee|servicediscovery"),
        ("Cybersecurity", "security|guardduty|waf|accessanalyzer|firewall|inspector|identity|shield|audit|cognito|sso|accesscontextmanager|verifiedpermissions|detective|iam|macie|workspacesweb|fraud|assuredworkloads|cloudtrail"),
        ("Data platforms", "bigquery|glue|athena|elasticmapreduce|redshift|databrew|kinesis|dms|firehose|data|lake|sql|dataplex|db|document|kafka|search|elasticache|opensearch|rds|cache|graph|spanner|redis|alloy|memory|pubsub|quicksight|table|looker|analytic|msk|migration|neptune|sqs|dax"),
        ("Machine learning", "sagemaker|bedrock|forecast|aiplatform|automl|vertex|personalize|rekognition|textract|comprehend|^lex|translate|speech|^ai|polly|discoveryengine|machinelearning|transcribe|model|deepracer|kendra|agent"),
        ("Software delivery", "code|artifact|deploy|cloudbuild|container|ecr|devops|developer|cloud9|cloudformation|proton|devicefarm|monitoring|cloudwatch|observability|logging|xray|grafana|trace|appconfig|config|cloudcontrol|appsync|appengine|firebase"),
        ("Storage and recovery", "backup|elasticfilesystem|filestore|storage|s3|fsx|transfer|vault|glacier|datasync|efs|snowball|drs|recovery"),
        ("Marketplaces", "marketplace|product|merchant|retail|shopping|commerce|businessprofile|seller|partner"),
        ("Education", "classroom|education"),
        ("Finance operations", "billing|billingconductor|cost|tax|payments|pricing|finspace|budgets|invoic|saving|purchase|advisory"),
        ("Enterprise software", "workspaces|workdocs|workflows|workspace|directory|appflow|appfabric|honeycode|admin|license|calendar|drive|sheets|gmail|forms|tasks|slides|docs|groups|people|meet|organizations|servicecatalog|support|reseller|chrome|mobile|android"),
    ]:
        if re.search(match, service, re.I):
            return name
    return "Cloud infrastructure"


def words(text):
    return " ".join(re.sub(r"([A-Z])([A-Z][a-z])", r"\1 \2", re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", re.sub("[^A-Za-z0-9]+", " ", text))).split())


def slug(text):
    return "-".join(words(text).lower().split())


# Select mutations with a concrete precondition and an observable result.
# Exclude diagnostics, secrets and access/credential operations from the library.
def eligible(name):
    return not re.search(
        r"^(get|describe|list|search|query|read|test|validate|check|lookup|scan|find|preview|simulate|verify|batchget|head|batchdescribe|fetch|detect|estimate|predict|recommend|suggest|filter|select|generatepresigned|dryrun|evaluate|explain|analyze|analyse|compare)|"
        r"password|credential|secret|accesskey|apikey|privatekey|publickey|keypair|generatetoken|authtoken|bearertoken|sessiontoken|signingkey|decrypt|encrypt|exploit|vulnerabil|penetration|malware|impersonat|attack|biological|genomic|sequencegen|ransomware",
        name.replace("-", ""), re.I) and len(name) > 3


def emit(src, file, service, name, section, required, output, success, errors=(), token="", tracking=False, enums=None):
    if re.search("omics|testcard|preview|websecurityscanner|kms|cloudhsm|payment-cryptography|iotsecuretunneling|cloudshell|codeguru-security|inspector|fis$", service, re.I):
        return
    if re.search("sandbox|probe|^startscan|scanner|scanning|onDemandScan|AuthSession|AdminInitiateAuth|AuthChallenge|AccountTakeover|bruteforce|TestCard|ActivateKey|SigningCertificate|login|impersonate|initiateauth|reconnaissance|keymaterial|ExecCommand|RunCommand|SendCommand|StartSession|StartSSO|StartSSH", name, re.I):
        return
    required = sorted(set(required))
    if not required or not output or not success or not eligible(name.split(".")[-1]) or not eligible("op"+service+name) or not re.fullmatch(r"[a-zA-Z0-9.:-]+", name.replace("_","")):
        return
    if any(not re.fullmatch(r"[\w.:-]+", k) for k in required):
        return
    if any(re.search("password|secret|privatekey|credential|authtoken|accesskey", k, re.I) for k in required):
        return
    # The adapter may require stronger evidence than the wire protocol. Only
    # individual response members declared in the source may serve as witnesses.
    status, values = "", []
    for field, cases in (enums or {}).items():
        if re.search(r"(state|status|resultcode)$", field, re.I) and 2 <= len(cases) <= 64 and all(isinstance(v, str) and v for v in cases):
            status, values = field, cases
            break
    fields = sorted((f for f in output if re.fullmatch(r"[a-zA-Z_][\w.:-]*", f) and not re.search("password|token|secret|keymaterial|credential|url|privatekey|^links$|^errors?$|^warnings?$|metadata|^message$", f, re.I)),
                    key=lambda f: (not bool(re.search("(id|arn|sid|ref|number|name|state|status|version|etag|reference)$", f, re.I)), len(f), f))
    if not fields:
        return
    if tracking:
        fields = ["name"]
    if status:
        fields = [status] + [f for f in fields if f != status]
    yield dict(src=src, file=file, industry=category(src, service, name), service=service, name=name, section=section,
               required=required, receipts=fields[:5], success=str(success), errors=sorted(set(errors))[:8],
               token=token, tracking=tracking, status=status, values=values)


def smithy(path, doc):
    shapes = doc["shapes"]
    service = path.split("/")[1]
    for key, op in shapes.items():
        traits = op.get("traits", {})
        if op["type"] != "operation" or "smithy.api#readonly" in traits or "smithy.api#deprecated" in traits:
            continue
        name = key.split("#")[-1]
        inputs = shapes.get(op["input"]["target"], {}).get("members", {})
        output = shapes.get(op["output"]["target"], {}).get("members", {})
        required = [k for k, f in inputs.items() if "smithy.api#required" in f.get("traits", {})]
        token = next((k for k, f in inputs.items() if "smithy.api#idempotencyToken" in f.get("traits", {})), "")
        enums = {}
        for k, member in output.items():
            field = shapes.get(member["target"], {})
            if field.get("type") == "enum":
                enums[k] = [v.get("traits", {}).get("smithy.api#enumValue", label) for label, v in field["members"].items()]
            elif "smithy.api#enum" in field.get("traits", {}):
                enums[k] = [v["value"] for v in field["traits"]["smithy.api#enum"]]
        # Bind to the SDK response shape for all Smithy transports.
        errors = [e["target"].split("#")[-1] for e in op.get("errors", [])]
        yield from emit("aws", path, service, name, key, required, output, op["output"]["target"].split("#")[-1], errors, token, enums=enums)


def discovery(path, doc):
    def methods(node):
        yield from node.get("methods", {}).values()
        for child in node.get("resources", {}).values():
            yield from methods(child)
    for method in methods(doc):
        if method.get("deprecated") or method["httpMethod"] not in ("POST", "PUT", "PATCH", "DELETE"):
            continue
        name = method["id"].partition(".")[2]
        output = method.get("response", {}).get("$ref", "")
        fields = doc.get("schemas", {}).get(output, {}).get("properties", {})
        tracking = {"done", "name", "error", "response"} <= fields.keys()
        required = [key for key, v in method.get("parameters", {}).items() if v.get("required")]
        body = doc.get("schemas", {}).get(method.get("request", {}).get("$ref", ""), {})
        required += ["body." + key for key, v in body.get("properties", {}).items()
                     if method["id"] in v.get("annotations", {}).get("required", [])]
        enums = {k: v.get("enum", []) for k, v in fields.items()}
        section = method["httpMethod"] + " " + method["path"]
        yield from emit("google", path, doc["name"], name, section, required, fields, output, tracking=tracking, enums=enums)


def openapi(src, path, doc):
    def deref(obj):
        if "$ref" in obj:
            if not obj["$ref"].startswith("#/"):
                return {}
            keys = obj["$ref"][2:].split("/")
            obj = doc
            for key in keys:
                obj = obj.get(key, {})
        return obj
    def schema(node):
        contents = node.get("content", {})
        value = contents.get("application/json", next(iter(contents.values()), node))
        return deref(value.get("schema", {}))
    service = re.sub(r"[-_](v?\d+.*)$", "", Path(path).stem)
    if src == "stripe":
        service = "Stripe"
    if src == "meraki":
        service = "Dashboard"
    for route, block in doc.get("paths", {}).items():
        for verb, op in block.items():
            if verb not in ("post", "put", "patch", "delete") or op.get("deprecated") or not op.get("operationId"):
                continue
            name = op["operationId"]
            if re.search("test_helpers|/sandbox|^/v2/core/events", route, re.I):
                continue
            parameters = [deref(p) for p in block.get("parameters", []) + op.get("parameters", [])]
            body = schema(deref(op.get("requestBody", {})))
            required = []
            token = ""
            for param in parameters:
                if param.get("in") == "body":
                    body = schema(param)
                elif param.get("name", "").lower() == "idempotency-key":
                    token = param["name"]
                elif param.get("required") and param.get("in") in ("query", "path", "header"):
                    required.append(param["name"])
            required += ["body." + field for field in body.get("required", [])]
            codes = sorted(k for k in op.get("responses", {}) if re.fullmatch("20[012]", k))
            if not codes:
                continue
            output = schema(deref(op["responses"][codes[0]])).get("properties", {})
            if not output:
                continue
            enums = {k: deref(v).get("enum", []) for k, v in output.items()}
            errors = [k for k in op["responses"] if re.fullmatch("[45][0-9]{2}", k)]
            yield from emit(src, path, service, name, verb.upper() + " " + route, required, output, codes[0], errors, token, enums=enums)


def collect(base):
    for src in SOURCES:
        # Ignore superseded API revisions and preview builds.
        by_name = {}
        for path, doc in models(base, src):
            items = smithy(path, doc) if src == "aws" else discovery(path, doc) if src == "google" else openapi(src, path, doc)
            for item in items:
                key = (item["service"] if src in ("aws", "google") else "", slug(item["name"]))
                rev = tuple(map(int, re.findall(r"\d+", path)))
                if key not in by_name or rev > by_name[key][0]:
                    by_name[key] = (rev, item)
        yield from (item for _, item in by_name.values())


def select(rows):
    def rank(row):
        verb = words(row["name"].split(".")[-1]).split()[0].lower()
        score = 2 * min(4, len(row["required"])) + min(3, len(row["receipts"]))
        score += 8 * bool(row["token"]) + 8 * bool(row["status"]) + 4 * row["tracking"]
        score += 5 * (verb not in ("create", "delete", "update", "patch", "put", "insert"))
        return (-score, row["src"], row["service"], row["name"])
    selected = []
    seen = set()
    for row in sorted(rows, key=rank):
        # A distinct service name, URL, ID or API release is insufficient.
        # Compare actual guard and receipt sets in addition to action identity.
        guard = tuple(map(str.lower, row["required"]))
        result = tuple(map(str.lower, row["receipts"]))
        signature = (guard, result, row["tracking"], tuple(row["values"]), bool(row["token"]))
        if signature in seen:
            continue
        seen.add(signature)
        selected.append(row)
    return sorted(selected, key=lambda r: (r["src"], r["service"], r["name"]))


def render(rows):
    # Keep publication metadata separate so repeated endpoints share one URL.
    publications = {}
    entries = []
    for row in rows:
        src = row["src"]
        publisher, repo, sha = SOURCES[src]
        url = f'https://github.com/{repo}/blob/{sha}/{row["file"]}'
        source = publications.setdefault(url, [len(publications), publisher, row["service"]])
        operation = row["name"]
        identifier = src + "." + slug(row["service"] + " " + operation)
        entries.append([identifier, source[0], row["industry"], operation, row["section"], row["required"], row["token"],
                        row["success"], row["receipts"], row["errors"], row["tracking"], row["status"], row["values"]])
    assert len(set(e[0] for e in entries)) == len(entries)
    def lines(rows):
        return ",\n".join(json.dumps(row, ensure_ascii=True, separators=(",", ":")) for row in rows)
    files = [[publisher, service, url] for url, (_, publisher, service) in publications.items()]
    return ("// Derived factual fields only. Rebuild with apps/web/scripts/extract-contracts.py.\n"
            "export const publications: string[][] = [\n" + lines(files) + "\n];\n"
            "export const operations: [string, number, string, string, string, string[], string, string, string[], string[], boolean, string, string[]][] = [\n" + lines(entries) + "\n];\n")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path, help="Private local source cache")
    p.add_argument("--download", action="store_true")
    p.add_argument("--check", action="store_true")
    args = p.parse_args()
    if args.download:
        args.directory.mkdir(parents=True, exist_ok=True)
        for key, (_, repo, sha) in SOURCES.items():
            file = args.directory / (key + ".tgz")
            url = f"https://codeload.github.com/{repo}/tar.gz/{sha}"
            if key == "stripe":
                file = args.directory / "stripe.spec.json"
                url = f"https://raw.githubusercontent.com/{repo}/{sha}/openapi/spec3.json"
            with urllib.request.urlopen(url, timeout=120) as response:
                file.write_bytes(response.read())
    selection = select(list(collect(args.directory)))
    print(Counter(row["src"] for row in selection))
    print(Counter(row["industry"] for row in selection))
    data = render(selection)
    output = ROOT / "src/catalogue/operations.ts"
    if args.check:
        if output.read_text() != data:
            raise ValueError("Published operations differ from the source projections")
    else:
        output.write_text(data)


if __name__ == "__main__":
    main()

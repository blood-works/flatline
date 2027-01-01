import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Archives";
function bagit(section: string, rule: string, boundary: string): Authority {
  return {
    publisher: "IETF", title: "RFC 8493 · The BagIt File Packaging Format (V1.0)",
    url: "https://www.rfc-editor.org/rfc/rfc8493.html#section-" + section.split(" ")[0],
    section, rule, boundary,
  };
}
function reference(symbol: string, scope: string) {
  const file = "apps/demo/tests/stacks/preservation_stack_tests.blood";
  return example(symbol, scope, file, file, symbol);
}

export const preservationMachines: Workflow[] = [
  {
    id:"preservation.bag-declaration", title:"Recognise a BagIt 1.0 declaration", industry,
    pattern:"Ordered declaration validation", keywords:"BagIt bagit.txt Tag-File-Character-Encoding UTF-8 version BOM",
    summary:"Recognise the package version before selecting an encoding for the remaining tag files.",
    owner:"The library deposit parser owns declaration decoding before any other tag inspection.",
    identity:"Pin accession request, immutable package revision and the exact declaration bytes.",
    invariant:"Read bagit.txt as UTF-8 without a byte order mark. Its second line specifies how to decode other tag files.",
    recovery:"Route unsupported encodings or older bag formats to review. Require a new revision for changed declaration bytes.",
    source:bagit("2.1.1 · Bag Declaration","The declaration has exactly two ordered lines, version then tag encoding. The declaration itself uses UTF-8 without a BOM.","The adapter validates raw bytes, syntax and registered encodings. Only version 1.0 enters this local profile."),
    reference:reference("BagDeclaration","Tests version and encoding decisions over parsed facts. An unsupported registered encoding can require review without being malformed."),
    ...chart("Open",["Recognised","Review"],[
      ["Open","Version","Well-formed declaration names 1.0","Versioned","Check the second line."],
      ["Open","Other","Different version","Review","Select another profile."],
      ["Open","Malformed","Invalid bytes, syntax or line count","Review","Hold the declaration."],
      ["Versioned","Encoding","Supported declared encoding","Recognised","Permit tag parsing."],
      ["Versioned","Unsupported","Encoding cannot be processed","Review","Withhold automatic parsing."],
    ],[
      ["Supported declaration","Version Encoding","Recognised","Decode remaining tags using the specified encoding."],
      ["Legacy version","Other","Review","Do not infer 1.0 rules."],
      ["Extra line","Malformed","Review","Hold the malformed declaration."],
      ["Unavailable decoder","Version Unsupported","Review","Preserve the submitted bytes."],
    ]),
  },
  {
    id:"preservation.payload-oxum", title:"Check the optional payload byte and file totals", industry,
    pattern:"Payload size preflight", keywords:"BagIt bag-info.txt Payload-Oxum octet count stream count incomplete",
    summary:"Compare both dimensions of Payload-Oxum before expensive verification. Continue to full checks even when the totals match.",
    owner:"The deposit inventory reader measures only payload files under the frozen data directory.",
    identity:"Bind the optional metadata field and the observed payload inventory to the same package revision.",
    invariant:"An omitted value is allowed. A present value must be unique and encode both totals. Equality never establishes bag validity.",
    recovery:"Hold malformed or mismatching totals. Re-inventory the frozen package before deciding whether a replacement deposit is needed.",
    source:bagit("2.2.2 · Bag Metadata, Payload-Oxum","The optional octet and stream counts are a quick completeness check. The field cannot repeat or replace checksum validation.","This local preflight holds a mismatch for investigation. The adapter parses the decimal pair without rounding."),
    reference:reference("BagOxum","Tests independent byte and file counts, malformed metadata and the optional absence path."),
    ...chart("Open",["Continue","Review"],[
      ["Open","Absent","No Payload-Oxum supplied","Continue","Proceed to standard inspection."],
      ["Open","Declared","Exactly one valid octet and file pair","Expected","Measure the payload."],
      ["Open","Invalid","Repeated or malformed field","Review","Request review."],
      ["Expected","Match","Both measured counts equal the declaration","Continue","Proceed to standard inspection."],
      ["Expected","Mismatch","Either measured count differs","Review","Hold this inventory."],
    ],[
      ["No quick check","Absent","Continue","Do not skip validation."],
      ["Both counts agree","Declared Match","Continue","No validity certificate yet."],
      ["Same bytes, extra file","Declared Mismatch","Review","Report the file count discrepancy."],
      ["Repeated field","Invalid","Review","Do not select an arbitrary value."],
    ]),
  },
  {
    id:"preservation.manifest-coverage", title:"Check coverage in every payload manifest", industry,
    pattern:"Independent manifest coverage", keywords:"BagIt payload manifest path inventory file omission duplicate entry",
    summary:"Require each payload manifest to describe the complete inventory. Partial lists cannot satisfy the rule by combining their contents.",
    owner:"The preservation inventory service compares each manifest independently against the same payload tree.",
    identity:"Freeze the file inventory and ordered manifest list. Scope each evidence receipt to package revision, manifest name and ordinal.",
    invariant:"At least one manifest must exist. Each must list every payload path exactly once and exclude out-of-scope entries.",
    recovery:"Resume at the first unverified ordinal using the same inventory revision. Hold missing, duplicate or invalid paths for review.",
    source:bagit("2.1.3 · Payload Manifest and section 3","Each BagIt 1.0 payload manifest must independently list every payload file exactly once. A manifest cannot name directories or files outside the payload.","The adapter checks the complete path set and formatting. The reducer sequences those checks and rejects repeated ordinals."),
    reference:reference("ManifestCoverage","A successful Checked report attests exact inventory equality for one manifest. The ordinal gate alone does not inspect paths."),
    ...chart("Open",["Covered","Incomplete"],[
      ["Open","Missing","No payload manifest","Incomplete","Hold the deposit."],
      ["Open","Inventory","Positive number of manifests","Checking","Request the first comparison."],
      ["Checking","Next","Expected nonfinal manifest passes","Checking","Request the next ordinal."],
      ["Checking","Last","Expected final manifest passes","Covered","Report manifest count."],
      ["Checking","Failed","Current manifest fails inventory comparison","Incomplete","Stop on the first failure."],
    ],[
      ["Two complete lists","Inventory Next Last","Covered","Each manifest independently passed."],
      ["Second list missing a path","Inventory Next Failed","Incomplete","The first list cannot cover the missing entry."],
      ["Absent manifest","Missing","Incomplete","Do not accept an unlisted payload."],
    ]),
  },
  {
    id:"preservation.bag-validity", title:"Separate BagIt completeness from validity", industry,
    pattern:"Complete inventory and verification receipt", keywords:"BagIt validation fixity checksum tag manifest payload completeness",
    summary:"Require complete structure and a positive verification report covering every payload and tag manifest checksum.",
    owner:"The preservation validator owns the report. The deposit journal checks its scope and immutable revision.",
    identity:"Bind the complete package revision, declared manifests, verifier identity and verification report ID.",
    invariant:"A complete bag still needs every required verification. An absent or partial report cannot certify validity.",
    recovery:"Resume unfinished verification against unchanged bytes. Preserve a mismatch report and isolate the failed revision. Reject reports for another revision.",
    source:bagit("3 · Complete and Valid Bags","Completeness includes required elements, file presence, inventory coverage and format conformance. Validity additionally requires successful verification of all listed checksums.","The example consumes trusted verification results. It neither reads files nor performs checksum computation."),
    reference:reference("BagValidity","Complete means all structural checks passed. Report false means a confirmed verification failure, distinct from an outstanding report."),
    ...chart("Open",["Valid","Invalid","Incomplete"],[
      ["Open","Complete","All structural checks passed for a positive revision","Verifying","Request complete verification."],
      ["Open","Missing","Required completeness evidence failed","Incomplete","Hold without certifying."],
      ["Verifying","Passed","All checksums verified for this revision","Valid","Record the validation evidence."],
      ["Verifying","Failed","Matching report confirms a mismatch","Invalid","Quarantine the candidate."],
    ],[
      ["Complete but pending","Complete","Verifying","No certification yet."],
      ["Fully verified","Complete Passed","Valid","Record the scoped report."],
      ["Tag mismatch","Complete Failed","Invalid","A failed tag check prevents validity."],
      ["Missing listed file","Missing","Incomplete","Do not claim the bag is complete."],
    ]),
  },
];

export const preservationStack: Workflow[] = [
  {
    id:"preservation.bag-intake", title:"Screen a library deposit before validation", industry,
    pattern:"Declaration and optional inventory check", keywords:"BagIt library accession data intake screening oxum",
    summary:"Establish the tag encoding and apply any supplied count check before opening the full audit.",
    owner:"The library intake service owns the frozen deposit and the preflight decision.",
    identity:"Assign a new immutable revision for each submission. Correlate both screening results with that revision.",
    invariant:"Prepared grants permission to run the audit only. It never permits accession by itself.",
    recovery:"Resume the outstanding screening check on the original bytes. Escalate an unsupported profile or count discrepancy with its source metadata.",
    composition:{
      level:"Workflow",
      components:[
        {id:"preservation.bag-declaration",role:"Select the tag decoder",contract:"ReadTags authorises inspection of bag-info.txt on the same revision. Hold maps to Issue."},
        {id:"preservation.payload-oxum",role:"Screen inventory totals",contract:"Inspect after either absence or confirmed equality maps to Proceed. A mismatch or malformed field yields Issue."},
      ],
      storage:"Commit the intake decision, decoder selection and count evidence with the audit request under expected revision.",
      failure:"Quarantine suspect metadata without editing the deposited files. A replacement submission gets a fresh identity.",
    },
    reference:reference("BagIntake","Local routing over parsed declaration and count evidence. No file access or repository writes."),
    ...chart("Open",["Prepared","Held"],[
      ["Open","Begin","Positive package revision","Declaring","Inspect the declaration."],
      ["Declaring","Recognised","Same revision and supported declaration","Measuring","Check optional totals."],
      ["Declaring","Issue","Current declaration blocked","Held","Retain parser diagnostics."],
      ["Measuring","Proceed","Matching inventory screen permits audit","Prepared","Report intake readiness."],
      ["Measuring","Issue","Current screen failed","Held","Retain the discrepancy."],
    ],[
      ["Screen passed","Begin Recognised Proceed","Prepared","Request validation only."],
      ["Unsupported version","Begin Issue","Held","Skip tag parsing."],
      ["Size discrepancy","Begin Recognised Issue","Held","Do not start verification."],
    ]),
  },
  {
    id:"preservation.bag-audit", title:"Audit a frozen archive package", industry,
    pattern:"Inventory and fixity audit", keywords:"BagIt payload files tag manifests archive validity report",
    summary:"Combine full manifest coverage with independent structure checks and a verification report for the same frozen package.",
    owner:"The preservation review service joins inventory and external validator reports.",
    identity:"Pin package revision, full manifest count, exact inventory snapshot and validator run identity.",
    invariant:"Manifest coverage alone cannot prove all listed tag files exist or that the bag is valid.",
    recovery:"Resume only the missing inspection. Reject stale receipts, preserve failed checks and require a new audit if the package changes.",
    composition:{
      level:"Workflow",
      components:[
        {id:"preservation.manifest-coverage",role:"Compare inventories",contract:"Ready supplies the verified manifest count. Attach independent evidence of remaining completeness checks before Covered."},
        {id:"preservation.bag-validity",role:"Check complete verification",contract:"Enter Complete only after all structural checks pass. Certify supplies the matching revision. Hold becomes Issue."},
      ],
      storage:"Persist the ordered comparison receipts and structural findings. Commit Evidence with the full validator report reference atomically.",
      failure:"An incomplete scan stays pending. Missing required files or a confirmed mismatch hold the deposit without admission.",
    },
    reference:reference("BagAudit","Local verification gate for a fully materialised package. Covered includes the independent completeness predicate."),
    ...chart("Open",["Verified","Held"],[
      ["Open","Begin","Positive revision and manifest count","Inventory","Inspect every payload manifest."],
      ["Inventory","Covered","Matching revision and count plus all remaining structural checks","Checking","Request full verification."],
      ["Inventory","Incomplete","Manifest coverage passes but another structural check fails","Held","Report incomplete package."],
      ["Inventory","Issue","Manifest comparison failed","Held","Report inventory error."],
      ["Checking","Certified","Verification passed on the same revision","Verified","Forward validation evidence."],
      ["Checking","Issue","Verified mismatch","Held","Keep the failed report."],
    ],[
      ["Verified package","Begin Covered Certified","Verified","Release evidence once."],
      ["Missing tag file","Begin Incomplete","Held","Do not accept coverage alone."],
      ["Manifest failure","Begin Issue","Held","Stop before validation."],
      ["Failed verification","Begin Covered Issue","Held","Do not issue a certificate."],
    ]),
  },
  {
    id:"preservation.deposit", title:"Digital library preservation deposit", industry,
    pattern:"Validated repository accession", keywords:"digital preservation library repository archival ingest BagIt accession receipt recovery",
    summary:"Move a frozen package through screening and validation before requesting repository accession. Reconcile a lost response against the original request.",
    owner:"The archive coordinator owns admission policy. The repository owns accession identifiers and authoritative receipts.",
    identity:"Bind collection, depositor, submission and immutable package revision. Assign one accession intent key per approved deposit revision.",
    invariant:"Only a matching full validation report can authorise accession. A missing repository response cannot justify another submission.",
    recovery:"Restore the active review from its evidence journal. Reconcile uncertain accession by original key and package revision. Keep unproven outcomes parked for operator investigation.",
    composition:{
      level:"System",
      components:[
        {id:"preservation.bag-intake",role:"Deposit screening",contract:"Intake binds the frozen submission. Enrich Prepared with the inventory manifest count. Zero or any intake issue blocks the deposit."},
        {id:"preservation.bag-audit",role:"Package assurance",contract:"Audit carries revision and expected manifest count. Evidence authorises one accession request. An unsuccessful review maps to Issue."},
      ],
      storage:"Commit consumed child signals and each next intent with the parent revision. Record the accession key before dispatch and link one authoritative receipt to the frozen package.",
      failure:"Keep suspect deposits private. Do not modify archived content or invent a successful receipt. Lost replies trigger a lookup only.",
    },
    reference:reference("PreservationDeposit","Local library policy with a synthetic two-manifest integration test and injected verification and accession receipts. No live repository or filesystem."),
    ...chart("Open",["Accessioned","Held"],[
      ["Open","Select","Positive frozen revision","Preparing","Request intake."],
      ["Preparing","Prepared","Matching revision and positive manifest count","Auditing","Request audit."],
      ["Preparing","Missing","Prepared package has no manifest","Held","Report missing inventory."],
      ["Preparing","Issue","Matching intake failed","Held","Hold the submission."],
      ["Auditing","Evidence","Matching positive validation report","Accessioning","Request accession once."],
      ["Auditing","Issue","Matching audit failed","Held","Preserve the failed report."],
      ["Accessioning","Receipt","Matching revision and positive accession ID","Accessioned","Link the repository record."],
      ["Accessioning","Lost","Response uncertain","Reconciling","Look up the original submission."],
      ["Reconciling","Verified","Explicitly verified original receipt","Accessioned","Link the existing accession."],
    ],[
      ["Normal accession","Select Prepared Evidence Receipt","Accessioned","One submission and one link."],
      ["Lost reply","Select Prepared Evidence Lost Verified","Accessioned","Adopt the existing accession without repeating it."],
      ["Empty inventory","Select Missing","Held","Do not start audit."],
      ["Rejected screening","Select Issue","Held","Keep the package private."],
      ["Validation incomplete","Select Prepared Issue","Held","Do not send to the repository."],
    ]),
  },
];

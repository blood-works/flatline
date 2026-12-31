import { entry, index } from "./library.ts";

const areas = [
  ["sync-stack.", "Connect the workflows", "Start with the release register. Follow its intake and transfer workflows down to their individual machines."],
  ["mirror.", "Join independent inventories", "Follow the DynamoDB and BigQuery page cursors separately. Publish a new local inventory only after both traversals have supplied matching evidence."],
  ["collection.", "Apply a WebDAV change report", "Keep the current mirror available until the complete report and every changed resource are staged. Treat a missing property separately from a confirmed removal."],
  ["settlement.", "Recover missed payment notices", "Combine a webhook inbox with a repair feed. Track each downstream queue receipt independently so a partial batch cannot hide missing notices."],
  ["sync.", "Import a snapshot and follow changes", "Keep a durable checkpoint separate from the next page. Make a replacement baseline visible only after validating its scope and completeness."],
  ["integrations.", "Receive and repair deliveries", "Persist authenticated messages before acknowledging them. Drain missed events independently of live delivery. A partial batch needs a decision per member."],
  ["sync-writes.", "Resolve conflicting writes", "Keep the source version with each write. Reconcile a lost reply before issuing another command. Preserve divergent edits until the owner resolves them."],
  ["resilience.", "Bound the retry loop", "Give one layer responsibility for scheduling. Never let a worker, queue and HTTP client retry the same request independently."],
];

export function syncGuide() {
  const item = entry("sync.google-drive-catchup")!;
  return {
    title: "API sync and integration",
    summary: "Follow a change from the source system to a durable checkpoint, then through delivery, conflict resolution and recovery.",
    groups: areas.map(([prefix,title,summary])=>({
      title,summary,
      rows: index.filter(w=>w.id.startsWith(prefix)).map(({id,title,level,pattern,summary})=>({
        id,title,level,pattern,summary,href:"/statecharts/catalogue/"+id,
      })),
    })),
    example: { href:"/statecharts/catalogue/" + item.id + "#blood", ...item.durability! },
    cli: 'flatline --json catalogue search "" --industry "API synchronisation"\nflatline --json catalogue search "" --evidence Pagination --limit 10\nflatline catalogue show mirror.analytics-inventory --format bundle',
  };
}

export function syncMarkdown(){
  const page = syncGuide();
  return ["# " + page.title,"",page.summary,"","```sh",page.cli,"```",
    ...page.groups.flatMap(g=>["","## "+g.title,"",g.summary,"",...g.rows.map(w=>"- ["+w.title+"](/catalogue/v1/"+w.id+".md) · "+w.level+" · "+w.summary)]),
    "","## SQLite restart check","",page.example.scope,"","```sh",page.example.command,"```",""].join("\n");
}

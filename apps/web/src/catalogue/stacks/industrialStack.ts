import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Manufacturing";
function mqtt(section: string, rule: string, boundary: string): Authority {
  return {
    publisher: "OASIS", title: "MQTT Version 5.0",
    url: "https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html",
    section, rule, boundary,
  };
}
function reference(symbol: string, scope: string) {
  const file = "apps/demo/tests/stacks/industrial_stack_tests.blood";
  return example(symbol, scope, file, file, symbol);
}

export const industrialMachines: Workflow[] = [
  {
    id:"industrial.mqtt-session", title:"Reconcile MQTT session state on reconnect", industry,
    pattern:"Session continuity", keywords:"MQTT 5 CONNACK Clean Start Session Present broker client recovery",
    summary:"Compare the broker's Session Present bit with the requested start mode and available client state.",
    owner:"The telemetry subscriber owns its local MQTT session. The broker reports whether it retained the remote session.",
    identity:"Pin broker, tenant, ClientID, connection generation and the corresponding CONNECT options.",
    invariant:"Never resume without both local and broker state. A successful clean start cannot carry Session Present.",
    recovery:"When continuing without broker state discard local MQTT session state but keep application receipts. Close on unexpected remote state and reconcile before reconnecting.",
    source:mqtt("3.2.2.1.1 · Session Present, MQTT-3.2.2-2 through -6","A successful clean start clears session presence. A client missing required state must close. A continuing client must discard stale state when the broker starts fresh.","The adapter verifies packet framing and separates successful and refused CONNACK packets."),
    reference:reference("MqttSession","Accepted carries Clean Start, local state availability and Session Present in that order. Decisions cover one connection attempt."),
    ...chart("Waiting",["New","Resumed","Closed"],[
      ["Waiting","Absent","Successful CONNACK without broker session","New","Reset protocol state."],
      ["Waiting","Present","Non-clean start with matching local and remote session","Resumed","Restore the protocol session."],
      ["Waiting","MissingLocal","Broker resumed but client lacks state","Closed","Close the connection."],
      ["Waiting","Refused","Broker refused the connection","Closed","Do not open a stream."],
    ],[
      ["Broker forgot client","Absent","New","Rebuild the subscription plan."],
      ["State available","Present","Resumed","Restore only the matched session."],
      ["Local state lost","MissingLocal","Closed","Do not infer the missing state."],
      ["Refused connection","Refused","Closed","No subscriptions requested."],
    ]),
  },
  {
    id:"industrial.mqtt-grants", title:"Check two MQTT subscription grants", industry,
    pattern:"Ordered subscription outcomes", keywords:"MQTT SUBSCRIBE SUBACK topic filter QoS 1 reason codes partial downgrade",
    summary:"Require both telemetry filters to obtain the requested QoS 1 ceiling. Distinguish a lower grant from a refusal.",
    owner:"The subscriber binds the response vector to the original ordered filter list.",
    identity:"Scope the outstanding packet identifier to the current connection and immutable filter order. Record the result for each filter separately.",
    invariant:"Only two matching QoS 1 grants admit this profile. A grant ceiling alone cannot prove a publication arrived at QoS 1.",
    recovery:"Inspect each reason code. Reconcile any accepted filters before a new request. Never treat a partial failure as a rollback of all subscriptions.",
    source:mqtt("3.9.2–3.9.3 · SUBACK variable header and payload, Table 3-8","The acknowledgement identifies the subscription request and reports one result per filter in the original order. Granted QoS may be lower than requested.","Local policy requests QoS 1 for two filters. Error identifies the first failed slot while the adapter preserves both codes."),
    reference:reference("MqttGrants","Checks the packet ID and ordered grants. The adapter validates the full reason vector before reducing it."),
    ...chart("Open",["Ready","Limited","Denied"],[
      ["Open","Request","Outstanding packet ID between 1 and 65535","Pending","Retain the two-filter request."],
      ["Pending","Both","Matching SUBACK grants 1 and 1","Ready","Report full coverage."],
      ["Pending","Downgrade","Both accepted but at least one grants 0","Limited","Keep both granted levels for review."],
      ["Pending","Error","Matching SUBACK has a failure in either slot","Denied","Report the first failed slot."],
    ],[
      ["Two grants","Request Both","Ready","Allow the requested profile."],
      ["Second downgraded","Request Downgrade","Limited","Retain the first grant without admitting both."],
      ["Filter refused","Request Error","Denied","Preserve the complete response."],
    ]),
  },
  {
    id:"industrial.mqtt-alias", title:"Resolve inbound MQTT topic aliases", industry,
    pattern:"Connection-scoped alias mapping", keywords:"MQTT PUBLISH Topic Alias Maximum remap reconnect topic name",
    summary:"Resolve a compressed topic reference against the latest named publication on this connection. Drop the mapping on disconnect.",
    owner:"The subscriber decoder owns a separate inbound map per network connection.",
    identity:"Use network generation, direction and alias. Store the resolved topic name independently with each accepted sample.",
    invariant:"An empty topic name needs an existing mapping. Neither reconnect nor session resumption carries the map forward.",
    recovery:"Treat unknown or out-of-range aliases as protocol faults in the adapter. On reconnect initialise an empty map even when the session resumes.",
    source:mqtt("3.3.2.3.4 · Topic Alias, MQTT-3.3.2-7 through -12","A nonempty topic can establish or update a mapping. An alias can then stand for that topic within the same connection and direction.","This inbound example advertises maximum 1. It covers packets using that alias. The protocol adapter handles packets without aliases and disconnect signalling."),
    reference:reference("MqttAlias","Positive handles represent decoded topic names. Process packets in wire order before admitting a sample."),
    ...chart("Empty",["Closed"],[
      ["Empty","Name","Alias 1 with nonempty topic","Mapped","Resolve and retain the topic."],
      ["Mapped","Name","Alias 1 with another named publication","Mapped","Replace the mapping and use the new topic."],
      ["Mapped","Use","Alias 1 with empty name","Mapped","Resolve using the current map."],
      ["Mapped","Disconnect","Connection ends","Closed","Forget the mapping."],
      ["Empty","Disconnect","Connection ends before any mapping","Closed","Retire the empty map."],
    ],[
      ["Compressed sample","Name Use Disconnect","Closed","Use the first topic twice then forget it."],
      ["Alias reassigned","Name Name Use Disconnect","Closed","Resolve the last sample against the replacement topic."],
      ["No named publication","Disconnect","Closed","No alias survives."],
    ]),
  },
  {
    id:"industrial.mqtt-ownership", title:"Accept MQTT QoS 1 delivery ownership", industry,
    pattern:"Ownership before acknowledgement", keywords:"MQTT QoS 1 PUBLISH PUBACK DUP delivery replay packet identifier inbox",
    summary:"Request PUBACK only after accepting message ownership. Treat a reused packet identifier as another delivery requiring a business identity check.",
    owner:"The receiver takes responsibility for each incoming publication. The application journal owns event deduplication.",
    identity:"Bind packet ID to the active connection and exchange. Separately bind plant, device, source event ID and canonical sample digest.",
    invariant:"A matching durable receipt authorises PUBACK for this packet only. Packet ID and DUP cannot identify a unique business sample.",
    recovery:"Reconcile an uncertain save against the inbox. Accept identical redeliveries through a fresh protocol exchange and retain the original sample. Escalate changed payloads.",
    source:mqtt("4.3.2 · QoS 1, MQTT-4.3.2-4 and -5","The receiver acknowledges ownership using the incoming packet ID. After sending PUBACK another publication with that ID is a new protocol message regardless of DUP.","Durable storage before acknowledgement is local policy. Next is admitted only after the prior PUBACK was sent."),
    reference:reference("MqttOwnership","Tests one in-flight incoming message. Puback is a command for the transport, not proof of transmission or downstream processing."),
    ...chart("Open",["Held"],[
      ["Open","Publish","Valid QoS 1 packet ID and positive application event token","Saving","Request durable ownership."],
      ["Saving","Owned","Both packet and event match the committed receipt","Acknowledged","Authorise PUBACK for that packet."],
      ["Saving","Failed","Ownership cannot be established","Held","Escalate without success acknowledgement."],
      ["Acknowledged","Next","Prior PUBACK sent and another valid PUBLISH arrives","Saving","Check the application identity again."],
    ],[
      ["Ownership committed","Publish Owned","Acknowledged","Authorise the matching packet only."],
      ["Reused identifier","Publish Owned Next Owned","Acknowledged","Run a second inbox check even for the same packet ID."],
      ["Uncertain save","Publish Failed","Held","Do not claim durable ownership."],
    ]),
  },
];

export const industrialStack: Workflow[] = [
  {
    id:"industrial.telemetry-admission", title:"Admit a telemetry subscription after reconnect", industry,
    pattern:"Session and grant reconciliation", keywords:"MQTT broker session subscriptions grant coverage device telemetry",
    summary:"Reuse confirmed filter coverage only on a matched session. Otherwise observe a fresh grant decision before releasing buffered samples.",
    owner:"The connection supervisor verifies the session and the current subscription plan.",
    identity:"Fence every callback with the network generation and bind the desired ordered filters to a configuration digest.",
    invariant:"A resumed session without proof of the exact required grants cannot open the application intake.",
    recovery:"Refresh missing grants and retain partial outcomes. Buffer early deliveries in connection order, including publications before SUBACK. Hold the connection on refusal.",
    composition:{
      level:"Workflow",
      components:[
        {id:"industrial.mqtt-session",role:"Determine continuity",contract:"Reset requires fresh grants. Restore requires a separate comparison against the saved plan. Close prevents admission."},
        {id:"industrial.mqtt-grants",role:"Verify filter coverage",contract:"Map Both to Granted only for this generation. Map a downgrade or failed slot to Blocked."},
      ],
      storage:"Persist the desired filter plan and grant vector by broker session. Commit the current generation's admission decision and notice together.",
      failure:"Block ingestion when coverage is incomplete. Reconcile outstanding subscriptions before retiring a failed generation.",
    },
    reference:reference("TelemetryAdmission","Local two-filter policy. Restored includes a verified saved-grants predicate. The MQTT adapter handles actual subscription exchanges."),
    ...chart("Open",["Ready","Held"],[
      ["Open","Begin","Positive network generation","Connecting","Check session continuity."],
      ["Connecting","Reset","New session on current connection","Subscribing","Request both filters."],
      ["Connecting","Refresh","Restored session lacks matching grant evidence","Subscribing","Refresh subscriptions."],
      ["Connecting","Restored","Matching session and complete grants","Ready","Admit this generation."],
      ["Connecting","Blocked","Session unavailable","Held","Alert the supervisor."],
      ["Subscribing","Granted","Both filters confirmed for this generation","Ready","Admit buffered samples."],
      ["Subscribing","Blocked","Coverage incomplete","Held","Withhold admission."],
    ],[
      ["Fresh session","Begin Reset Granted","Ready","Wait for both grants."],
      ["Stale filters","Begin Refresh Blocked","Held","Prevent intake on a downgraded grant."],
      ["Exact continuation","Begin Restored","Ready","Reuse verified coverage."],
      ["Lost session state","Begin Blocked","Held","Start no sample workflow."],
    ]),
  },
  {
    id:"industrial.sample-capture", title:"Capture a topic-bound production sample", industry,
    pattern:"Topic routing and durable receipt", keywords:"MQTT topic alias sample receipt PUBACK telemetry deduplication",
    summary:"Resolve the incoming topic before saving a sample. Forward a single acknowledgement authorisation for a matching durable inbox receipt.",
    owner:"The ingestion worker owns one application event on a fenced delivery.",
    identity:"Pin the connection generation, packet ID and event token. Resolve the topic in wire order and bind it to the device and payload digest.",
    invariant:"An unauthorised topic or unresolved save cannot produce a successful receipt.",
    recovery:"Look up the original event and compare content before accepting replay. Quarantine conflicting payloads and prevent stale connections from acknowledging.",
    composition:{
      level:"Workflow",
      components:[
        {id:"industrial.mqtt-alias",role:"Resolve delivery topic",contract:"Use the live inbound mapping, then validate the resolved topic against the device scope. Route failures to the adapter and hold the sample."},
        {id:"industrial.mqtt-ownership",role:"Certify durable receipt",contract:"Save into the unique event inbox. Map Puback to a parent Receipt only after ownership. Only the parent transport sends PUBACK."},
      ],
      storage:"Commit the sample or validate an identical prior row under its application key. Persist the exchange receipt and parent signal in the same transaction.",
      failure:"A storage fault or untrusted topic blocks successful acknowledgement. Retire the connection if protocol recovery requires it.",
    },
    reference:reference("SampleCapture","Pure checks for a single QoS 1 sample. The adapter supplies topic authorisation and storage evidence."),
    ...chart("Open",["Recorded","Held"],[
      ["Open","Begin","Positive generation, valid packet ID and event","Resolving","Resolve the topic."],
      ["Resolving","Allowed","Current generation and authorised topic","Saving","Save the bound sample."],
      ["Resolving","Denied","Current topic cannot be admitted","Held","Alert without saving."],
      ["Saving","Owned","Generation, packet and event receipt match","Recorded","Forward acknowledgement authority."],
      ["Saving","Failed","No trusted receipt","Held","Investigate persistence."],
    ],[
      ["Committed sample","Begin Allowed Owned","Recorded","Send one receipt to the parent."],
      ["Wrong topic","Begin Denied","Held","Do not store misrouted data."],
      ["Write uncertain","Begin Allowed Failed","Held","Do not send successful PUBACK."],
    ]),
  },
  {
    id:"industrial.telemetry-journal", title:"Read-only factory telemetry journal", industry,
    pattern:"Connection-fenced telemetry ingestion", keywords:"MQTT 5 industrial sensor telemetry QoS 1 subscriber manufacturing replay journal",
    summary:"Admit a verified MQTT subscription, serialise incoming samples and acknowledge each delivery only after durable application ownership.",
    owner:"The telemetry gateway owns one connection epoch. The plant journal owns immutable sample records across connections.",
    identity:"Fence worker commands by broker, subscriber and epoch. Scope one active QoS 1 exchange by packet ID. Deduplicate samples independently by source and event identity.",
    invariant:"No previous connection can acknowledge a new delivery. Each PUBACK needs a matching durable receipt even when the source sample has already been recorded.",
    recovery:"On disconnect retire the old epoch, discard aliases and reconcile pending storage. Start fresh admission on reconnect. Recheck replayed samples without sending acknowledgements from retired connections.",
    composition:{
      level:"System",
      components:[
        {id:"industrial.telemetry-admission",role:"Connection supervisor",contract:"Admit starts verification. Only a matching successful response opens intake. Buffer incoming publications until coverage is known."},
        {id:"industrial.sample-capture",role:"Sample journal",contract:"Capture binds epoch, packet and event. Receipt authorises one transport acknowledgement. Hold the next exchange until PUBACK is sent or the connection ends."},
      ],
      storage:"Persist inbox receipts and fenced acknowledgement intents together. Serialize writes on the active transport. Keep application records across MQTT session resets.",
      failure:"Fence pending acknowledgements on disconnect. Scope this profile to QoS 1 with one in-flight message. It issues no actuator commands and makes no exactly-once transport claim.",
    },
    reference:reference("TelemetryJournal","Synthetic session admission, alias use and replay with injected durable receipts. No live broker or device, storage engine or network transport."),
    ...chart("Open",["Closed","Held"],[
      ["Open","Connect","New positive generation","Admitting","Start admission."],
      ["Admitting","Ready","Verified current generation","Listening","Enable intake."],
      ["Admitting","Incident","Current admission failed","Held","Stop intake."],
      ["Admitting","Disconnect","Current connection ended","Closed","Fence the pending decision."],
      ["Listening","Sample","Current valid QoS 1 delivery","Capturing","Start sample capture."],
      ["Listening","Disconnect","Connection ended","Closed","Retire the epoch."],
      ["Capturing","Receipt","Generation, packet and event all match","Listening","Issue PUBACK on this connection."],
      ["Capturing","Incident","Storage or routing failed","Held","Withhold PUBACK."],
      ["Capturing","Disconnect","Lost connection before receipt","Closed","Fence any later acknowledgement."],
    ],[
      ["Source replay","Connect Ready Sample Receipt Sample Receipt Disconnect","Closed","Verify each delivery against the same business inbox."],
      ["Disconnected during capture","Connect Ready Sample Disconnect","Closed","Reject the late receipt."],
      ["Admission interrupted","Connect Disconnect","Closed","Prevent a stale grant from reopening intake."],
      ["Insufficient grants","Connect Incident","Held","No sample accepted."],
      ["Storage failure","Connect Ready Sample Incident","Held","No successful acknowledgement."],
    ]),
  },
];

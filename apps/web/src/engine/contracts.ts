export type TrafficProfile = "Steady" | "BurstSpike" | "ChaosStorm" | "Combined";
export type BackendKind = "Memory" | "Sqlite" | "SimFs" | "Postgres";
export type ScenarioId = "GreenGrid" | "CommsBlackout" | "EwStorm" | "EmpPowerCut" | "Sandbox";
export type SimMode = "wasm" | "live";
export type SimSpeed = 0.25 | 0.5 | 1 | 2 | 4 | 8;

export const SCENARIO_ID_CODE: Readonly<Record<ScenarioId, number>> = {
  GreenGrid: 0,
  CommsBlackout: 1,
  EwStorm: 2,
  EmpPowerCut: 3,
  Sandbox: 4,
};

export const SCENARIO_ORDER: readonly ScenarioId[] = [
  "GreenGrid",
  "CommsBlackout",
  "EwStorm",
  "EmpPowerCut",
  "Sandbox",
];

export const ACTION_KIND_CODE = {
  crash_pod: 0,
  power_cut: 1,
  dup_webhook: 2,
  toggle_queue: 3,
  spawn_mission: 4,
} as const;

export const INITIAL_BANK_TOTAL = 800_000;
export const INITIAL_TOTAL_STOCK = 240;

export interface FlowCounters {
  submitted: number;
  active: number;
  completed: number;
  compensated: number;
  escalated: number;
  rejected: number;
}

export interface InvariantViolation {
  invariant_name: string;
  workflow_id: string;
  tick: number;
  detail: string;
}

export interface LiveSnapshot {
  seed: number;
  profile: TrafficProfile;
  backend: BackendKind;
  tick: number;
  total_ticks: number;
  virtual_now_ns: number;
  total_workflows: number;
  target_workflows: number;
  total_transitions: number;
  rate_limited: number;
  payments: FlowCounters;
  orders: FlowCounters;
  docs: FlowCounters;
  batches: FlowCounters;
  bank_total: number;
  bank_pending_clearing: number;
  bank_accounts: number[];
  stock_available: number;
  stock_reserved: number;
  stock_shipped: number;
  sku_available: number[];
  sku_reserved: number[];
  sku_shipped: number[];
  double_executions: number;
  unknown_outcomes_pending: number;
  unknown_outcomes_reconciled: number;
  dlq_pending: number;
  dlq_replayed: number;
  disk_crashes_survived: number;
  queue_pause_storm_active: boolean;
  last_event: string;
  tick_transitions_history: number[];
  tick_workflows_history: number[];
  recent_events: string[];
  violations: InvariantViolation[];
}

export interface PodSlotView {
  pod_idx: number;
  queue: string;
  node_name: string;
  active: boolean;
  workflow_id: string;
  activity: string;
  attempt: number;
  lease_remaining_pct: number;
  crashed_cooldown: number;
}

export interface MissionBrief {
  workflow_id: string;
  workflow_type: string;
  status_tag: string;
  revision: number;
  pending_intents: number;
  unknown_intents: number;
  dlq_intents: number;
  updated_at_ns: number;
}

export interface VisualEventMap {
  MissionSpawned: { seq: number; tick: number; workflow_id: string; family: string; label: string };
  VaultCommitted: { seq: number; tick: number; workflow_id: string; revision: number; status_tag: string };
  PodClaimed: { seq: number; tick: number; pod_idx: number; queue: string; workflow_id: string; activity: string; attempt: number };
  PodHeartbeat: { seq: number; tick: number; pod_idx: number; workflow_id: string; attempt: number; lease_remaining_pct: number };
  PodCrashed: { seq: number; tick: number; pod_idx: number; queue: string; workflow_id: string; activity: string; after_effect: boolean };
  UnknownShieldRaised: { seq: number; tick: number; workflow_id: string; idempotency_key: string; activity: string };
  ReconcilerProbed: { seq: number; tick: number; workflow_id: string; idempotency_key: string; resolution: string };
  ExternalEffectApplied: { seq: number; tick: number; workflow_id: string; activity: string; target_label: string; succeeded: boolean };
  WebhookDelivered: { seq: number; tick: number; workflow_id: string; signal_name: string; duplicate: boolean };
  ReturnAckDelivered: { seq: number; tick: number; workflow_id: string; activity: string; succeeded: boolean };
  DlqParked: { seq: number; tick: number; workflow_id: string; idempotency_key: string; activity: string };
  DlqReplayed: { seq: number; tick: number; workflow_id: string; idempotency_key: string };
  VaultPowerCut: { seq: number; tick: number; crash_number: number; leases_dropped: number };
  QueueToggled: { seq: number; tick: number; queue: string; paused: boolean };
  MissionFinished: { seq: number; tick: number; workflow_id: string; family: string; status_tag: string };
}

export type VisualEventKind = keyof VisualEventMap;

export type VisualEvent = {
  [K in VisualEventKind]: { [P in K]: VisualEventMap[K] };
}[VisualEventKind];

export function getVisualEventKind(event: VisualEvent): VisualEventKind | null {
  const keys = Object.keys(event);
  if (keys.length === 0) return null;
  return keys[0] as VisualEventKind;
}

export interface FramePacket {
  schema_version: number;
  source: string;
  cursor_seq: number;
  cursor_reset: boolean;
  scenario: ScenarioId;
  snapshot: LiveSnapshot;
  pods: PodSlotView[];
  paused_queues: string[];
  missions: MissionBrief[];
  events: VisualEvent[];
  consumer_deliveries: number;
  return_acks: number;
  dlq_parked_total: number;
}

export interface AuditEntry {
  seq: number;
  workflow_id: string;
  revision: number;
  at_ns: number;
  kind: string;
  event_name: string;
  detail: string;
  idempotency_key: string;
}

export type ActivityStatus =
  | "Pending"
  | "InFlight"
  | "Succeeded"
  | "Failed"
  | "UnknownOutcome"
  | "DeadLetter";

export interface ActivityIntent {
  idempotency_key: string;
  workflow_id: string;
  workflow_revision: number;
  cmd_index: number;
  queue: string;
  priority: number;
  activity_name: string;
  payload_json: string;
  status: ActivityStatus;
  attempt: number;
  retry_attempt: number;
  lease_owner: string;
  lease_expires_at_ns: number;
  next_attempt_at_ns: number;
  progress_json: string;
  output_json: string;
  error_detail: string;
  created_at_ns: number;
  updated_at_ns: number;
}

export interface WorkflowInspectDetail {
  workflow_id: string;
  workflow_type: string;
  status_tag: string;
  revision: number;
  state_json: string;
  audits: AuditEntry[];
  intents: ActivityIntent[];
}

export interface StatechartEntry {
  name: string;
  workflow_type: string;
  mermaid: string;
}

export interface ClusterNodeStatus {
  node_id: string;
  role: string;
  status: string;
  active_workflow_id: string;
  last_heartbeat_ns: number;
  handled_count: number;
}

export interface LiveClusterStats {
  started_at_ns: number;
  uptime_sec: number;
  store_backend: string;
  events_ingested: number;
  workflows_completed: number;
  transitions_processed: number;
  consumer_deliveries: number;
  return_acks_delivered: number;
  crashes_survived: number;
  unknown_reconciled: number;
  dlq_replayed: number;
  double_executions: number;
  invariant_violations: number;
  events_per_sec: number;
  workflows_per_sec: number;
  nodes: ClusterNodeStatus[];
  active_interference: string | null;
}

export interface LiveFrameResponse {
  seq: number;
  cursor_reset: boolean;
  stats: LiveClusterStats;
  frame: FramePacket;
}

export interface OperatorEvidence {
  actor: string;
  reference: string;
  late_effect_excluded: boolean;
}

export type SimAction =
  | { kind: "crash_pod"; podIdx: number; workerTarget?: string }
  | { kind: "power_cut" }
  | { kind: "dup_webhook" }
  | { kind: "comms_jam"; queue: string }
  | { kind: "toggle_queue"; queue: string; paused?: boolean }
  | { kind: "spawn_mission"; familyIdx: number }
  | {
      kind: "reconcile_intent";
      evidence: OperatorEvidence;
      expectedAttempt: number;
      idempotencyKey: string;
      outcome: "ConfirmedSucceeded" | "ConfirmedNotExecuted" | "ConfirmedFailed";
      outputJson?: string;
      detail?: string;
    }
  | { kind: "replay_dlq"; expectedAttempt: number; evidence: OperatorEvidence; idempotencyKey: string; reason?: string };

export interface ChallengeState {
  spawned: boolean;
  crashed: boolean;
  powerCut: boolean;
  duplicateWebhook: boolean;
  inspected: boolean;
  shielded: boolean;
  conserved: boolean;
}

export interface HudSnapshot {
  mode: SimMode;
  scenario: ScenarioId;
  seed: number;
  speed: SimSpeed;
  paused: boolean;
  connected: boolean;
  backendAvailable: boolean;
  error: string | null;
  frame: FramePacket | null;
  liveStats: LiveClusterStats | null;
  selectedWorkflowId: string | null;
  inspectedWorkflow: WorkflowInspectDetail | null;
  highlightedServiceId: string | null;
  statecharts: StatechartEntry[];
  recentVisualEvents: VisualEvent[];
  challenge: ChallengeState;
  lastUpdatedMs: number;
  lastStepMs: number | null;
}

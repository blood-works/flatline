import type {
  FramePacket,
  LiveClusterStats,
  ScenarioId,
  SimAction,
  SimMode,
  StatechartEntry,
  WorkflowInspectDetail,
} from "./contracts.ts";
export { createLiveClusterSource, type LiveSourceOptions } from "./liveSource.ts";
export { createWasmSandboxSource, type WasmSourceOptions } from "./wasmSource.ts";

export interface SourceStatus {
  connected: boolean;
  backendAvailable: boolean;
  error: string | null;
  liveStats?: LiveClusterStats | null;
  lastStepMs?: number;
}

export interface SimDataSource {
  readonly mode: SimMode;
  start(
    onFrame: (frame: FramePacket, status?: SourceStatus) => void,
    onStatus?: (status: SourceStatus) => void,
  ): Promise<void>;
  stop(): void;
  /** Emits the new frame via `onFrame` (the single delivery path consumed by `SimController`). */
  step(): Promise<FramePacket | null>;
  /** Emits the reset frame via `onFrame` (the single delivery path consumed by `SimController`). */
  setScenario(scenario: ScenarioId, seed: number): Promise<FramePacket | null>;
  /** Emits the resulting frame via `onFrame` (the single delivery path consumed by `SimController`). */
  triggerAction(action: SimAction): Promise<FramePacket | null>;
  inspectWorkflow(workflowId: string): Promise<WorkflowInspectDetail | null>;
  getStatecharts(): Promise<StatechartEntry[]>;
}

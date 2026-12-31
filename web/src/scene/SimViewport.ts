import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { getVisualEventKind, type FramePacket, type PodSlotView, type VisualEvent } from "../engine/contracts.ts";
import { createArcs, type ArcsRig } from "./arcs.ts";
import {
  CONSUMERS,
  EMITTERS,
  HOP_EMITTER_TO_HUB,
  HOP_HUB_TO_RELAY,
  HOP_RELAY_TO_CONSUMER,
  HOP_RETURN_ACK,
  PACKET_SPEED_HOP1,
  PACKET_SPEED_HOP2,
  PACKET_SPEED_HOP3,
  PACKET_SPEED_RETURN,
  PALETTE,
  RELAY_PODS,
  VAULT_META,
  isValidViewportSize,
  normalizeFamilyIndex,
  resolveConsumerForTarget,
  resolveLandmarkTarget,
  resolvePodIndexForQueue,
  type Vec3Like,
} from "./coordinates.ts";
import { createEffects, type EffectsRig } from "./effects.ts";
import { createLandmarks, type LandmarksRig } from "./landmarks.ts";
import { createTerrain, type TerrainRig } from "./terrain.ts";

export type NarrativeTone = "neutral" | "cyan" | "emerald" | "amber" | "crimson" | "violet";

export interface SimViewportCallbacks {
  onClickPod(idx: number): void;
  onClickResumePod?(idx: number): void;
  onClickVault(): void;
  onClickConsumer?(idx: number): void;
  onClickResumeConsumer?(idx: number): void;
  onSelectMission(workflowId: string): void;
  onTelemetry(fps: number, drawCalls: number): void;
  onHeldCounts?(counts: [number, number, number, number]): void;
  onNarrative?(text: string, tone: NarrativeTone): void;
}

interface PendingLegEntry {
  hop: 1 | 2 | 3; // 1 = Hub->Relay, 2 = Relay->Consumer, 3 = Return ACK
  podIdx: number;
  consumerIdx: number;
  familyIdx: 0 | 1 | 2 | 3;
  colorHex: number;
  resuming?: boolean;
  fromConsumer?: boolean;
}

export type QualityMode = "ultra" | "balanced";

interface LabelSlot {
  readonly el: HTMLDivElement;
  lastText: string;
  lastTone: string;
  lastX: number;
  lastY: number;
  lastVisible: boolean;
}

const DEFAULT_CAM_POS = new THREE.Vector3(-0.5, 35.5, 57.5);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 0.8, -1.2);
// On a phone, run the four lanes down the long axis of the viewport.
const PHONE_CAM_POS = new THREE.Vector3(22, 64, -1.2);
const PHONE_INPUTS = ["Pay", "Order", "Docs", "Batch"];
const PHONE_OUTPUTS = ["Funds", "Stock", "Index", "Jobs"];
const PHONE_RELAYS = ["R1", "R2", "R3", "R4"];
const PHONE_HUB = ["Hub", "Cut", "Up", "Check"];
const PHONE_WIDTH = 540;
const TELEMETRY_INTERVAL_SEC = 0.25;
const LINK_RECOVER_FLASH_SEC = 1.5;
const HUB_POWER_CUT_HOLD_SEC = 2.0;
const EW_JAM_HOLD_SEC = 2.2;

const DEFAULT_NARRATIVE =
  "Follow messages from producer to hub, relay and destination. Select a relay to simulate an outage.";

function messageCount(count: number): string {
  return count === 1 ? "1 message" : `${count} messages`;
}

const LABEL_BASE_STYLE =
  "position:absolute;left:0;top:0;pointer-events:none;white-space:nowrap;" +
  "font:600 10px/1 ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;" +
  "letter-spacing:0.06em;padding:3px 6px;border-radius:4px;" +
  "border:1px solid rgba(148,163,184,0.22);background:rgba(6,10,20,0.78);" +
  "color:#cbd5e1;transform:translate3d(-9999px,-9999px,0);will-change:transform;";

const TONE_CSS: Record<string, { border: string; color: string; bg: string }> = {
  neutral: { border: "rgba(148,163,184,0.24)", color: "#cbd5e1", bg: "rgba(6,10,20,0.8)" },
  cyan: { border: "rgba(34,211,238,0.52)", color: "#67e8f9", bg: "rgba(6,22,34,0.86)" },
  emerald: { border: "rgba(16,185,129,0.58)", color: "#6ee7b7", bg: "rgba(4,24,20,0.88)" },
  amber: { border: "rgba(245,158,11,0.82)", color: "#fcd34d", bg: "rgba(38,22,4,0.92)" },
  crimson: { border: "rgba(244,63,94,0.82)", color: "#fda4af", bg: "rgba(40,8,16,0.92)" },
  violet: { border: "rgba(167,139,250,0.6)", color: "#e9d5ff", bg: "rgba(26,12,48,0.9)" },
};

export class SimViewport {
  private readonly container: HTMLElement;
  private readonly callbacks: SimViewportCallbacks;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly terrain: TerrainRig;
  private readonly landmarks: LandmarksRig;
  private readonly arcs: ArcsRig;
  private readonly effects: EffectsRig;

  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private renderPass: RenderPass | null = null;
  private outputPass: OutputPass | null = null;
  private quality: QualityMode = "balanced";

  private readonly labelLayer: HTMLDivElement;
  private readonly labelSlots: LabelSlot[] = [];

  private readonly resizeObserver: ResizeObserver;
  private rafId: number | null = null;
  private disposed = false;
  private contextLost = false;

  private viewportWidth = 0;
  private viewportHeight = 0;
  private lastFrameMs = 0;
  private elapsedSec = 0;
  private telemetryAccumSec = 0;
  private telemetryFrames = 0;
  private lastEventSeq = 0;

  private pointerDownX = 0;
  private pointerDownY = 0;
  private hoverPodIdx = -1;
  private hoverConsumerIdx = -1;
  private hoverVault = false;

  private readonly podSlots: Array<PodSlotView | null> = [null, null, null, null];
  private readonly consumerPositions: readonly [Vec3Like, Vec3Like, Vec3Like, Vec3Like] = [
    CONSUMERS[0].position,
    CONSUMERS[1].position,
    CONSUMERS[2].position,
    CONSUMERS[3].position,
  ];
  private latestBankTotal = 800_000;
  private latestStockTotal = 240;

  // Per-relay, per-endpoint, and hub outage/recovery state driven by authoritative Blood state
  private readonly podRecoverTimer = new Float32Array(4);
  private readonly podQueuePaused = new Uint8Array(4);
  private readonly endpointPausedOverride = new Uint8Array(4);
  private readonly prevPodDown = new Uint8Array(4);
  private readonly consumerRecoverTimer = new Float32Array(4);
  private readonly prevConsumerDown = new Uint8Array(4);

  private hubPowerCutTimer = 0;
  private hubRecoverTimer = 0;
  private prevHubDown = false;
  private ewJamTimer = 0;
  private intermittentPowerEnabled = false;
  private readonly _heldScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly _lastReportedHeld: [number, number, number, number] = [-1, -1, -1, -1];

  private readonly podLabelText: [string, string, string, string] = [
    RELAY_PODS[0].name,
    RELAY_PODS[1].name,
    RELAY_PODS[2].name,
    RELAY_PODS[3].name,
  ];
  private readonly podLabelTone: [string, string, string, string] = [
    "neutral",
    "neutral",
    "neutral",
    "neutral",
  ];
  private readonly podLabelState = new Int8Array(4).fill(-1);
  private readonly podLabelMetric = new Int16Array(4).fill(-1);

  private readonly consumerBaseName: [string, string, string, string] = [
    CONSUMERS[0].shortLabel + " · 800K",
    CONSUMERS[1].shortLabel + " · 240",
    CONSUMERS[2].shortLabel,
    CONSUMERS[3].shortLabel,
  ];
  private readonly consumerBaseTone: [string, string, string, string] = [
    "emerald",
    "cyan",
    "violet",
    "amber",
  ];
  private readonly consumerLabelText: [string, string, string, string] = [...this.consumerBaseName];
  private readonly consumerLabelTone: [string, string, string, string] = [
    "emerald",
    "cyan",
    "violet",
    "amber",
  ];
  private readonly consumerLabelState = new Int8Array(4).fill(-1);
  private readonly consumerLabelHeld = new Int16Array(4).fill(-1);

  private vaultLabelState = -1;
  private vaultLabelHeld = -1;
  private vaultLabelText = VAULT_META.shortLabel;
  private vaultLabelTone: NarrativeTone = "cyan";

  private lastNarrativeKey = -1;
  private lastNarrativeText = "";
  private lastNarrativeTone: NarrativeTone = "neutral";

  private readonly workflowFamilyMap = new Map<string, 0 | 1 | 2 | 3>();
  private readonly workflowPodMap = new Map<string, number>();
  private readonly workflowStage = new Map<string, number>();
  private readonly workflowPendingLegs = new Map<string, PendingLegEntry[]>();

  // Hoisted scratch objects — ZERO allocations inside animate().
  private readonly _raycaster = new THREE.Raycaster();
  private readonly _pointerNdc = new THREE.Vector2();
  private readonly _pickSphere = new THREE.Sphere();
  private readonly _pickHit = new THREE.Vector3();
  private readonly _projVec = new THREE.Vector3();
  private readonly _vaultTop: Vec3Like = { x: 0, y: VAULT_META.deckY - 0.3, z: 0 };

  // Bound callbacks for zero-allocation rAF scheduling & clean removal in dispose().
  private readonly animateBound: (nowMs: number) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onContextLostBound: (e: Event) => void;
  private readonly onContextRestoredBound: () => void;

  constructor(container: HTMLElement, callbacks: SimViewportCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    if (getComputedStyle(container).position === "static") {
      container.style.position = "relative";
    }

    this.scene = new THREE.Scene();

    const initRect = container.getBoundingClientRect();
    const initW = isValidViewportSize(initRect.width, initRect.height) ? initRect.width : 1280;
    const initH = isValidViewportSize(initRect.width, initRect.height) ? initRect.height : 720;
    this.viewportWidth = isValidViewportSize(initRect.width, initRect.height) ? initRect.width : 0;
    this.viewportHeight = isValidViewportSize(initRect.width, initRect.height) ? initRect.height : 0;

    this.camera = new THREE.PerspectiveCamera(42, initW / initH, 0.5, 220);
    this.camera.position.copy(initW < PHONE_WIDTH ? PHONE_CAM_POS : DEFAULT_CAM_POS);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
      alpha: false,
      stencil: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.14;
    this.renderer.info.autoReset = false;
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    if (isValidViewportSize(initRect.width, initRect.height)) {
      this.renderer.setSize(initRect.width, initRect.height, false);
    }
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.target.copy(DEFAULT_CAM_TARGET);
    this.controls.minDistance = 16;
    this.controls.maxDistance = 92;
    this.controls.minPolarAngle = 0.22;
    this.controls.maxPolarAngle = Math.PI * 0.455;
    this.controls.update();

    this.terrain = createTerrain(this.scene);
    this.landmarks = createLandmarks(this.scene);
    this.arcs = createArcs(this.scene);
    this.effects = createEffects(this.scene);

    // Sequential real-event-driven 3-hop callbacks (never fabricates unexecuted hops).
    this.arcs.setHopCallbacks(
      (podIdx, wfId) => {
        this.landmarks.pulseRelay(podIdx);
        if (wfId) {
          this.workflowStage.set(wfId, 4);
          this.dispatchNextPendingLeg(wfId, 2);
        }
      },
      (consumerIdx, wfId) => {
        this.landmarks.pulseConsumer(consumerIdx);
        if (wfId) {
          this.workflowStage.set(wfId, 6);
          this.dispatchNextPendingLeg(wfId, 3);
        }
      },
      (wfId) => {
        this.landmarks.pulseVaultCommit();
        if (wfId) {
          this.workflowStage.set(wfId, 2);
          this.dispatchNextPendingLeg(wfId, 1);
        }
      },
    );

    // Pre-allocated DOM label pool (13 fixed slots — zero innerHTML, strictly textContent).
    this.labelLayer = document.createElement("div");
    this.labelLayer.style.cssText =
      "position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:2;";
    container.appendChild(this.labelLayer);
    const totalLabels = EMITTERS.length + 1 + RELAY_PODS.length + CONSUMERS.length;
    for (let i = 0; i < totalLabels; i++) {
      const el = document.createElement("div");
      el.style.cssText = LABEL_BASE_STYLE;
      this.labelLayer.appendChild(el);
      this.labelSlots.push({ el, lastText: "", lastTone: "", lastX: -99999, lastY: -99999, lastVisible: false });
    }

    this.animateBound = (nowMs) => this.animate(nowMs);
    this.onPointerMoveBound = (e) => this.handlePointerMove(e);
    this.onPointerDownBound = (e) => this.handlePointerDown(e);
    this.onPointerUpBound = (e) => this.handlePointerUp(e);
    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onContextLostBound = (e) => {
      e.preventDefault();
      this.contextLost = true;
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    };
    this.onContextRestoredBound = () => {
      this.contextLost = false;
      this.lastFrameMs = performance.now();
      this.scheduleNextFrame();
    };

    const canvas = this.renderer.domElement;
    canvas.addEventListener("pointermove", this.onPointerMoveBound);
    canvas.addEventListener("pointerdown", this.onPointerDownBound);
    canvas.addEventListener("pointerup", this.onPointerUpBound);
    canvas.addEventListener("webglcontextlost", this.onContextLostBound, false);
    canvas.addEventListener("webglcontextrestored", this.onContextRestoredBound, false);
    window.addEventListener("keydown", this.onKeyDownBound);

    this.resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        this.applyResize(width, height);
      }
    });
    this.resizeObserver.observe(container);

    this.lastFrameMs = performance.now();
    this.emitNarrative(DEFAULT_NARRATIVE, "neutral");
    this.scheduleNextFrame();
  }

  ingestFrame(packet: FramePacket): void {
    if (this.disposed) return;

    if (packet.cursor_reset) {
      this.clearVisuals();
    }

    this.podSlots[0] = null;
    this.podSlots[1] = null;
    this.podSlots[2] = null;
    this.podSlots[3] = null;
    for (let i = 0; i < packet.pods.length; i++) {
      const p = packet.pods[i];
      if (p.pod_idx >= 0 && p.pod_idx < 4) {
        this.podSlots[p.pod_idx] = p;
      }
    }

    for (let i = 0; i < 4; i++) {
      const paused = packet.paused_queues.includes(RELAY_PODS[i].queue);
      this.podQueuePaused[i] = paused ? 1 : 0;
      if (!paused) {
        this.endpointPausedOverride[i] = 0;
      }
    }

    // Reconcile active visual UnknownOutcome shields strictly against authoritative Blood state.
    this.effects.reconcileShields(packet.snapshot.unknown_outcomes_pending, packet.missions);

    const bankTotal = packet.snapshot.bank_total;
    if (bankTotal !== this.latestBankTotal) {
      this.latestBankTotal = bankTotal;
      this.consumerBaseName[0] = `${CONSUMERS[0].shortLabel} · ${Math.round(bankTotal / 1000)}K`;
      this.consumerBaseTone[0] = bankTotal === 800_000 ? "emerald" : "crimson";
      this.consumerLabelState[0] = -1;
    }
    const stockTotal =
      packet.snapshot.stock_available + packet.snapshot.stock_reserved + packet.snapshot.stock_shipped;
    if (stockTotal !== this.latestStockTotal) {
      this.latestStockTotal = stockTotal;
      this.consumerBaseName[1] = `${CONSUMERS[1].shortLabel} · ${stockTotal}`;
      this.consumerBaseTone[1] = stockTotal === 240 ? "cyan" : "crimson";
      this.consumerLabelState[1] = -1;
    }
    this.landmarks.syncSnapshot(packet.snapshot, packet.pods, packet.paused_queues);

    for (const m of packet.missions) {
      if (!this.workflowFamilyMap.has(m.workflow_id)) {
        this.workflowFamilyMap.set(m.workflow_id, normalizeFamilyIndex(m.workflow_type));
      }
    }

    const events = Array.isArray(packet.events) ? packet.events : [];
    for (const ev of events) {
      this.processVisualEvent(ev);
    }

    // Cap mapping tables strictly with while-loops to guarantee bounded memory on 24/7 live runs.
    while (this.workflowFamilyMap.size > 512) {
      const oldest = this.workflowFamilyMap.keys().next().value;
      if (oldest === undefined) break;
      this.workflowFamilyMap.delete(oldest);
    }
    while (this.workflowPodMap.size > 512) {
      const oldest = this.workflowPodMap.keys().next().value;
      if (oldest === undefined) break;
      this.workflowPodMap.delete(oldest);
    }
    while (this.workflowStage.size > 512) {
      const oldest = this.workflowStage.keys().next().value;
      if (oldest === undefined) break;
      this.workflowStage.delete(oldest);
    }
    while (this.workflowPendingLegs.size > 512) {
      const oldest = this.workflowPendingLegs.keys().next().value;
      if (oldest === undefined) break;
      this.workflowPendingLegs.delete(oldest);
    }
  }

  triggerStrikeRelay(podIdx: number): void {
    if (this.disposed) return;
    const idx = ((podIdx | 0) % 4 + 4) % 4;
    this.endpointPausedOverride[idx] = 0;
    this.podRecoverTimer[idx] = 0;
    this.landmarks.triggerPodCrash(idx);
    this.effects.triggerRelayStrike(idx, this.landmarks.podPositions[idx]);
  }

  triggerAttackEndpoint(consumerIdx: number): void {
    if (this.disposed) return;
    const idx = ((consumerIdx | 0) % 4 + 4) % 4;
    this.endpointPausedOverride[idx] = 1;
    this.consumerRecoverTimer[idx] = 0;
    this.effects.triggerConsumerStrike(idx, CONSUMERS[idx].position);
  }

  triggerEmpStrike(holdSec = HUB_POWER_CUT_HOLD_SEC): void {
    if (this.disposed) return;
    if (this.hubPowerCutTimer > holdSec * 0.6) return;
    this.hubPowerCutTimer = holdSec;
    this.hubRecoverTimer = 0;
    this.effects.triggerPowerCut(holdSec);
  }

  triggerEwJam(): void {
    if (this.disposed) return;
    this.ewJamTimer = EW_JAM_HOLD_SEC;
    this.effects.triggerEwJam();
  }

  repairRelay(podIdx: number): void {
    if (this.disposed) return;
    const idx = ((podIdx | 0) % 4 + 4) % 4;
    this.podQueuePaused[idx] = 0;
    this.endpointPausedOverride[idx] = 0;
    this.podRecoverTimer[idx] = LINK_RECOVER_FLASH_SEC;
    this.prevPodDown[idx] = 0;
    this.effects.setRelayOfflineMarker(idx, false);
    this.effects.triggerRepairPulse(this.landmarks.podPositions[idx]);
    this.landmarks.setPodState(idx, false, true);
    this.arcs.setRelayState(idx, false, true);
    this.arcs.releaseRelayQueue(idx);
  }

  repairEndpoint(consumerIdx: number): void {
    if (this.disposed) return;
    const idx = ((consumerIdx | 0) % 4 + 4) % 4;
    this.podQueuePaused[idx] = 0;
    this.endpointPausedOverride[idx] = 0;
    this.consumerRecoverTimer[idx] = LINK_RECOVER_FLASH_SEC;
    this.prevConsumerDown[idx] = 0;
    this.effects.setConsumerOfflineMarker(idx, false);
    this.effects.triggerRepairPulse(CONSUMERS[idx].position);
    this.landmarks.setConsumerState(idx, false, true);
    this.arcs.setConsumerState(idx, false, true);
    this.arcs.releaseConsumerQueue(idx);
  }

  setIntermittentPower(enabled: boolean): void {
    this.intermittentPowerEnabled = enabled;
  }

  isRelayOffline(podIdx: number): boolean {
    const idx = ((podIdx | 0) % 4 + 4) % 4;
    return this.prevPodDown[idx] === 1;
  }

  isEndpointOffline(consumerIdx: number): boolean {
    const idx = ((consumerIdx | 0) % 4 + 4) % 4;
    return this.prevConsumerDown[idx] === 1;
  }

  highlightLandmark(serviceId: string | null): void {
    if (this.disposed) return;
    this.landmarks.setHighlight(resolveLandmarkTarget(serviceId));
  }

  setQuality(mode: QualityMode): void {
    if (this.disposed || this.quality === mode) return;
    this.quality = mode;
    if (mode === "ultra") {
      this.ensureComposer();
    } else {
      this.disposeComposer();
    }
  }

  resetCamera(): void {
    if (this.disposed) return;
    this.camera.position.copy(this.viewportWidth < PHONE_WIDTH ? PHONE_CAM_POS : DEFAULT_CAM_POS);
    this.controls.target.copy(DEFAULT_CAM_TARGET);
    this.controls.update();
  }

  clearVisuals(): void {
    if (this.disposed) return;
    this.arcs.clear();
    this.effects.clear();
    this.landmarks.clearPulses();
    this.workflowFamilyMap.clear();
    this.workflowPodMap.clear();
    this.workflowStage.clear();
    this.workflowPendingLegs.clear();
    this.podSlots[0] = null;
    this.podSlots[1] = null;
    this.podSlots[2] = null;
    this.podSlots[3] = null;
    this.podRecoverTimer.fill(0);
    this.podQueuePaused.fill(0);
    this.endpointPausedOverride.fill(0);
    this.prevPodDown.fill(0);
    this.consumerRecoverTimer.fill(0);
    this.prevConsumerDown.fill(0);
    this._lastReportedHeld[0] = -1;
    this._lastReportedHeld[1] = -1;
    this._lastReportedHeld[2] = -1;
    this._lastReportedHeld[3] = -1;
    this.hubPowerCutTimer = 0;
    this.hubRecoverTimer = 0;
    this.prevHubDown = false;
    this.ewJamTimer = 0;
    this.podLabelState.fill(-1);
    this.podLabelMetric.fill(-1);
    this.consumerLabelState.fill(-1);
    this.consumerLabelHeld.fill(-1);
    this.vaultLabelState = -1;
    this.vaultLabelHeld = -1;
    this.lastNarrativeKey = -1;
    this.lastEventSeq = 0;
    this.emitNarrative(DEFAULT_NARRATIVE, "neutral");
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointermove", this.onPointerMoveBound);
    canvas.removeEventListener("pointerdown", this.onPointerDownBound);
    canvas.removeEventListener("pointerup", this.onPointerUpBound);
    canvas.removeEventListener("webglcontextlost", this.onContextLostBound);
    canvas.removeEventListener("webglcontextrestored", this.onContextRestoredBound);
    window.removeEventListener("keydown", this.onKeyDownBound);

    this.disposeComposer();
    this.controls.dispose();
    this.terrain.dispose();
    this.landmarks.dispose();
    this.arcs.dispose();
    this.effects.dispose();
    this.renderer.dispose();

    if (this.labelLayer.parentNode === this.container) {
      this.container.removeChild(this.labelLayer);
    }
    if (canvas.parentNode === this.container) {
      this.container.removeChild(canvas);
    }
  }

  private ensureComposer(): void {
    if (this.composer) return;
    const w = isValidViewportSize(this.viewportWidth, this.viewportHeight) ? this.viewportWidth : 1280;
    const h = isValidViewportSize(this.viewportWidth, this.viewportHeight) ? this.viewportHeight : 720;
    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5))),
      0.42,
      0.34,
      0.72,
    );
    this.outputPass = new OutputPass();
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.outputPass);
    this.composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.composer.setSize(w, h);
  }

  private disposeComposer(): void {
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.outputPass) {
      this.outputPass.dispose();
      this.outputPass = null;
    }
    this.renderPass = null;
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
  }

  private applyResize(width: number, height: number): void {
    if (this.disposed || !isValidViewportSize(width, height)) return;
    const portrait = width < PHONE_WIDTH;
    const rotate = portrait !== (this.viewportWidth < PHONE_WIDTH);
    this.viewportWidth = width;
    this.viewportHeight = height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.camera.aspect = width / height;
    // Fit the outer lanes without resetting an operator's orbit on each resize.
    this.camera.zoom = portrait ? Math.min(0.71, this.camera.aspect) : Math.min(1, this.camera.aspect / 1.72);
    this.camera.updateProjectionMatrix();
    if (rotate) this.resetCamera();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    if (this.composer) {
      this.composer.setPixelRatio(dpr);
      this.composer.setSize(width, height);
    }
    if (this.bloomPass) {
      this.bloomPass.resolution.set(Math.max(1, Math.floor(width * 0.5)), Math.max(1, Math.floor(height * 0.5)));
    }
  }

  private scheduleNextFrame(): void {
    if (this.disposed || this.contextLost) return;
    this.rafId = requestAnimationFrame(this.animateBound);
  }

  private stepOutageState(dt: number): void {
    if (this.ewJamTimer > 0) {
      this.ewJamTimer = Math.max(0, this.ewJamTimer - dt);
    }

    // Hub power cut / recovery state transition (triggered strictly by real VaultPowerCut / succeeded power_cut).
    if (this.hubPowerCutTimer > 0) {
      this.hubPowerCutTimer = Math.max(0, this.hubPowerCutTimer - dt);
    }
    const hubDown = this.hubPowerCutTimer > 0;
    if (this.prevHubDown && !hubDown) {
      this.hubRecoverTimer = LINK_RECOVER_FLASH_SEC;
      this.arcs.releaseAllQueues();
    } else if (!hubDown && this.hubRecoverTimer > 0) {
      this.hubRecoverTimer = Math.max(0, this.hubRecoverTimer - dt);
    }
    this.prevHubDown = hubDown;
    this.arcs.setHubState(hubDown, this.hubRecoverTimer > 0);

    // Per-relay & per-endpoint outage/recovery driven strictly by authoritative Blood state.
    for (let i = 0; i < 4; i++) {
      const pv = this.podSlots[i];
      const shielded = this.effects.hasActiveShieldOnPod(i);
      const crashed = pv !== null && pv.crashed_cooldown > 0;
      const queuePaused = this.podQueuePaused[i] === 1;
      const cDown = queuePaused && this.endpointPausedOverride[i] === 1;
      const down = shielded || crashed || (queuePaused && this.endpointPausedOverride[i] === 0);

      if (this.prevPodDown[i] === 1 && !down) {
        this.podRecoverTimer[i] = LINK_RECOVER_FLASH_SEC;
        this.effects.triggerRepairPulse(this.landmarks.podPositions[i]);
        this.arcs.releaseRelayQueue(i);
      } else if (!down && this.podRecoverTimer[i] > 0) {
        this.podRecoverTimer[i] = Math.max(0, this.podRecoverTimer[i] - dt);
      }

      this.prevPodDown[i] = down ? 1 : 0;
      const recovering = !down && this.podRecoverTimer[i] > 0;
      this.effects.setRelayOfflineMarker(i, down);
      this.landmarks.setPodState(i, down, recovering);
      this.arcs.setRelayState(i, down, recovering);

      if (this.prevConsumerDown[i] === 1 && !cDown) {
        this.consumerRecoverTimer[i] = LINK_RECOVER_FLASH_SEC;
        this.effects.triggerRepairPulse(CONSUMERS[i].position);
        this.arcs.releaseConsumerQueue(i);
      } else if (!cDown && this.consumerRecoverTimer[i] > 0) {
        this.consumerRecoverTimer[i] = Math.max(0, this.consumerRecoverTimer[i] - dt);
      }
      this.prevConsumerDown[i] = cDown ? 1 : 0;
      const cRec = !cDown && this.consumerRecoverTimer[i] > 0;
      this.effects.setConsumerOfflineMarker(i, cDown);
      this.landmarks.setConsumerState(i, cDown, cRec);
      this.arcs.setConsumerState(i, cDown, cRec);
    }
  }

  private emitNarrative(text: string, tone: NarrativeTone): void {
    if (text === this.lastNarrativeText && tone === this.lastNarrativeTone) return;
    this.lastNarrativeText = text;
    this.lastNarrativeTone = tone;
    this.callbacks.onNarrative?.(text, tone);
  }

  private updateNarrative(): void {
    if (!this.callbacks.onNarrative) return;
    const totalHeld = this.arcs.getTotalHeldCount();

    if (this.prevHubDown) {
      const key = 1000 + totalHeld;
      if (key !== this.lastNarrativeKey) {
        this.lastNarrativeKey = key;
        const msg = this.intermittentPowerEnabled
          ? `Intermittent power outage · ${messageCount(totalHeld)} awaiting recovery`
          : `Hub offline · ${messageCount(totalHeld)} awaiting recovery`;
        this.emitNarrative(msg, "crimson");
      }
      return;
    }

    for (let i = 0; i < 4; i++) {
      if (this.prevPodDown[i] === 1) {
        const held = this.arcs.getHeldCount(i);
        const shielded = this.effects.hasActiveShieldOnPod(i);
        const key = (shielded ? 3000 : 2000) + i * 100 + held;
        if (key !== this.lastNarrativeKey) {
          this.lastNarrativeKey = key;
          if (shielded) {
            this.emitNarrative(
              `Relay ${i + 1} · ${messageCount(held)} awaiting verification`,
              "amber",
            );
          } else {
            this.emitNarrative(
              `Relay ${i + 1} offline · ${messageCount(held)} queued`,
              "crimson",
            );
          }
        }
        return;
      }
    }

    for (let i = 0; i < 4; i++) {
      if (this.prevConsumerDown[i] === 1) {
        const held = this.arcs.getConsumerHeldCount(i);
        const key = 4000 + i * 100 + held;
        if (key !== this.lastNarrativeKey) {
          this.lastNarrativeKey = key;
          this.emitNarrative(
            `Endpoint ${i + 1} offline · ${messageCount(held)} held at relay ${i + 1}`,
            "crimson",
          );
        }
        return;
      }
    }

    if (this.ewJamTimer > 0) {
      if (this.lastNarrativeKey !== 5000) {
        this.lastNarrativeKey = 5000;
        this.emitNarrative("Duplicate webhook detected. Checking for repeated execution.", "violet");
      }
      return;
    }

    if (this.hubRecoverTimer > 0) {
      if (this.lastNarrativeKey !== 6000) {
        this.lastNarrativeKey = 6000;
        this.emitNarrative("Power restored. The hub is resuming queued deliveries.", "emerald");
      }
      return;
    }

    for (let i = 0; i < 4; i++) {
      if (this.podRecoverTimer[i] > 0) {
        const key = 7000 + i;
        if (key !== this.lastNarrativeKey) {
          this.lastNarrativeKey = key;
          this.emitNarrative(`Relay ${i + 1} restored. Processing queued messages.`, "emerald");
        }
        return;
      }
      if (this.consumerRecoverTimer[i] > 0) {
        const key = 8000 + i;
        if (key !== this.lastNarrativeKey) {
          this.lastNarrativeKey = key;
          this.emitNarrative(`Endpoint ${i + 1} restored. Deliveries are resuming.`, "emerald");
        }
        return;
      }
    }

    if (this.intermittentPowerEnabled) {
      if (this.lastNarrativeKey !== 9000) {
        this.lastNarrativeKey = 9000;
        this.emitNarrative("Intermittent power active — periodic brownouts test WAL freeze & recovery", "amber");
      }
      return;
    }

    if (this.lastNarrativeKey !== 0) {
      this.lastNarrativeKey = 0;
      this.emitNarrative(DEFAULT_NARRATIVE, "neutral");
    }
  }

  private animate(nowMs: number): void {
    if (this.disposed || this.contextLost) return;
    this.rafId = requestAnimationFrame(this.animateBound);

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) * 0.001));
    this.lastFrameMs = nowMs;
    this.elapsedSec += dt;

    if (!isValidViewportSize(this.viewportWidth, this.viewportHeight)) return;

    this.controls.update();
    this.stepOutageState(dt);

    this.landmarks.update(dt, this.elapsedSec, this.effects.dipFactor);
    this.effects.update(dt, this.elapsedSec, this.landmarks.podPositions, this.consumerPositions);
    this.terrain.update(this.elapsedSec, this.effects.dipFactor, this.effects.recoveryRadius);
    this.arcs.update(dt, this.elapsedSec, this.landmarks.podPositions);

    this.renderer.info.reset();
    if (this.quality === "ultra" && this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    const drawCalls = this.renderer.info.render.calls;

    this.updateLabels();
    this.updateNarrative();

    this.telemetryAccumSec += dt;
    this.telemetryFrames += 1;
    if (this.telemetryAccumSec >= TELEMETRY_INTERVAL_SEC) {
      const fps = Math.round(this.telemetryFrames / this.telemetryAccumSec);
      this.telemetryAccumSec = 0;
      this.telemetryFrames = 0;
      this.callbacks.onTelemetry(fps, drawCalls);
      if (this.callbacks.onHeldCounts) {
        this.arcs.getRelayHeldCounts(this._heldScratch);
        if (
          this._heldScratch[0] !== this._lastReportedHeld[0] ||
          this._heldScratch[1] !== this._lastReportedHeld[1] ||
          this._heldScratch[2] !== this._lastReportedHeld[2] ||
          this._heldScratch[3] !== this._lastReportedHeld[3]
        ) {
          this._lastReportedHeld[0] = this._heldScratch[0];
          this._lastReportedHeld[1] = this._heldScratch[1];
          this._lastReportedHeld[2] = this._heldScratch[2];
          this._lastReportedHeld[3] = this._heldScratch[3];
          this.callbacks.onHeldCounts([
            this._heldScratch[0],
            this._heldScratch[1],
            this._heldScratch[2],
            this._heldScratch[3],
          ]);
        }
      }
    }
  }

  private enqueuePendingLeg(wfId: string, entry: PendingLegEntry): void {
    let q = this.workflowPendingLegs.get(wfId);
    if (!q) {
      q = [];
      this.workflowPendingLegs.set(wfId, q);
    }
    if (q.length >= 8) {
      q.shift();
    }
    q.push(entry);
  }

  private launchLeg(wfId: string, entry: PendingLegEntry): void {
    const pods = this.landmarks.podPositions;
    if (entry.hop === 1) {
      this.workflowStage.set(wfId, 3);
      this.arcs.spawnArc({
        from: this._vaultTop,
        to: pods[entry.podIdx],
        familyIdx: entry.familyIdx,
        direction: "outbound",
        hopKind: HOP_HUB_TO_RELAY,
        targetRelayIdx: entry.podIdx,
        workflowId: wfId,
        endPodIdx: entry.podIdx,
        colorHex: entry.colorHex,
        resuming: entry.resuming,
        speed: PACKET_SPEED_HOP2,
      });
    } else if (entry.hop === 2) {
      this.workflowStage.set(wfId, 5);
      this.arcs.spawnArc({
        from: pods[entry.podIdx],
        to: CONSUMERS[entry.consumerIdx].position,
        familyIdx: entry.familyIdx,
        direction: "outbound",
        hopKind: HOP_RELAY_TO_CONSUMER,
        targetRelayIdx: entry.podIdx,
        workflowId: wfId,
        startPodIdx: entry.podIdx,
        colorHex: entry.colorHex,
        resuming: entry.resuming,
        speed: PACKET_SPEED_HOP3,
      });
    } else {
      if (entry.fromConsumer) {
        this.arcs.spawnArc({
          from: CONSUMERS[entry.consumerIdx].position,
          to: pods[entry.podIdx],
          familyIdx: entry.familyIdx,
          direction: "inbound",
          hopKind: HOP_RETURN_ACK,
          targetRelayIdx: entry.podIdx,
          workflowId: wfId,
          endPodIdx: entry.podIdx,
          colorHex: entry.colorHex,
          speed: PACKET_SPEED_RETURN,
        });
      } else {
        this.arcs.spawnArc({
          from: this._vaultTop,
          to: EMITTERS[entry.familyIdx].position,
          familyIdx: entry.familyIdx,
          direction: "inbound",
          hopKind: HOP_RETURN_ACK,
          targetRelayIdx: entry.podIdx,
          workflowId: wfId,
          colorHex: entry.colorHex,
          speed: PACKET_SPEED_RETURN,
        });
      }
    }
  }

  private dispatchNextPendingLeg(wfId: string, afterHop: 1 | 2 | 3): void {
    const q = this.workflowPendingLegs.get(wfId);
    if (!q || q.length === 0) return;

    // Prioritize exact sequential next hop (1 after Vault, 2 after Relay, 3 after Consumer).
    let pickIdx = -1;
    for (let i = 0; i < q.length; i++) {
      if (q[i].hop === afterHop) {
        pickIdx = i;
        break;
      }
    }
    if (pickIdx === -1 && afterHop === 3) {
      // At Consumer arrival, emit any queued Return ACK(s) cleanly.
      pickIdx = 0;
    } else if (pickIdx === -1 && afterHop === 1) {
      // If Hop 2 (PodClaimed) never occurred in this window, dispatch queued return ACK without fabricating Hop 2/3.
      for (let i = 0; i < q.length; i++) {
        if (q[i].hop === 3 && !q[i].fromConsumer) {
          pickIdx = i;
          break;
        }
      }
    }
    if (pickIdx === -1) return;
    const [entry] = q.splice(pickIdx, 1);
    if (q.length === 0) {
      this.workflowPendingLegs.delete(wfId);
    }
    this.launchLeg(wfId, entry);
  }

  private processVisualEvent(event: VisualEvent): void {
    const kind = getVisualEventKind(event);
    if (!kind) return;

    const payload = (event as Record<string, { seq?: number }>)[kind];
    const seq = payload?.seq ?? 0;
    if (seq > 0 && seq <= this.lastEventSeq) return;
    if (seq > this.lastEventSeq) this.lastEventSeq = seq;

    const pods = this.landmarks.podPositions;

    switch (kind) {
      case "MissionSpawned": {
        const d = (event as { MissionSpawned: { workflow_id: string; family: string } }).MissionSpawned;
        const fam = normalizeFamilyIndex(d.family);
        this.workflowFamilyMap.set(d.workflow_id, fam);
        this.workflowStage.set(d.workflow_id, 1);
        this.landmarks.pulseEmitter(fam);
        this.arcs.spawnArc({
          from: EMITTERS[fam].position,
          to: this._vaultTop,
          familyIdx: fam,
          direction: "outbound",
          hopKind: HOP_EMITTER_TO_HUB,
          targetRelayIdx: fam,
          workflowId: d.workflow_id,
          speed: PACKET_SPEED_HOP1,
        });
        break;
      }
      case "VaultCommitted": {
        this.landmarks.pulseVaultCommit();
        break;
      }
      case "PodClaimed": {
        const d = (event as { PodClaimed: { pod_idx: number; queue: string; workflow_id: string } }).PodClaimed;
        const podIdx = d.pod_idx >= 0 && d.pod_idx < 4 ? d.pod_idx : resolvePodIndexForQueue(d.queue);
        const fam = this.workflowFamilyMap.get(d.workflow_id) ?? resolvePodIndexForQueue(d.queue);
        this.workflowPodMap.set(d.workflow_id, podIdx);
        const entry: PendingLegEntry = {
          hop: 1,
          podIdx,
          consumerIdx: fam,
          familyIdx: fam,
          colorHex: RELAY_PODS[podIdx].colorHex,
        };
        const stage = this.workflowStage.get(d.workflow_id) ?? 0;
        if (stage === 1) {
          this.enqueuePendingLeg(d.workflow_id, entry);
        } else {
          this.launchLeg(d.workflow_id, entry);
        }
        break;
      }
      case "PodCrashed": {
        const d = (event as { PodCrashed: { pod_idx: number; queue: string; workflow_id: string } }).PodCrashed;
        const podIdx = d.pod_idx >= 0 && d.pod_idx < 4 ? d.pod_idx : resolvePodIndexForQueue(d.queue);
        if (d.workflow_id) {
          this.workflowPodMap.set(d.workflow_id, podIdx);
        }
        this.triggerStrikeRelay(podIdx);
        break;
      }
      case "UnknownShieldRaised": {
        const d = (
          event as { UnknownShieldRaised: { workflow_id: string; idempotency_key: string } }
        ).UnknownShieldRaised;
        const podIdx =
          this.workflowPodMap.get(d.workflow_id) ??
          this.workflowFamilyMap.get(d.workflow_id) ??
          0;
        this.effects.raiseUnknownShield(d.idempotency_key, d.workflow_id, podIdx);
        break;
      }
      case "ReconcilerProbed": {
        const d = (
          event as { ReconcilerProbed: { workflow_id: string; idempotency_key: string; resolution: string } }
        ).ReconcilerProbed;
        const fam = this.workflowFamilyMap.get(d.workflow_id) ?? 0;
        const podIdx = this.workflowPodMap.get(d.workflow_id) ?? fam;
        this.effects.resolveReconcilerProbe(
          d.idempotency_key,
          CONSUMERS[fam].position,
          podIdx,
          pods[podIdx],
          d.resolution,
        );
        break;
      }
      case "ExternalEffectApplied": {
        const d = (
          event as { ExternalEffectApplied: { workflow_id: string; target_label: string; succeeded: boolean } }
        ).ExternalEffectApplied;
        const fam = this.workflowFamilyMap.get(d.workflow_id) ?? 0;
        const podIdx = this.workflowPodMap.get(d.workflow_id) ?? fam;
        const consumerIdx = resolveConsumerForTarget(d.target_label, fam);
        const leg3: PendingLegEntry = {
          hop: 2,
          podIdx,
          consumerIdx,
          familyIdx: fam,
          colorHex: d.succeeded ? RELAY_PODS[podIdx].colorHex : PALETTE.crimson,
        };
        const ack: PendingLegEntry = {
          hop: 3,
          podIdx,
          consumerIdx,
          familyIdx: fam,
          colorHex: d.succeeded ? PALETTE.emerald : PALETTE.amber,
          fromConsumer: true,
        };
        const stage = this.workflowStage.get(d.workflow_id) ?? 0;
        if (stage === 1 || stage === 3) {
          this.enqueuePendingLeg(d.workflow_id, leg3);
          this.enqueuePendingLeg(d.workflow_id, ack);
        } else {
          this.landmarks.pulseRelay(podIdx);
          this.launchLeg(d.workflow_id, leg3);
          this.enqueuePendingLeg(d.workflow_id, ack);
        }
        break;
      }
      case "WebhookDelivered": {
        const d = (
          event as { WebhookDelivered: { workflow_id: string; duplicate: boolean } }
        ).WebhookDelivered;
        const fam = this.workflowFamilyMap.get(d.workflow_id) ?? 0;
        if (d.duplicate) {
          this.triggerEwJam();
        }
        const ack: PendingLegEntry = {
          hop: 3,
          podIdx: fam,
          consumerIdx: fam,
          familyIdx: fam,
          colorHex: d.duplicate ? 0xe879f9 : PALETTE.emerald,
          fromConsumer: true,
        };
        const stage = this.workflowStage.get(d.workflow_id) ?? 0;
        if (stage === 1 || stage === 3 || stage === 5) {
          this.enqueuePendingLeg(d.workflow_id, ack);
        } else {
          this.launchLeg(d.workflow_id, ack);
        }
        break;
      }
      case "ReturnAckDelivered": {
        const d = (
          event as { ReturnAckDelivered: { workflow_id: string; succeeded: boolean } }
        ).ReturnAckDelivered;
        const fam = this.workflowFamilyMap.get(d.workflow_id) ?? 0;
        const col = d.succeeded ? PALETTE.emerald : PALETTE.crimson;
        const ack: PendingLegEntry = {
          hop: 3,
          podIdx: fam,
          consumerIdx: fam,
          familyIdx: fam,
          colorHex: col,
          fromConsumer: false,
        };
        const stage = this.workflowStage.get(d.workflow_id) ?? 0;
        if (stage === 1 || stage === 3 || stage === 5) {
          this.enqueuePendingLeg(d.workflow_id, ack);
        } else {
          this.launchLeg(d.workflow_id, ack);
        }
        break;
      }
      case "DlqParked": {
        const d = (event as { DlqParked: { workflow_id: string } }).DlqParked;
        const podIdx = this.workflowPodMap.get(d.workflow_id) ?? 0;
        this.effects.triggerBreakerPulse(pods[podIdx], PALETTE.amber, 4.4);
        break;
      }
      case "DlqReplayed": {
        const d = (event as { DlqReplayed: { workflow_id: string } }).DlqReplayed;
        const fam = this.workflowFamilyMap.get(d.workflow_id) ?? 0;
        const podIdx = this.workflowPodMap.get(d.workflow_id) ?? fam;
        this.launchLeg(d.workflow_id, {
          hop: 1,
          podIdx,
          consumerIdx: fam,
          familyIdx: fam,
          colorHex: PALETTE.emerald,
          resuming: true,
        });
        break;
      }
      case "VaultPowerCut": {
        this.triggerEmpStrike(HUB_POWER_CUT_HOLD_SEC);
        break;
      }
      case "QueueToggled": {
        const d = (event as { QueueToggled: { queue: string; paused: boolean } }).QueueToggled;
        if (d.queue === "all") {
          for (let q = 0; q < 4; q++) {
            this.podQueuePaused[q] = d.paused ? 1 : 0;
            if (!d.paused) this.endpointPausedOverride[q] = 0;
          }
          if (d.paused) {
            this.triggerEmpStrike(HUB_POWER_CUT_HOLD_SEC);
          }
        } else {
          const podIdx = resolvePodIndexForQueue(d.queue);
          this.podQueuePaused[podIdx] = d.paused ? 1 : 0;
          if (!d.paused) this.endpointPausedOverride[podIdx] = 0;
          if (d.paused) {
            this.effects.triggerBreakerPulse(pods[podIdx], PALETTE.amber, 4.5);
          }
        }
        break;
      }
      case "MissionFinished": {
        const d = (event as { MissionFinished: { workflow_id: string; family: string; status_tag: string } }).MissionFinished;
        const fam = normalizeFamilyIndex(d.family);
        this.workflowFamilyMap.set(d.workflow_id, fam);
        const col = d.status_tag.toLowerCase().includes("comp")
          ? PALETTE.amber
          : d.status_tag.toLowerCase().includes("escal")
            ? PALETTE.crimson
            : PALETTE.emerald;
        const ack: PendingLegEntry = {
          hop: 3,
          podIdx: this.workflowPodMap.get(d.workflow_id) ?? fam,
          consumerIdx: fam,
          familyIdx: fam,
          colorHex: col,
          fromConsumer: false,
        };
        const stage = this.workflowStage.get(d.workflow_id) ?? 0;
        if (stage === 1 || stage === 3 || stage === 5) {
          this.enqueuePendingLeg(d.workflow_id, ack);
        } else {
          this.launchLeg(d.workflow_id, ack);
        }
        break;
      }
      case "PodHeartbeat":
        break;
    }
  }

  private updateLabels(): void {
    const halfW = this.viewportWidth * 0.5;
    const halfH = this.viewportHeight * 0.5;
    let slotIdx = 0;
    const portrait = this.viewportWidth < PHONE_WIDTH;
    const compact = this.viewportHeight * this.camera.zoom < 680;

    // Four input services
    for (let i = 0; i < EMITTERS.length; i++) {
      const em = EMITTERS[i];
      this.placeLabel(slotIdx++, em.position.x, em.position.y + 3.0, em.position.z,
        compact ? PHONE_INPUTS[i] : em.shortLabel, "neutral", halfW, halfH);
    }

    // Central Comms Hub / WAL Data Centre
    const totalHeld = this.arcs.getTotalHeldCount();
    const vState = this.prevHubDown ? 1 : this.hubRecoverTimer > 0 ? 2 : this.ewJamTimer > 0 ? 3 : 0;
    const vMetric = vState === 1 ? totalHeld : 0;
    if (vState !== this.vaultLabelState || vMetric !== this.vaultLabelHeld) {
      this.vaultLabelState = vState;
      this.vaultLabelHeld = vMetric;
      if (vState === 1) {
        this.vaultLabelText = totalHeld > 0 ? `CUT · ${totalHeld} HELD` : "POWER CUT";
        this.vaultLabelTone = "crimson";
      } else if (vState === 2) {
        this.vaultLabelText = "WAL RESTORED";
        this.vaultLabelTone = "emerald";
      } else if (vState === 3) {
        this.vaultLabelText = "DUPLICATE CHECK";
        this.vaultLabelTone = "violet";
      } else {
        this.vaultLabelText = "HUB · WAL";
        this.vaultLabelTone = "cyan";
      }
    }
    this.placeLabel(slotIdx++, 0, VAULT_META.deckY + 1.45, 0,
      compact ? PHONE_HUB[vState] : this.vaultLabelText, this.vaultLabelTone, halfW, halfH);

    // 4 Relay Nodes
    for (let i = 0; i < RELAY_PODS.length; i++) {
      const pod = RELAY_PODS[i];
      const pos = this.landmarks.podPositions[i];
      const pv = this.podSlots[i];
      const shielded = this.effects.hasActiveShieldOnPod(i);
      const down = this.prevPodDown[i] === 1;
      const recovering = !down && this.podRecoverTimer[i] > 0;
      const held = this.arcs.getHeldCount(i);
      const stateCode = shielded ? 3 : down ? 2 : recovering ? 4 : pv?.active ? 1 : 0;
      const metric = stateCode === 2 || stateCode === 3 ? held : pv?.active ? Math.round(pv.lease_remaining_pct) : -1;

      if (stateCode !== this.podLabelState[i] || metric !== this.podLabelMetric[i]) {
        this.podLabelState[i] = stateCode;
        this.podLabelMetric[i] = metric;
        if (stateCode === 3) {
          this.podLabelText[i] = `UNKNOWN · ${held} HELD`;
          this.podLabelTone[i] = "amber";
        } else if (stateCode === 2) {
          this.podLabelText[i] = held ? `${pod.shortName} · ${held} HELD` : `${pod.shortName} OFFLINE`;
          this.podLabelTone[i] = "crimson";
        } else if (stateCode === 4) {
          this.podLabelText[i] = `${pod.shortName} RESTORED`;
          this.podLabelTone[i] = "emerald";
        } else if (stateCode === 1) {
          this.podLabelText[i] = `${pod.shortName} · ${metric}%`;
          this.podLabelTone[i] = "emerald";
        } else {
          this.podLabelText[i] = pod.name;
          this.podLabelTone[i] = "neutral";
        }
      }
      const relay = portrait ? PHONE_RELAYS[i] : pod.shortName;
      this.placeLabel(slotIdx++, pos.x, pos.y + 2.35, pos.z,
        compact ? relay : this.podLabelText[i], this.podLabelTone[i], halfW, halfH);
    }

    // 4 Destination Data Centres / Endpoints
    for (let i = 0; i < CONSUMERS.length; i++) {
      const c = CONSUMERS[i];
      const down = this.prevConsumerDown[i] === 1;
      const rec = !down && this.consumerRecoverTimer[i] > 0;
      const held = this.arcs.getConsumerHeldCount(i);
      const stateCode = down ? 1 : rec ? 2 : 0;
      if (stateCode !== this.consumerLabelState[i] || (down && held !== this.consumerLabelHeld[i])) {
        this.consumerLabelState[i] = stateCode;
        this.consumerLabelHeld[i] = held;
        if (down) {
          this.consumerLabelText[i] = held ? `OFFLINE · ${held} HELD` : "OFFLINE";
          this.consumerLabelTone[i] = "crimson";
        } else if (rec) {
          this.consumerLabelText[i] = `${PHONE_OUTPUTS[i]} RESTORED`;
          this.consumerLabelTone[i] = "emerald";
        } else {
          this.consumerLabelText[i] = this.consumerBaseName[i];
          this.consumerLabelTone[i] = this.consumerBaseTone[i];
        }
      }
      this.placeLabel(
        slotIdx++,
        c.position.x,
        c.position.y + 4.35,
        c.position.z,
        compact ? PHONE_OUTPUTS[i] : this.consumerLabelText[i],
        this.consumerLabelTone[i],
        halfW,
        halfH,
      );
    }
  }

  private placeLabel(
    slotIdx: number,
    x: number,
    y: number,
    z: number,
    text: string,
    tone: string,
    halfW: number,
    halfH: number,
  ): void {
    const slot = this.labelSlots[slotIdx];
    if (!slot) return;

    this._projVec.set(x, y, z).project(this.camera);
    const inFront = this._projVec.z >= -1 && this._projVec.z <= 1;
    const px = this._projVec.x * halfW + halfW;
    const py = -this._projVec.y * halfH + halfH;
    const visible = inFront && px >= -80 && px <= this.viewportWidth + 80 && py >= -40 && py <= this.viewportHeight + 40;

    if (!visible) {
      if (slot.lastVisible) {
        slot.el.style.transform = "translate3d(-9999px,-9999px,0)";
        slot.lastVisible = false;
      }
      return;
    }

    const rx = Math.round(px);
    const ry = Math.round(py);
    if (!slot.lastVisible || slot.lastX !== rx || slot.lastY !== ry) {
      slot.el.style.transform = `translate3d(${rx}px,${ry}px,0) translate(-50%,-100%)`;
      slot.lastX = rx;
      slot.lastY = ry;
      slot.lastVisible = true;
    }
    if (slot.lastText !== text) {
      slot.el.textContent = text;
      slot.lastText = text;
    }
    if (slot.lastTone !== tone) {
      const css = TONE_CSS[tone] ?? TONE_CSS.neutral;
      slot.el.style.borderColor = css.border;
      slot.el.style.color = css.color;
      slot.el.style.background = css.bg;
      slot.lastTone = tone;
    }
  }

  private updateRayFromEvent(e: PointerEvent): boolean {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!isValidViewportSize(rect.width, rect.height)) return false;
    this._pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this._pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this._raycaster.setFromCamera(this._pointerNdc, this.camera);
    return true;
  }

  private pickPodIndex(): number {
    let best = -1;
    let bestDistSq = Number.POSITIVE_INFINITY;
    this._pickSphere.radius = 2.4;
    for (let i = 0; i < 4; i++) {
      const p = this.landmarks.podPositions[i];
      this._pickSphere.center.set(p.x, p.y + 0.25, p.z);
      if (this._raycaster.ray.intersectSphere(this._pickSphere, this._pickHit)) {
        const dSq = this._pickHit.distanceToSquared(this._raycaster.ray.origin);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          best = i;
        }
      }
    }
    return best;
  }

  private pickConsumerIndex(): number {
    let best = -1;
    let bestDistSq = Number.POSITIVE_INFINITY;
    this._pickSphere.radius = 4.9;
    for (let i = 0; i < 4; i++) {
      const c = CONSUMERS[i].position;
      this._pickSphere.center.set(c.x, c.y + 1.5, c.z);
      if (this._raycaster.ray.intersectSphere(this._pickSphere, this._pickHit)) {
        const dSq = this._pickHit.distanceToSquared(this._raycaster.ray.origin);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          best = i;
        }
      }
    }
    return best;
  }

  private pickVault(): boolean {
    this._pickSphere.center.set(0, VAULT_META.position.y + 1.6, 0);
    this._pickSphere.radius = 4.35;
    return this._raycaster.ray.intersectSphere(this._pickSphere, this._pickHit) !== null;
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.disposed || !this.updateRayFromEvent(e)) return;
    const podIdx = this.pickPodIndex();
    const consumerIdx = podIdx === -1 ? this.pickConsumerIndex() : -1;
    const vaultHit = podIdx === -1 && consumerIdx === -1 && this.pickVault();
    if (podIdx !== this.hoverPodIdx) {
      this.hoverPodIdx = podIdx;
      this.landmarks.setHoverPod(podIdx);
    }
    if (consumerIdx !== this.hoverConsumerIdx) {
      this.hoverConsumerIdx = consumerIdx;
      this.landmarks.setHighlight(consumerIdx !== -1 ? { kind: "consumer", index: consumerIdx as 0 | 1 | 2 | 3 } : null);
    }
    if (vaultHit !== this.hoverVault) {
      this.hoverVault = vaultHit;
      this.landmarks.setHoverVault(vaultHit);
    }
    const overInteractive =
      podIdx !== -1 ||
      consumerIdx !== -1 ||
      vaultHit ||
      this.arcs.pickMission(this._raycaster.ray, 1.45) !== null;
    this.renderer.domElement.style.cursor = overInteractive ? "pointer" : "grab";
  }

  private handlePointerDown(e: PointerEvent): void {
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
  }

  private handlePointerUp(e: PointerEvent): void {
    if (this.disposed) return;
    if (e.button !== 0) return;
    const dragDist = Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY);
    if (dragDist > 6) return;
    if (!this.updateRayFromEvent(e)) return;

    const podIdx = this.pickPodIndex();
    if (podIdx !== -1) {
      const shieldWf = this.effects.getShieldWorkflowOnPod(podIdx);
      if (shieldWf) {
        // Never silently retry UnknownOutcome: open the shielded workflow for explicit reconciliation.
        this.callbacks.onSelectMission(shieldWf);
      } else if (this.isRelayOffline(podIdx)) {
        if (this.callbacks.onClickResumePod) {
          this.callbacks.onClickResumePod(podIdx);
        } else {
          this.callbacks.onClickPod(podIdx);
        }
      } else {
        this.callbacks.onClickPod(podIdx);
      }
      return;
    }

    const consumerIdx = this.pickConsumerIndex();
    if (consumerIdx !== -1) {
      if (this.isEndpointOffline(consumerIdx)) {
        if (this.callbacks.onClickResumeConsumer) {
          this.callbacks.onClickResumeConsumer(consumerIdx);
        } else {
          this.callbacks.onClickConsumer?.(consumerIdx);
        }
      } else {
        this.callbacks.onClickConsumer?.(consumerIdx);
      }
      return;
    }

    if (this.pickVault()) {
      this.callbacks.onClickVault();
      return;
    }

    const missionWf = this.arcs.pickMission(this._raycaster.ray, 1.45);
    if (missionWf) {
      this.callbacks.onSelectMission(missionWf);
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.disposed) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    if (e.key === "r" || e.key === "R") {
      this.resetCamera();
    }
  }
}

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

export interface SimViewportCallbacks {
  onClickPod(idx: number): void;
  onClickVault(): void;
  onSelectMission(workflowId: string): void;
  onTelemetry(fps: number, drawCalls: number): void;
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

const DEFAULT_CAM_POS = new THREE.Vector3(0, 36.5, 54.5);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 1.4, 0);
const TELEMETRY_INTERVAL_SEC = 0.25;

const LABEL_BASE_STYLE =
  "position:absolute;left:0;top:0;pointer-events:none;white-space:nowrap;" +
  "font:600 10px/1 ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;" +
  "letter-spacing:0.06em;padding:3px 6px;border-radius:4px;" +
  "border:1px solid rgba(148,163,184,0.22);background:rgba(6,10,20,0.78);" +
  "color:#cbd5e1;transform:translate3d(-9999px,-9999px,0);will-change:transform;";

const TONE_CSS: Record<string, { border: string; color: string; bg: string }> = {
  neutral: { border: "rgba(148,163,184,0.24)", color: "#cbd5e1", bg: "rgba(6,10,20,0.78)" },
  cyan: { border: "rgba(34,211,238,0.52)", color: "#67e8f9", bg: "rgba(6,22,34,0.86)" },
  emerald: { border: "rgba(16,185,129,0.52)", color: "#6ee7b7", bg: "rgba(4,24,20,0.86)" },
  amber: { border: "rgba(245,158,11,0.78)", color: "#fcd34d", bg: "rgba(38,22,4,0.92)" },
  crimson: { border: "rgba(244,63,94,0.78)", color: "#fda4af", bg: "rgba(40,8,16,0.92)" },
  violet: { border: "rgba(167,139,250,0.52)", color: "#c4b5fd", bg: "rgba(22,12,42,0.86)" },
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
  private hoverVault = false;

  private readonly podSlots: Array<PodSlotView | null> = [null, null, null, null];
  private latestBankTotal = 800_000;
  private latestStockTotal = 240;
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
  private readonly podLabelState = new Int8Array(4).fill(-1); // 0=idle, 1=active, 2=crashed, 3=shielded
  private readonly podLabelPct = new Int16Array(4).fill(-1);
  private readonly consumerLabelText: [string, string, string, string] = [
    "LOGISTICS · 800K",
    "DEPOTS · 240",
    "CAS AIRFIELD",
    "SECTOR BUS",
  ];
  private readonly consumerLabelTone: [string, string, string, string] = [
    "emerald",
    "cyan",
    "violet",
    "amber",
  ];
  private readonly workflowFamilyMap = new Map<string, 0 | 1 | 2 | 3>();
  private readonly workflowPodMap = new Map<string, number>();

  // Hoisted scratch objects — ZERO allocations inside animate().
  private readonly _raycaster = new THREE.Raycaster();
  private readonly _pointerNdc = new THREE.Vector2();
  private readonly _pickSphere = new THREE.Sphere();
  private readonly _pickHit = new THREE.Vector3();
  private readonly _projVec = new THREE.Vector3();
  private readonly _shakeOffset = new THREE.Vector3();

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
    this.camera.position.copy(DEFAULT_CAM_POS);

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
    this.controls.maxDistance = 88;
    this.controls.minPolarAngle = 0.22;
    this.controls.maxPolarAngle = Math.PI * 0.455;
    this.controls.update();

    this.terrain = createTerrain(this.scene);
    this.landmarks = createLandmarks(this.scene);
    this.arcs = createArcs(this.scene);
    this.effects = createEffects(this.scene);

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

    // Optional selective bloom composer (created lazily / toggled cleanly via setQuality).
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

    const bankTotal = packet.snapshot.bank_total;
    if (bankTotal !== this.latestBankTotal) {
      this.latestBankTotal = bankTotal;
      this.consumerLabelText[0] = `LOGISTICS · ${Math.round(bankTotal / 1000)}K`;
      this.consumerLabelTone[0] = bankTotal === 800_000 ? "emerald" : "crimson";
    }
    const stockTotal =
      packet.snapshot.stock_available + packet.snapshot.stock_reserved + packet.snapshot.stock_shipped;
    if (stockTotal !== this.latestStockTotal) {
      this.latestStockTotal = stockTotal;
      this.consumerLabelText[1] = `DEPOTS · ${stockTotal}`;
      this.consumerLabelTone[1] = stockTotal === 240 ? "cyan" : "crimson";
    }
    this.landmarks.syncSnapshot(packet.snapshot, packet.pods, packet.paused_queues);

    // Track workflow -> family/pod mappings from missions list for accurate arc routing.
    for (const m of packet.missions) {
      if (!this.workflowFamilyMap.has(m.workflow_id)) {
        this.workflowFamilyMap.set(m.workflow_id, normalizeFamilyIndex(m.workflow_type));
      }
    }

    const events = Array.isArray(packet.events) ? packet.events : [];
    for (const ev of events) {
      this.processVisualEvent(ev);
    }

    // Cap mapping tables to avoid unbounded memory growth on long live runs.
    if (this.workflowFamilyMap.size > 512) {
      const oldest = this.workflowFamilyMap.keys().next().value;
      if (oldest !== undefined) this.workflowFamilyMap.delete(oldest);
    }
    if (this.workflowPodMap.size > 512) {
      const oldest = this.workflowPodMap.keys().next().value;
      if (oldest !== undefined) this.workflowPodMap.delete(oldest);
    }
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
    this.camera.position.copy(DEFAULT_CAM_POS);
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
    this.podSlots[0] = null;
    this.podSlots[1] = null;
    this.podSlots[2] = null;
    this.podSlots[3] = null;
    this.podLabelState.fill(-1);
    this.podLabelPct.fill(-1);
    this.lastEventSeq = 0;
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
    // Half-res bloom keeps selective glow crisp and fast at 120–144Hz.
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
    this.viewportWidth = width;
    this.viewportHeight = height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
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

  private animate(nowMs: number): void {
    if (this.disposed || this.contextLost) return;
    this.rafId = requestAnimationFrame(this.animateBound);

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) * 0.001));
    this.lastFrameMs = nowMs;
    this.elapsedSec += dt;

    // Skip GPU render when container is collapsed/hidden (zero-size guard).
    if (!isValidViewportSize(this.viewportWidth, this.viewportHeight)) return;

    this.controls.update();

    // Apply subtle temporary micro-shake without drifting OrbitControls.target permanently.
    const shake = this.effects.shakeIntensity;
    if (shake > 0.005) {
      const mag = shake * 0.42;
      this._shakeOffset.set(
        Math.sin(this.elapsedSec * 57.3) * mag,
        Math.cos(this.elapsedSec * 63.1) * mag * 0.65,
        Math.sin(this.elapsedSec * 49.7) * mag * 0.7,
      );
      this.camera.position.add(this._shakeOffset);
    }

    this.landmarks.update(dt, this.elapsedSec, this.effects.dipFactor);
    this.effects.update(dt, this.elapsedSec, this.landmarks.podPositions);
    this.terrain.update(this.elapsedSec, this.effects.dipFactor, this.effects.recoveryRadius);
    this.arcs.update(dt, this.landmarks.podPositions);

    this.renderer.info.reset();
    if (this.quality === "ultra" && this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    const drawCalls = this.renderer.info.render.calls;

    if (shake > 0.005) {
      this.camera.position.sub(this._shakeOffset);
    }

    this.updateLabels();

    this.telemetryAccumSec += dt;
    this.telemetryFrames += 1;
    if (this.telemetryAccumSec >= TELEMETRY_INTERVAL_SEC) {
      const fps = Math.round(this.telemetryFrames / this.telemetryAccumSec);
      this.telemetryAccumSec = 0;
      this.telemetryFrames = 0;
      this.callbacks.onTelemetry(fps, drawCalls);
    }
  }

  private processVisualEvent(event: VisualEvent): void {
    const kind = getVisualEventKind(event);
    if (!kind) return;

    const payload = (event as Record<string, { seq?: number }>)[kind];
    const seq = payload?.seq ?? 0;
    if (seq > 0 && seq <= this.lastEventSeq) return;
    if (seq > this.lastEventSeq) this.lastEventSeq = seq;

    const pods = this.landmarks.podPositions;
    const vaultTop: Vec3Like = { x: 0, y: VAULT_META.deckY - 0.3, z: 0 };

    switch (kind) {
      case "MissionSpawned": {
        const d = (event as { MissionSpawned: { workflow_id: string; family: string } }).MissionSpawned;
        const fam = normalizeFamilyIndex(d.family);
        this.workflowFamilyMap.set(d.workflow_id, fam);
        this.landmarks.pulseEmitter(fam);
        this.arcs.spawnArc({
          from: EMITTERS[fam].position,
          to: vaultTop,
          familyIdx: fam,
          direction: "outbound",
          workflowId: d.workflow_id,
          speed: 0.92,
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
        this.arcs.spawnArc({
          from: vaultTop,
          to: pods[podIdx],
          familyIdx: fam,
          direction: "outbound",
          workflowId: d.workflow_id,
          endPodIdx: podIdx,
          speed: 1.28,
        });
        break;
      }
      case "PodCrashed": {
        const d = (event as { PodCrashed: { pod_idx: number; queue: string; workflow_id: string } }).PodCrashed;
        const podIdx = d.pod_idx >= 0 && d.pod_idx < 4 ? d.pod_idx : resolvePodIndexForQueue(d.queue);
        if (d.workflow_id) {
          this.workflowPodMap.set(d.workflow_id, podIdx);
        }
        this.landmarks.triggerPodCrash(podIdx);
        this.effects.spawnCrashSparks(pods[podIdx], PALETTE.crimson, 28);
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
        this.landmarks.pulseConsumer(consumerIdx);
        this.arcs.spawnArc({
          from: pods[podIdx],
          to: CONSUMERS[consumerIdx].position,
          familyIdx: fam,
          direction: "outbound",
          workflowId: d.workflow_id,
          startPodIdx: podIdx,
          colorHex: d.succeeded ? undefined : PALETTE.crimson,
          speed: 0.98,
        });
        // Immediate counter-flowing lower return echo from Consumer -> Pod
        this.arcs.spawnArc({
          from: CONSUMERS[consumerIdx].position,
          to: pods[podIdx],
          familyIdx: fam,
          direction: "inbound",
          workflowId: d.workflow_id,
          endPodIdx: podIdx,
          delaySec: 0.28,
          colorHex: d.succeeded ? PALETTE.emerald : PALETTE.amber,
          speed: 1.15,
        });
        break;
      }
      case "WebhookDelivered": {
        const d = (
          event as { WebhookDelivered: { workflow_id: string; duplicate: boolean } }
        ).WebhookDelivered;
        const fam = this.workflowFamilyMap.get(d.workflow_id) ?? 0;
        this.arcs.spawnArc({
          from: CONSUMERS[0].position,
          to: vaultTop,
          familyIdx: fam,
          direction: "inbound",
          workflowId: d.workflow_id,
          colorHex: d.duplicate ? PALETTE.amber : PALETTE.emerald,
          speed: 1.1,
        });
        break;
      }
      case "ReturnAckDelivered": {
        const d = (
          event as { ReturnAckDelivered: { workflow_id: string; succeeded: boolean } }
        ).ReturnAckDelivered;
        const fam = this.workflowFamilyMap.get(d.workflow_id) ?? 0;
        const col = d.succeeded ? PALETTE.emerald : PALETTE.crimson;
        this.arcs.spawnArc({
          from: CONSUMERS[fam].position,
          to: vaultTop,
          familyIdx: fam,
          direction: "inbound",
          workflowId: d.workflow_id,
          colorHex: col,
          speed: 1.15,
        });
        this.arcs.spawnArc({
          from: vaultTop,
          to: EMITTERS[fam].position,
          familyIdx: fam,
          direction: "inbound",
          workflowId: d.workflow_id,
          colorHex: col,
          delaySec: 0.24,
          speed: 1.15,
        });
        break;
      }
      case "DlqParked": {
        const d = (event as { DlqParked: { workflow_id: string } }).DlqParked;
        const podIdx = this.workflowPodMap.get(d.workflow_id) ?? 0;
        this.effects.spawnCrashSparks(pods[podIdx], PALETTE.amber, 14);
        break;
      }
      case "DlqReplayed": {
        const d = (event as { DlqReplayed: { workflow_id: string } }).DlqReplayed;
        const fam = this.workflowFamilyMap.get(d.workflow_id) ?? 0;
        const podIdx = this.workflowPodMap.get(d.workflow_id) ?? fam;
        this.arcs.spawnArc({
          from: vaultTop,
          to: pods[podIdx],
          familyIdx: fam,
          direction: "outbound",
          workflowId: d.workflow_id,
          endPodIdx: podIdx,
          colorHex: PALETTE.violet,
          speed: 1.35,
        });
        break;
      }
      case "VaultPowerCut": {
        this.effects.triggerPowerCut();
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
        this.arcs.spawnArc({
          from: vaultTop,
          to: EMITTERS[fam].position,
          familyIdx: fam,
          direction: "inbound",
          workflowId: d.workflow_id,
          colorHex: col,
          speed: 1.08,
        });
        break;
      }
      case "PodHeartbeat":
      case "QueueToggled":
        break;
    }
  }

  private updateLabels(): void {
    const halfW = this.viewportWidth * 0.5;
    const halfH = this.viewportHeight * 0.5;
    let slotIdx = 0;

    // 4 Frontline Emitters
    for (let i = 0; i < EMITTERS.length; i++) {
      const em = EMITTERS[i];
      this.placeLabel(slotIdx++, em.position.x, em.position.y + 3.0, em.position.z, em.shortLabel, "neutral", halfW, halfH);
    }

    // Central Command Vault
    const vaultTone = this.effects.dipFactor > 0.25 ? "crimson" : "cyan";
    const vaultText = this.effects.dipFactor > 0.25 ? "VAULT · POWER CUT" : "COMMAND VAULT · WAL";
    this.placeLabel(slotIdx++, 0, VAULT_META.deckY + 1.4, 0, vaultText, vaultTone, halfW, halfH);

    // 4 Orbiting Field Relay Pods (cached labels, zero per-frame closures or allocations)
    for (let i = 0; i < RELAY_PODS.length; i++) {
      const pod = RELAY_PODS[i];
      const pos = this.landmarks.podPositions[i];
      const pv = this.podSlots[i];
      const shielded = this.effects.hasActiveShieldOnPod(i);
      const crashed = pv !== null && pv.crashed_cooldown > 0;
      const stateCode = shielded ? 3 : crashed ? 2 : pv?.active ? 1 : 0;
      const pct = pv?.active ? Math.round(pv.lease_remaining_pct) : -1;

      if (stateCode !== this.podLabelState[i] || (stateCode === 1 && pct !== this.podLabelPct[i])) {
        this.podLabelState[i] = stateCode;
        this.podLabelPct[i] = pct;
        if (stateCode === 3) {
          this.podLabelText[i] = "UNKNOWN · RETRY BLOCKED";
          this.podLabelTone[i] = "amber";
        } else if (stateCode === 2) {
          this.podLabelText[i] = `${pod.name} · CRASHED`;
          this.podLabelTone[i] = "crimson";
        } else if (stateCode === 1) {
          this.podLabelText[i] = `${pod.name} · ${pct}%`;
          this.podLabelTone[i] = "emerald";
        } else {
          this.podLabelText[i] = pod.name;
          this.podLabelTone[i] = "neutral";
        }
      }
      this.placeLabel(slotIdx++, pos.x, pos.y + 2.35, pos.z, this.podLabelText[i], this.podLabelTone[i], halfW, halfH);
    }

    // 4 Rear Consumer Centres (strings cached on ingestFrame change)
    for (let i = 0; i < CONSUMERS.length; i++) {
      const c = CONSUMERS[i];
      this.placeLabel(
        slotIdx++,
        c.position.x,
        c.position.y + 4.35,
        c.position.z,
        this.consumerLabelText[i],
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
    this._pickSphere.radius = 2.25;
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

  private pickVault(): boolean {
    this._pickSphere.center.set(0, VAULT_META.position.y + 1.6, 0);
    this._pickSphere.radius = 4.15;
    return this._raycaster.ray.intersectSphere(this._pickSphere, this._pickHit) !== null;
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.disposed || !this.updateRayFromEvent(e)) return;
    const podIdx = this.pickPodIndex();
    const vaultHit = podIdx === -1 && this.pickVault();
    if (podIdx !== this.hoverPodIdx) {
      this.hoverPodIdx = podIdx;
      this.landmarks.setHoverPod(podIdx);
    }
    if (vaultHit !== this.hoverVault) {
      this.hoverVault = vaultHit;
      this.landmarks.setHoverVault(vaultHit);
    }
    const overInteractive = podIdx !== -1 || vaultHit || this.arcs.pickMission(this._raycaster.ray, 1.45) !== null;
    this.renderer.domElement.style.cursor = overInteractive ? "pointer" : "grab";
  }

  private handlePointerDown(e: PointerEvent): void {
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
  }

  private handlePointerUp(e: PointerEvent): void {
    if (this.disposed) return;
    const dragDist = Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY);
    if (dragDist > 6) return; // Ignore orbit camera drags.
    if (!this.updateRayFromEvent(e)) return;

    const podIdx = this.pickPodIndex();
    if (podIdx !== -1) {
      const shieldWf = this.effects.getShieldWorkflowOnPod(podIdx);
      if (shieldWf && e.shiftKey) {
        this.callbacks.onSelectMission(shieldWf);
      } else {
        this.callbacks.onClickPod(podIdx);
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

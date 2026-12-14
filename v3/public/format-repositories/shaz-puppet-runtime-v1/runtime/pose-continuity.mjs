// Smooth pose transitions between shots and subtle twos-stepped breathing on held poses so Shaz
// never freezes like a statue mid-shot or teleports arms in 1 frame at a cut. Preserves Shaz_Master-P
// (rule 11), leaves life-layer blink logic intact, and respects artist OL_Hand chin handoffs.
import { applyControlState, controlStateForNode } from "./pose-recipe.mjs";
import { POSE_START_FRAME, recipeFrameForShot } from "./pose-frames.mjs";

export const TRANSITION_FRAMES = 5;
const THINK_TRANSITION_FRAMES = 4;
const DIRECT_BRIDGE_WEIGHTS = Object.freeze([0.008, 0.20, 0.54, 0.84, 0.97]);
const BREATH_PERIOD_FRAMES = 48; // 2.0s cycle at 24 fps, quantized on twos (13 symmetric levels)
const BREATH_RAMP_FRAMES = 8;

// Hand-keyed animator exit chart (anticipation -> tucked elbow + wrist drag -> waist pass -> weight overshoot -> soft cushion).
const EXIT_ANIMATOR_PHASES = Object.freeze([
  { body: 0.015, head: 0.025, upperLead: 0.03, forePrimary: 0.008, foreSecondary: 0.015, dragScale: 0.15, tuckScale: 0.0, overshootScale: 0.0, drawToTarget: false },
  { body: 0.36, head: 0.26, upperLead: 0.80, forePrimary: 0.20, foreSecondary: 0.28, dragScale: 1.0, tuckScale: 1.0, overshootScale: 0.0, drawToTarget: false },
  { body: 0.78, head: 0.68, upperLead: 0.96, forePrimary: 0.76, foreSecondary: 0.66, dragScale: 0.0, tuckScale: 0.65, overshootScale: 0.0, drawToTarget: true },
  { body: 0.98, head: 0.94, upperLead: 1.0, forePrimary: 0.98, foreSecondary: 0.96, dragScale: 0.0, tuckScale: 0.15, overshootScale: 1.0, drawToTarget: true },
  { body: 1.0, head: 1.01, upperLead: 1.0, forePrimary: 1.0, foreSecondary: 1.0, dragScale: 0.0, tuckScale: 0.0, overshootScale: 0.35, drawToTarget: true },
]);

const ARM_OR_FACE_BREATH_PARTS = Object.freeze({
  "Shaz_Rig-P": { dy: -0.045, rot: 0.55 },
  "Arms_Master-P": { rot: 0.45 },
  "Right_Arm_Pivot-P": { rot: -1.1 },
  "Right_Forearm_Pivot-P": { rot: -1.5 },
  "Left_Arm_Pivot-P": { rot: 1.1, skipWithOverlayHand: true },
  "Left_Forearm_Pivot-P": { rot: 1.5, skipWithOverlayHand: true },
});

export function smoothstep(t) {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped * clamped * clamped * (clamped * (clamped * 6 - 15) + 10);
}

function mix(left, right, progress) {
  return left === right ? left : left + (right - left) * progress;
}

function mixAttrValue(left, right, progress) {
  if (typeof left === "number" && typeof right === "number") return mix(left, right, progress);
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.map((entry, index) => mixAttrValue(entry, right[index], progress));
  }
  if (left && right && typeof left === "object" && typeof right === "object") {
    const out = { ...right };
    for (const key of Object.keys(right)) {
      if (key in left) out[key] = mixAttrValue(left[key], right[key], progress);
    }
    return out;
  }
  return progress < 0.5 ? left : right;
}

/** Wraps `think` runtime so opening/closing frames keep `frame 7` open eyes instead of blink frames. */
export function withOpenEyes(runtime, openFrame = 7) {
  const clampedOpen = Math.min(runtime.recipe.durationFrames, openFrame);
  return {
    ...runtime,
    recipeSha256: `${runtime.recipeSha256}+open(${clampedOpen})`,
    resolveDrawing(node, frame) {
      const name = node.path.split("/").at(-1);
      if (name === "Left_Eye" || name === "Right_Eye"
        || name === "Left_Pupil" || name === "Right_Pupil"
        || name === "Eyebrows") {
        return runtime.resolveDrawing(node, clampedOpen);
      }
      return runtime.resolveDrawing(node, frame);
    },
  };
}

/** Quantized symmetric breath level (0..1 -> 13 discrete steps on twos for tight cache reuse). */
export function breathLevelAtFrame(globalFrame) {
  const twosSlot = Math.floor(globalFrame / 2) % (BREATH_PERIOD_FRAMES / 2);
  const steps = BREATH_PERIOD_FRAMES / 2;
  const symmetricSlot = twosSlot <= steps / 2 ? twosSlot : steps - twosSlot;
  const raw = 0.5 - 0.5 * Math.cos((Math.PI * symmetricSlot) / (steps / 2));
  return Math.round(raw * 1000) / 1000;
}

/**
 * Adds calm downward-only chest settle and arm follow-through (never lifts Shaz higher toward the
 * seam/photo and never touches Shaz_Master-P).
 */
export function withBreathHold(runtime, { breath = 0, amplitude = 1 } = {}) {
  const weight = Math.round(breath * Math.max(0, Math.min(1, amplitude)) * 1000) / 1000;
  if (weight <= 0) return runtime;
  const centeredSway = (weight - 0.5) * 2; // -1..+1 symmetric with breath
  let overlayHandActive;
  const usesOverlayHand = (frame) => {
    if (overlayHandActive !== undefined) return overlayHandActive;
    const keys = runtime.recipe.drawings?.OL_Hand;
    if (!keys) {
      overlayHandActive = false;
      return false;
    }
    const active = keys.filter((k) => k.frame <= frame).at(-1);
    overlayHandActive = Boolean(active && active.drawing !== null);
    return overlayHandActive;
  };
  return {
    ...runtime,
    recipeSha256: `${runtime.recipeSha256}+breath(${weight})`,
    sampleNodeAtFrame(node, columns, frame) {
      const baseSample = runtime.sampleNodeAtFrame(node, columns, frame);
      const name = node.path.split("/").at(-1);
      const spec = ARM_OR_FACE_BREATH_PARTS[name];
      if (!spec || (node.type !== "PEG" && node.type !== "READ")) return baseSample;
      if (spec.skipWithOverlayHand && usesOverlayHand(frame)) return baseSample;
      const state = controlStateForNode(baseSample);
      const next = {
        ...state,
        position: [
          state.position[0],
          state.position[1] + (spec.dy ?? 0) * weight,
          state.position[2],
        ],
        rotation: state.rotation + (spec.rot ?? 0) * centeredSway,
      };
      return applyControlState(baseSample, next);
    },
  };
}

function rotationForControl(recipe, controlName, frame) {
  const keys = recipe?.controls?.[controlName];
  if (!keys?.length) return 0;
  return (keys.filter((k) => k.frame <= frame).at(-1) ?? keys[0]).rotation ?? 0;
}

/**
 * Smoothly transitions all rig PEG controls and deformers from `(fromRuntime, fromFrame)` to
 * `(toRuntime, toFrame)`. Supports hierarchical arm overlap so elbows tuck into the torso cleanly
 * instead of swinging rigidly outward, and delays wrist hand swaps until the forearm clears mid-swing.
 */
export function bridgePoseRuntimes(
  fromRuntime,
  fromFrame,
  toRuntime,
  toFrame,
  progress,
  {
    drawingSource = "auto",
    overlap = false,
    handDelay = 0.5,
    directWeight = false,
  } = {},
) {
  const eased = directWeight ? Math.max(0, Math.min(1, progress)) : smoothstep(progress);
  const clampedFrom = Math.min(fromRuntime.recipe.durationFrames, fromFrame);
  const clampedTo = Math.min(toRuntime.recipe.durationFrames, toFrame);
  const pickToDrawing = drawingSource === "target"
    ? true
    : (drawingSource === "source" ? false : eased >= 0.5);
  const pickToHand = drawingSource === "target"
    ? true
    : (drawingSource === "source" ? false : eased >= handDelay);

  const upperWeight = overlap ? Math.min(1, eased * 1.45) : eased;
  const foreWeight = overlap ? Math.max(0, (eased - 0.10) / 0.90) : eased;
  const trailForearm = overlap
    ? {
        Left: Math.abs(
          rotationForControl(toRuntime.recipe, "Left_Arm_Pivot-P", clampedTo)
            - rotationForControl(fromRuntime.recipe, "Left_Arm_Pivot-P", clampedFrom),
        ) > 10,
        Right: Math.abs(
          rotationForControl(toRuntime.recipe, "Right_Arm_Pivot-P", clampedTo)
            - rotationForControl(fromRuntime.recipe, "Right_Arm_Pivot-P", clampedFrom),
        ) > 10,
      }
    : { Left: false, Right: false };

  return {
    recipe: pickToDrawing ? toRuntime.recipe : fromRuntime.recipe,
    recipeSha256: `${fromRuntime.recipeSha256}->${toRuntime.recipeSha256}@${eased.toFixed(3)}${overlap ? ":ov" : ""}`,
    deformationSourceFrameAtFrame() {
      return pickToDrawing
        ? toRuntime.deformationSourceFrameAtFrame(clampedTo)
        : fromRuntime.deformationSourceFrameAtFrame(clampedFrom);
    },
    propsAtFrame() {
      return pickToDrawing ? toRuntime.propsAtFrame(clampedTo) : fromRuntime.propsAtFrame(clampedFrom);
    },
    resolveDrawing(node) {
      const name = node.path.split("/").at(-1);
      const isHand = name === "Left_Hand" || name === "Right_Hand";
      const pick = isHand ? pickToHand : pickToDrawing;
      return pick
        ? toRuntime.resolveDrawing(node, clampedTo)
        : fromRuntime.resolveDrawing(node, clampedFrom);
    },
    sampleNodeAtFrame(node, columns) {
      const left = fromRuntime.sampleNodeAtFrame(node, columns, clampedFrom);
      const right = toRuntime.sampleNodeAtFrame(node, columns, clampedTo);
      const name = node.path.split("/").at(-1);
      let weight = eased;
      if (overlap) {
        if (name === "Left_Arm_Pivot-P" || name === "Right_Arm_Pivot-P" || name === "Arms_Master-P") {
          weight = upperWeight;
        } else if (name === "Right_Forearm_Pivot-P" || name === "Right_Hand-P") {
          weight = trailForearm.Right ? foreWeight : eased;
        } else if (name === "Left_Forearm_Pivot-P" || name === "Left_Hand-P") {
          weight = trailForearm.Left ? foreWeight : eased;
        }
      }
      if (node.type === "PEG" || node.type === "READ") {
        const cLeft = controlStateForNode(left);
        const cRight = controlStateForNode(right);
        return applyControlState(pickToDrawing ? right : left, {
          position: cLeft.position.map((v, i) => mix(v, cRight.position[i], weight)),
          rotation: mix(cLeft.rotation, cRight.rotation, weight),
          scale: cLeft.scale.map((v, i) => mix(v, cRight.scale[i], weight)),
          skew: mix(cLeft.skew, cRight.skew, weight),
          opacity: mix(cLeft.opacity, cRight.opacity, weight),
          flipHorizontal: pickToDrawing ? cRight.flipHorizontal : cLeft.flipHorizontal,
          flipVertical: pickToDrawing ? cRight.flipVertical : cLeft.flipVertical,
        });
      }
      return { ...right, attrs: mixAttrValue(left.attrs, right.attrs, eased) };
    },
  };
}

function holdAmplitudeForPose(pose, shotPoseId, localFrame) {
  const duration = pose.recipe.durationFrames || 1;
  if (shotPoseId === "neutral-listening" || duration <= 1) return 1;
  const start = POSE_START_FRAME[shotPoseId] ?? 1;
  const settledLocal = duration - start;
  if (localFrame <= settledLocal) return 0;
  return smoothstep((localFrame - settledLocal) / BREATH_RAMP_FRAMES);
}

/** Builds one animator return-to-neutral breakdown frame using drag, elbow tuck, asymmetry, and cushion overshoot. */
function animatorExitRuntime(fromRuntime, fromFrame, toRuntime, toFrame, phase) {
  const clampedFrom = Math.min(fromRuntime.recipe.durationFrames, fromFrame);
  const clampedTo = Math.min(toRuntime.recipe.durationFrames, toFrame);
  const armMetrics = (side) => {
    const upperDelta = rotationForControl(toRuntime.recipe, `${side}_Arm_Pivot-P`, clampedTo)
      - rotationForControl(fromRuntime.recipe, `${side}_Arm_Pivot-P`, clampedFrom);
    const foreDelta = rotationForControl(toRuntime.recipe, `${side}_Forearm_Pivot-P`, clampedTo)
      - rotationForControl(fromRuntime.recipe, `${side}_Forearm_Pivot-P`, clampedFrom);
    const swingsShoulder = Math.abs(upperDelta) > 10;
    const bendsForearm = Math.abs(foreDelta) > 20;
    return {
      swingsShoulder,
      bendsForearm,
      upperTuckDeg: swingsShoulder ? Math.sign(upperDelta) * 6 * phase.tuckScale : 0,
      foreDragDeg: (swingsShoulder && bendsForearm) ? -Math.sign(foreDelta) * 11 * phase.dragScale : 0,
      overshootDeg: bendsForearm ? Math.sign(foreDelta) * 3.0 * phase.overshootScale : 0,
    };
  };
  const rightArm = armMetrics("Right");
  const leftArm = armMetrics("Left");
  // When only one shoulder moves (or both move), give subtle lead/trail asymmetry instead of twin lockstep.
  const leftIsPrimary = leftArm.swingsShoulder && !rightArm.swingsShoulder;
  const pickToDrawing = phase.drawToTarget;

  return {
    recipe: pickToDrawing ? toRuntime.recipe : fromRuntime.recipe,
    recipeSha256: `${fromRuntime.recipeSha256}->${toRuntime.recipeSha256}:anim(${phase.body.toFixed(2)})`,
    deformationSourceFrameAtFrame() {
      return pickToDrawing
        ? toRuntime.deformationSourceFrameAtFrame(clampedTo)
        : fromRuntime.deformationSourceFrameAtFrame(clampedFrom);
    },
    propsAtFrame() {
      return pickToDrawing ? toRuntime.propsAtFrame(clampedTo) : fromRuntime.propsAtFrame(clampedFrom);
    },
    resolveDrawing(node) {
      return pickToDrawing
        ? toRuntime.resolveDrawing(node, clampedTo)
        : fromRuntime.resolveDrawing(node, clampedFrom);
    },
    sampleNodeAtFrame(node, columns) {
      const left = fromRuntime.sampleNodeAtFrame(node, columns, clampedFrom);
      const right = toRuntime.sampleNodeAtFrame(node, columns, clampedTo);
      const name = node.path.split("/").at(-1);
      let weight = phase.body;
      let extraRot = 0;

      if (name === "Head_Movement-P" || name === "Hair") {
        weight = phase.head;
      } else if (name === "Right_Arm_Pivot-P") {
        weight = rightArm.swingsShoulder ? phase.upperLead : phase.body;
        extraRot = rightArm.upperTuckDeg;
      } else if (name === "Left_Arm_Pivot-P") {
        weight = leftArm.swingsShoulder ? phase.upperLead : phase.body;
        extraRot = leftArm.upperTuckDeg;
      } else if (name === "Arms_Master-P") {
        weight = phase.upperLead;
      } else if (name === "Right_Forearm_Pivot-P" || name === "Right_Hand-P") {
        weight = leftIsPrimary ? phase.foreSecondary : phase.forePrimary;
        if (name === "Right_Forearm_Pivot-P") extraRot = rightArm.foreDragDeg + rightArm.overshootDeg;
      } else if (name === "Left_Forearm_Pivot-P" || name === "Left_Hand-P") {
        weight = leftIsPrimary ? phase.forePrimary : phase.foreSecondary;
        if (name === "Left_Forearm_Pivot-P") extraRot = leftArm.foreDragDeg + leftArm.overshootDeg;
      }

      if (node.type === "PEG" || node.type === "READ") {
        const cLeft = controlStateForNode(left);
        const cRight = controlStateForNode(right);
        return applyControlState(pickToDrawing ? right : left, {
          position: cLeft.position.map((v, i) => mix(v, cRight.position[i], weight)),
          rotation: mix(cLeft.rotation, cRight.rotation, weight) + extraRot,
          scale: cLeft.scale.map((v, i) => mix(v, cRight.scale[i], weight)),
          skew: mix(cLeft.skew, cRight.skew, weight),
          opacity: mix(cLeft.opacity, cRight.opacity, weight),
          flipHorizontal: pickToDrawing ? cRight.flipHorizontal : cLeft.flipHorizontal,
          flipVertical: pickToDrawing ? cRight.flipVertical : cLeft.flipVertical,
        });
      }
      return { ...right, attrs: mixAttrValue(left.attrs, right.attrs, phase.body) };
    },
  };
}

function resolveTrackSegments({ shots = [], acting = null }) {
  if (!Array.isArray(acting) || acting.length === 0) {
    return shots.map((shot) => ({
      startFrame: shot.startFrame,
      endFrameExclusive: shot.endFrameExclusive,
      pose: shot.pose,
      isCard: shot.top?.type === "card",
    }));
  }
  const cardSpans = shots.filter((s) => s.top?.type === "card");
  const segments = [];
  for (const beat of acting) {
    let cursor = beat.startFrame;
    for (const card of cardSpans) {
      if (card.endFrameExclusive <= cursor || card.startFrame >= beat.endFrameExclusive) continue;
      if (card.startFrame > cursor) {
        segments.push({ startFrame: cursor, endFrameExclusive: card.startFrame, pose: beat.pose, isCard: false });
      }
      const cardEnd = Math.min(beat.endFrameExclusive, card.endFrameExclusive);
      segments.push({ startFrame: Math.max(cursor, card.startFrame), endFrameExclusive: cardEnd, pose: beat.pose, isCard: true });
      cursor = cardEnd;
    }
    if (cursor < beat.endFrameExclusive) {
      segments.push({ startFrame: cursor, endFrameExclusive: beat.endFrameExclusive, pose: beat.pose, isCard: false });
    }
  }
  return segments;
}

/**
 * Builds the continuous per-frame Shaz pose evaluation plan for `acting` (or legacy `shots`).
 * Bridges transitions cleanly (`EXIT_ANIMATOR_PHASES` with drag, elbow tuck, asymmetry, and
 * follow-through cushion on neutral returns; `think`'s artist chest lift on `think`; smooth
 * overlap on direct gesture-to-gesture transitions), keeping held poses solid by default.
 */
export function buildShotPoseTrack({ shots = [], acting = null, registry, neutralPose, breath = false }) {
  const track = [];
  let prev = null; // { id, runtime, frame, label } of last rendered on-desk frame
  let g = 0;

  for (const segment of resolveTrackSegments({ shots, acting })) {
    const durationFrames = segment.endFrameExclusive - segment.startFrame;
    if (segment.isCard) {
      for (let f = 0; f < durationFrames; f += 1, g += 1) track.push(null);
      prev = null;
      continue;
    }

    const basePose = registry.byId.get(segment.pose) ?? neutralPose;
    const isNeutral = segment.pose === "neutral-listening" || (basePose.recipe.durationFrames || 1) <= 1;
    const activePose = isNeutral ? neutralPose : basePose;
    const shouldBridge = Boolean(prev && prev.id !== activePose.id);
    const directBridge = shouldBridge
      && !isNeutral
      && prev.id !== neutralPose.id
      && prev.id !== "think"
      && activePose.id !== "think";
    const bridgeCount = (activePose.id === "think" || prev?.id === "think")
      ? THINK_TRANSITION_FRAMES
      : TRANSITION_FRAMES;
    const prevThinkOpen = prev?.id === "think" ? withOpenEyes(prev.runtime, 7) : null;
    const targetThinkOpen = activePose.id === "think" ? withOpenEyes(activePose.poseRuntime, 7) : null;
    let lastInShot = null;

    for (let f = 0; f < durationFrames; f += 1, g += 1) {
      const thinkShifted = shouldBridge && activePose.id === "think";
      const entryShifted = shouldBridge && !isNeutral && !thinkShifted && !directBridge;
      const postBridgeFrame = thinkShifted
        ? Math.max(0, f - THINK_TRANSITION_FRAMES)
        : (directBridge
          ? Math.max(0, f - TRANSITION_FRAMES)
          : (entryShifted ? Math.max(0, f - 1) : f));
      const targetFrame = isNeutral
        ? 1
        : recipeFrameForShot(segment.pose, postBridgeFrame, activePose.recipe.durationFrames);
      const breathLevel = breath ? breathLevelAtFrame(g) : 0;
      const amp = breath ? holdAmplitudeForPose(activePose, activePose.id, postBridgeFrame) : 0;
      const steppedAmp = Math.round(amp * 4) / 4; // 0, 0.25, 0.5, 0.75, 1 for tight caching
      const targetRuntime = withBreathHold(activePose.poseRuntime, { breath: breathLevel, amplitude: steppedAmp });

      let runtime = targetRuntime;
      let renderFrame = targetFrame;
      let cacheKey = `${activePose.id}:${renderFrame}${breathLevel > 0 && steppedAmp > 0 ? `:b${Math.round(breathLevel * steppedAmp * 100)}` : ""}`;

      if (shouldBridge && f < bridgeCount) {
        if (activePose.id === "think") {
          // Crisp artist chest lift: f0 eases gently out of previous pose -> f1: think@3 -> f2: think@4 -> f3: think@5 -> f4+: think@7.
          if (f === 0) {
            runtime = bridgePoseRuntimes(prev.runtime, prev.frame, targetThinkOpen, 3, 0.14);
            renderFrame = 3;
          } else if (f === 1) {
            runtime = targetThinkOpen;
            renderFrame = 3;
          } else if (f === 2) {
            runtime = targetThinkOpen;
            renderFrame = 4;
          } else {
            runtime = targetThinkOpen;
            renderFrame = 5;
          }
          cacheKey = `${prev.label}->${activePose.id}:${renderFrame}:t${f}`;
        } else if (prev.id === "think") {
          // Drop OL_Hand off chin cleanly through think@5 -> think@4 before settling into target pose.
          if (f === 0) {
            runtime = bridgePoseRuntimes(prev.runtime, prev.frame, prevThinkOpen, 5, 0.15, { drawingSource: "source" });
            renderFrame = prev.frame;
          } else if (f === 1) {
            runtime = prevThinkOpen;
            renderFrame = 5;
          } else if (f === 2) {
            runtime = bridgePoseRuntimes(prevThinkOpen, 4, targetRuntime, targetFrame, 0.78, { overlap: true, directWeight: true });
            renderFrame = targetFrame;
          } else {
            runtime = bridgePoseRuntimes(prevThinkOpen, 1, targetRuntime, targetFrame, 0.94, { overlap: true, directWeight: true });
            renderFrame = targetFrame;
          }
          cacheKey = `${prev.label}->${activePose.id}:${renderFrame}:t${f}`;
        } else if (isNeutral) {
          // Return to neutral like a hand-keyed animator: anticipation -> elbow tuck + drag -> waist pass -> weight overshoot -> soft cushion.
          const phase = EXIT_ANIMATOR_PHASES[f] ?? EXIT_ANIMATOR_PHASES.at(-1);
          runtime = animatorExitRuntime(prev.runtime, prev.frame, targetRuntime, targetFrame, phase);
          cacheKey = `${prev.label}->${activePose.id}:${renderFrame}:t${f}`;
        } else if (directBridge) {
          const weight = DIRECT_BRIDGE_WEIGHTS[f] ?? DIRECT_BRIDGE_WEIGHTS.at(-1);
          runtime = bridgePoseRuntimes(prev.runtime, prev.frame, targetRuntime, targetFrame, weight, {
            overlap: f > 0,
            directWeight: true,
            handDelay: 0.45,
          });
          cacheKey = `${prev.label}->${activePose.id}:${renderFrame}:t${f}`;
        } else if (f === 0) {
          // Entry from neutral: 1f gentle ease out before replaying the target gesture's authored timing intact.
          runtime = bridgePoseRuntimes(prev.runtime, prev.frame, targetRuntime, targetFrame, 0.015, {
            overlap: false,
            directWeight: true,
            handDelay: 0.5,
          });
          cacheKey = `${prev.label}->${activePose.id}:${renderFrame}:t0`;
        }
      }

      const entry = { pose: activePose, frame: renderFrame, runtime, cacheKey };
      track.push(entry);
      lastInShot = {
        id: activePose.id,
        runtime,
        frame: renderFrame,
        label: cacheKey,
      };
    }

    prev = lastInShot;
  }

  return track;
}

import * as THREE from 'three';
import { Timeline, DODGE_WINDOW_SECONDS, type PoseKeyframe } from './timeline';

/**
 * Max speed a bone endpoint can travel, in world units per second.
 * At model scale 0.01, the character is roughly 1.7 world units tall.
 * 2.0 means a bone can traverse the full body height in 1 second.
 */
export const MAX_SPEED = 1.0;

export interface BudgetSpheres {
  prevCenter: THREE.Vector3;
  prevRadius: number;
  nextCenter: THREE.Vector3;
  nextRadius: number;
}

/**
 * Read a bone's world position when a given keyframe pose is applied,
 * WITHOUT disturbing the current skeleton pose.
 */
function getBoneWorldPosFromPose(
  skeleton: THREE.Skeleton,
  boneName: string,
  pose: PoseKeyframe,
): THREE.Vector3 {
  // Save current quaternions
  const saved = new Map<string, THREE.Quaternion>();
  for (const bone of skeleton.bones) {
    saved.set(bone.name, bone.quaternion.clone());
  }

  // Apply the keyframe pose
  for (const bone of skeleton.bones) {
    const q = pose.boneQuaternions.get(bone.name);
    if (q) bone.quaternion.copy(q);
  }
  skeleton.bones[0].updateMatrixWorld(true);

  // Read the bone's world position
  const result = new THREE.Vector3();
  const bone = skeleton.bones.find(b => b.name === boneName);
  if (bone) bone.getWorldPosition(result);

  // Restore saved quaternions
  for (const b of skeleton.bones) {
    const q = saved.get(b.name);
    if (q) b.quaternion.copy(q);
  }
  skeleton.bones[0].updateMatrixWorld(true);

  return result;
}

/**
 * Compute the two bounding spheres for a given bone at the current time.
 * Returns null if there are fewer than 1 keyframe (no constraints possible).
 */
export function computeBudgetSpheres(
  timeline: Timeline,
  boneName: string,
  currentTime: number,
  skeleton: THREE.Skeleton,
): BudgetSpheres | null {
  if (timeline.keyframes.length < 1) return null;

  const { prev, next } = timeline.getSurroundingKeyframes(currentTime);
  if (!prev) return null;

  // Compute prev sphere
  const prevCenter = getBoneWorldPosFromPose(skeleton, boneName, prev);
  const prevTimeDelta = (currentTime - prev.time) * DODGE_WINDOW_SECONDS;
  // When ON a keyframe (timeDelta~0), use a generous radius — the bone starts here
  // and the constraint is really about reaching the next keyframe in time
  const prevRadius = prevTimeDelta < 0.01
    ? Infinity  // no prev constraint when at the keyframe itself
    : prevTimeDelta * MAX_SPEED;

  // Compute next sphere — use t=1.0 boundary if no next keyframe
  let nextCenter: THREE.Vector3;
  let nextRadius: number;

  if (next) {
    nextCenter = getBoneWorldPosFromPose(skeleton, boneName, next);
    const nextTimeDelta = (next.time - currentTime) * DODGE_WINDOW_SECONDS;
    nextRadius = nextTimeDelta * MAX_SPEED;
  } else {
    // No next keyframe — unconstrained in the forward direction.
    // The user is posing at/past the last keyframe; no future pose to reach.
    nextCenter = prevCenter.clone();
    nextRadius = Infinity;
  }

  return { prevCenter, prevRadius, nextCenter, nextRadius };
}

/**
 * Clamp a world-space target position to the intersection of two spheres.
 * Mutates target in place. Returns the (possibly clamped) target.
 */
export function clampToSphereIntersection(
  target: THREE.Vector3,
  spheres: BudgetSpheres,
): THREE.Vector3 {
  const { prevCenter, prevRadius, nextCenter, nextRadius } = spheres;

  // Iterative clamping — 2 passes handles most cases
  for (let i = 0; i < 2; i++) {
    // Clamp to prev sphere (skip if Infinity = no constraint)
    if (isFinite(prevRadius)) {
      const distPrev = target.distanceTo(prevCenter);
      if (distPrev > prevRadius && prevRadius > 0) {
        target.sub(prevCenter).normalize().multiplyScalar(prevRadius).add(prevCenter);
      } else if (prevRadius <= 0) {
        target.copy(prevCenter);
        return target;
      }
    }

    // Clamp to next sphere (skip if Infinity)
    if (isFinite(nextRadius)) {
      const distNext = target.distanceTo(nextCenter);
      if (distNext > nextRadius && nextRadius > 0) {
        target.sub(nextCenter).normalize().multiplyScalar(nextRadius).add(nextCenter);
      } else if (nextRadius <= 0) {
        target.copy(nextCenter);
        return target;
      }
    }
  }

  return target;
}

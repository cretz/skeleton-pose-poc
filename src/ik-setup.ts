import * as THREE from 'three';
import { FABRIKSolver } from '@upf-gti/ikthree';

const JOINTTYPES = FABRIKSolver.JOINTTYPES;

/**
 * Per-chain config: which bones form the chain (effector-first),
 * what constraint each joint gets, and what handle bone triggers it.
 */
interface ChainDef {
  /** Bone names from effector to root of chain */
  bones: string[];
  /** Constraints per bone (index 0 = effector, ignored by solver) */
  constraints: (object | null)[];
}

// Anatomical chain definitions for Mixamo skeleton.
// Each chain: [effector, parent, grandparent, ...]
// Constraint[0] = effector (ignored), constraint[1+] = joints that rotate.
//
// Phase 1: generous ball-socket everywhere to prove the system works.
// Phase 2: tighten to hinge (knees/elbows) + anatomical ROM once axes are mapped.

/** Generous ball-socket — allows wide range of motion */
function ballSocket(polarMax: number, twistMax = Math.PI * 0.5) {
  return {
    type: JOINTTYPES.BALLSOCKET,
    polar: [0, polarMax],
    azimuth: [0, Math.PI * 2 - 0.001],
    twist: [0, twistMax],
  };
}

const CHAIN_DEFS: Record<string, ChainDef> = {
  // --- LEFT ARM ---
  'mixamorigLeftHand': {
    bones: ['mixamorigLeftHand', 'mixamorigLeftForeArm'],
    constraints: [null, ballSocket(Math.PI * 0.25, 0.0001)], // elbow ~45° — prevents hyperextension
  },
  'mixamorigLeftForeArm': {
    bones: ['mixamorigLeftForeArm', 'mixamorigLeftArm'],
    constraints: [null, ballSocket(Math.PI * 0.45, Math.PI * 0.3)], // shoulder ~81°, moderate twist
  },
  'mixamorigLeftArm': {
    bones: ['mixamorigLeftArm', 'mixamorigLeftShoulder'],
    constraints: [null, ballSocket(Math.PI * 0.2, 0.0001)], // shoulder girdle ~36°, no twist
  },

  // --- RIGHT ARM (mirror) ---
  'mixamorigRightHand': {
    bones: ['mixamorigRightHand', 'mixamorigRightForeArm'],
    constraints: [null, ballSocket(Math.PI * 0.25, 0.0001)], // elbow ~45°
  },
  'mixamorigRightForeArm': {
    bones: ['mixamorigRightForeArm', 'mixamorigRightArm'],
    constraints: [null, ballSocket(Math.PI * 0.45, Math.PI * 0.3)], // shoulder ~81°
  },
  'mixamorigRightArm': {
    bones: ['mixamorigRightArm', 'mixamorigRightShoulder'],
    constraints: [null, ballSocket(Math.PI * 0.2, 0.0001)],
  },

  // --- LEGS ---
  // Foot handle bends the knee (LeftLeg/RightLeg).
  'mixamorigLeftFoot': {
    bones: ['mixamorigLeftFoot', 'mixamorigLeftLeg'],
    constraints: [null, ballSocket(Math.PI * 0.35, 0.0001)], // knee ~63° cone, no twist
  },
  'mixamorigRightFoot': {
    bones: ['mixamorigRightFoot', 'mixamorigRightLeg'],
    constraints: [null, ballSocket(Math.PI * 0.35, 0.0001)],
  },
  // Leg (knee) handle rotates UpLeg (hip joint) — needed for squats, kicks, etc.
  'mixamorigLeftLeg': {
    bones: ['mixamorigLeftLeg', 'mixamorigLeftUpLeg'],
    constraints: [null, ballSocket(Math.PI * 0.4, Math.PI * 0.1)], // hip ~72° cone, minimal twist
  },
  'mixamorigRightLeg': {
    bones: ['mixamorigRightLeg', 'mixamorigRightUpLeg'],
    constraints: [null, ballSocket(Math.PI * 0.4, Math.PI * 0.1)],
  },

  // --- HANDS (wrist rotation) ---
  // Effector = middle finger base, rotates the Hand bone
  'mixamorigLeftHandMiddle1': {
    bones: ['mixamorigLeftHandMiddle1', 'mixamorigLeftHand'],
    constraints: [null, ballSocket(Math.PI * 0.5, Math.PI * 0.4)], // wrist ~90° cone
  },
  'mixamorigRightHandMiddle1': {
    bones: ['mixamorigRightHandMiddle1', 'mixamorigRightHand'],
    constraints: [null, ballSocket(Math.PI * 0.5, Math.PI * 0.4)],
  },

  // --- FEET (ankle rotation) ---
  // Effector = toe base, rotates the Foot bone
  'mixamorigLeftToeBase': {
    bones: ['mixamorigLeftToeBase', 'mixamorigLeftFoot'],
    constraints: [null, ballSocket(Math.PI * 0.4, Math.PI * 0.15)], // ankle ~72° cone, limited twist
  },
  'mixamorigRightToeBase': {
    bones: ['mixamorigRightToeBase', 'mixamorigRightFoot'],
    constraints: [null, ballSocket(Math.PI * 0.4, Math.PI * 0.15)],
  },

  // --- SPINE ---
  'mixamorigSpine1': {
    bones: ['mixamorigSpine1', 'mixamorigSpine'],
    constraints: [null, ballSocket(Math.PI * 0.18, Math.PI * 0.2)], // lumbar ~32°
  },
  'mixamorigSpine2': {
    bones: ['mixamorigSpine2', 'mixamorigSpine1'],
    constraints: [null, ballSocket(Math.PI * 0.15, Math.PI * 0.18)], // thoracic ~27°
  },

  // --- HEAD ---
  'mixamorigHead': {
    bones: ['mixamorigHead', 'mixamorigNeck'],
    constraints: [null, ballSocket(Math.PI * 0.3, Math.PI * 0.33)], // neck ~54°
  },
};

/** Target objects used by each chain — keyed by handle bone name */
const targets = new Map<string, THREE.Object3D>();

let solver: FABRIKSolver | null = null;

/**
 * Create the FABRIK solver and all IK chains for the given skeleton.
 * Returns the solver and a map of handle-bone-name → target Object3D.
 */
export function createIKSolver(skeleton: THREE.Skeleton): {
  solver: FABRIKSolver;
  targets: Map<string, THREE.Object3D>;
} {
  solver = new FABRIKSolver(skeleton);
  solver.setConfiguration({
    iterations: 20,
    constraintsEnabler: true,
  });

  const boneIndex = new Map<string, number>();
  for (let i = 0; i < skeleton.bones.length; i++) {
    boneIndex.set(skeleton.bones[i].name, i);
  }

  for (const [handleName, def] of Object.entries(CHAIN_DEFS)) {
    const indices: number[] = [];
    let valid = true;
    for (const boneName of def.bones) {
      const idx = boneIndex.get(boneName);
      if (idx === undefined) {
        console.warn(`IK: bone "${boneName}" not found in skeleton, skipping chain "${handleName}"`);
        valid = false;
        break;
      }
      indices.push(idx);
    }
    if (!valid) continue;

    // Create target Object3D — positioned at the effector's current world pos
    const target = new THREE.Object3D();
    const effector = skeleton.bones[indices[0]];
    effector.getWorldPosition(target.position);
    targets.set(handleName, target);

    solver.createChain(indices, def.constraints, target, handleName);
    console.log(`IK chain "${handleName}": [${def.bones.join(' → ')}]`);
  }

  return { solver, targets };
}

/**
 * Move the target for a chain and run the solver.
 * Call this during drag with the world-space position the user is dragging to.
 */
export function solveIK(handleName: string, worldTarget: THREE.Vector3): boolean {
  if (!solver) return false;
  const target = targets.get(handleName);
  if (!target) return false;

  // Only run the active chain — disable all others so iterations aren't wasted
  solver.setChainEnablerAll(false);
  solver.setChainEnabler(handleName, true);

  target.position.copy(worldTarget);
  target.updateMatrixWorld(true);
  solver.update();

  // Re-enable all chains (so debug/eval can run full updates if needed)
  solver.setChainEnablerAll(true);
  return true;
}

/** Reset all targets to current effector positions (call after restoring T-pose) */
export function resetTargets() {
  if (!solver) return;
  for (const [handleName, target] of targets) {
    const chainDef = CHAIN_DEFS[handleName];
    if (!chainDef) continue;
    const boneIndex = solver.skeleton.bones.findIndex(b => b.name === chainDef.bones[0]);
    if (boneIndex >= 0) {
      solver.skeleton.bones[boneIndex].getWorldPosition(target.position);
      target.updateMatrixWorld(true);
    }
  }
}

/** Get the solver instance (for debug/helper) */
export function getSolver(): FABRIKSolver | null {
  return solver;
}

/** Get all chain handle names */
export function getHandleNames(): string[] {
  return Object.keys(CHAIN_DEFS);
}

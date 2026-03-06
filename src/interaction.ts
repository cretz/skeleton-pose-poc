import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { solveIK } from './ik-setup';
import { setHandleHover, setHandleActive } from './handle-visuals';
import { computeBudgetSpheres, clampToSphereIntersection, type BudgetSpheres } from './movement-budget';
import type { Timeline } from './timeline';

export interface InteractionState {
  boneVisuals: Map<string, THREE.Object3D>;
  visualToBone: Map<THREE.Object3D, THREE.Bone>;
  modelRoot: THREE.Group | null;
  skeleton: THREE.Skeleton | null;
}

export function setupInteraction(
  canvas: HTMLCanvasElement,
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  state: InteractionState,
  timeline: Timeline,
  options: {
    isPlaying: () => boolean;
    canEdit: () => boolean;
    onDragStart?: () => void;
    onDragEnd?: () => void;
  },
) {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let dragBone: THREE.Bone | null = null;
  let dragIsHips = false;
  const dragPlane = new THREE.Plane();
  const dragOffset = new THREE.Vector3();
  const hipsDragStart = new THREE.Vector3(); // starting model pos for hips drag
  const hipsStartQuat = new THREE.Quaternion(); // starting hips rotation
  let cachedBudget: BudgetSpheres | null = null;

  function getPointerPos(e: PointerEvent) {
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
  }

  // Build a set of all meshes that belong to handle groups for fast lookup
  // and a map from any child mesh back to its registered handle Object3D
  function findHandleFromHit(hitObject: THREE.Object3D): THREE.Object3D | null {
    let obj: THREE.Object3D | null = hitObject;
    while (obj) {
      if (state.visualToBone.has(obj)) return obj;
      obj = obj.parent;
    }
    return null;
  }

  function getHitTargets(): THREE.Object3D[] {
    const targets: THREE.Object3D[] = [];
    for (const [, visual] of state.boneVisuals) {
      targets.push(visual);
    }
    return targets;
  }

  function highlightBone(name: string, active: boolean) {
    const obj = state.boneVisuals.get(name);
    if (!obj) return;
    setHandleActive(obj as THREE.Mesh, active);
  }

  function pinToGround() {
    if (!state.modelRoot || !state.skeleton) return;

    const prevY = state.modelRoot.position.y;

    // Reset to baseline before measuring
    state.modelRoot.position.y = 0;
    state.modelRoot.updateMatrixWorld(true);

    const leftFoot = state.skeleton.bones.find(b => b.name === 'mixamorigLeftFoot');
    const rightFoot = state.skeleton.bones.find(b => b.name === 'mixamorigRightFoot');

    let lowestY = Infinity;
    for (const foot of [leftFoot, rightFoot]) {
      if (!foot) continue;
      const pos = new THREE.Vector3();
      foot.getWorldPosition(pos);
      if (pos.y < lowestY) lowestY = pos.y;
    }

    if (lowestY !== Infinity && lowestY < 0) {
      // Only lift the model UP to keep feet above ground — never push it DOWN.
      // This prevents the model from sinking when legs are bent upward.
      let targetY = -lowestY;
      const MAX_SHIFT = 0.1;
      const delta = targetY - prevY;
      if (delta > 0) {
        // Lifting up: clamp step size
        state.modelRoot.position.y = prevY + Math.min(delta, MAX_SHIFT);
      }
      // If delta <= 0, don't move — model stays at current height
    }
  }

  canvas.addEventListener('pointerdown', (e: PointerEvent) => {
    if (options.isPlaying()) return;
    // Block editing unless on a valid snap point (not t=0, not between snaps)
    if (!options.canEdit()) return;
    getPointerPos(e);
    raycaster.setFromCamera(pointer, camera);

    const hits = raycaster.intersectObjects(getHitTargets(), true);
    if (hits.length === 0) return;

    const handle = findHandleFromHit(hits[0].object);
    if (!handle) return;
    const bone = state.visualToBone.get(handle);
    if (!bone) return;

    options.onDragStart?.();
    dragBone = bone;
    dragIsHips = bone.name === 'mixamorigHips';
    controls.enabled = false;

    // Cache movement budget spheres for this drag session (skip for Hips — it uses root translation)
    if (state.skeleton && !dragIsHips) {
      cachedBudget = computeBudgetSpheres(timeline, bone.name, timeline.currentTime, state.skeleton);
    } else {
      cachedBudget = null;
    }

    // For Hips, anchor on the model root position; for others, on the bone world position
    const anchorPos = new THREE.Vector3();
    if (dragIsHips && state.modelRoot) {
      anchorPos.copy(state.modelRoot.position);
      hipsDragStart.copy(state.modelRoot.position);
      hipsStartQuat.copy(bone.quaternion);
    } else {
      bone.getWorldPosition(anchorPos);
    }

    const cameraDir = new THREE.Vector3();
    camera.getWorldDirection(cameraDir);
    dragPlane.setFromNormalAndCoplanarPoint(cameraDir.negate(), anchorPos);

    const intersect = new THREE.Vector3();
    raycaster.ray.intersectPlane(dragPlane, intersect);
    dragOffset.copy(anchorPos).sub(intersect);

    highlightBone(bone.name, true);
  });

  canvas.addEventListener('pointermove', (e: PointerEvent) => {
    getPointerPos(e);
    raycaster.setFromCamera(pointer, camera);

    if (!dragBone) {
      // Hover
      const hits = raycaster.intersectObjects(getHitTargets(), true);
      for (const [, obj] of state.boneVisuals) {
        setHandleHover(obj as THREE.Mesh, false);
      }
      if (hits.length > 0) {
        const handle = findHandleFromHit(hits[0].object);
        if (handle) {
          setHandleHover(handle as THREE.Mesh, true);
          canvas.style.cursor = 'grab';
        }
      } else {
        canvas.style.cursor = 'default';
      }
      return;
    }

    const target = new THREE.Vector3();
    raycaster.ray.intersectPlane(dragPlane, target);
    target.add(dragOffset);

    if (dragIsHips && state.modelRoot) {
      // Hips drag: translate the entire model root
      state.modelRoot.position.copy(target);

      // Also rotate the Hips bone based on horizontal offset for gyration
      // Small lateral offsets → pelvis tilt/twist
      const delta = new THREE.Vector3().subVectors(target, hipsDragStart);
      // Get camera right/up for context-aware rotation
      const camRight = new THREE.Vector3();
      const camUp = new THREE.Vector3();
      camera.matrixWorld.extractBasis(camRight, camUp, new THREE.Vector3());
      // Project delta onto camera right (twist) and camera up (tilt)
      const twist = delta.dot(camRight) * 0.5; // lateral → Y rotation (twist)
      const tilt = -delta.dot(camUp) * 0.3;    // vertical → X rotation (tilt)
      const gyrate = new THREE.Quaternion()
        .setFromEuler(new THREE.Euler(tilt, twist, 0, 'YXZ'));
      dragBone.quaternion.copy(hipsStartQuat).multiply(gyrate);

      state.modelRoot.updateMatrixWorld(true);
    } else {
      // Clamp to movement budget (speed-limited by distance from neighboring keyframes)
      if (cachedBudget) {
        clampToSphereIntersection(target, cachedBudget);
      }

      if (solveIK(dragBone.name, target)) {
        pinToGround();
      }
    }
  });

  const onPointerUp = () => {
    if (dragBone) {
      highlightBone(dragBone.name, false);
      dragBone = null;
      cachedBudget = null;
      controls.enabled = true;
      canvas.style.cursor = 'default';
      options.onDragEnd?.();
    }
  };

  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
}

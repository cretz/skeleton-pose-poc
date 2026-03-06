import './style.css';
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { createScene } from './scene';
import { Timeline, SNAP_COUNT } from './timeline';
import { createTimelineUI } from './timeline-ui';
import { setupInteraction, type InteractionState } from './interaction';
import { initDebugClient, registerDebugCommand } from './debug-client';
import { createIKSolver, solveIK, getHandleNames, resetTargets } from './ik-setup';
import { createHandleMesh, createArrowOverlays, animateHandles } from './handle-visuals';
import { GhostPreview } from './ghost-preview';

// ---- Setup ----

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const { renderer, scene, camera, controls } = createScene(canvas);
const timeline = new Timeline();
const ghostPreview = new GhostPreview(scene, timeline);
const timelineUI = createTimelineUI(timeline, {
  onScrub: (time) => ghostPreview.update(time),
  onKeyframeChange: () => ghostPreview.update(timeline.currentTime),
});

// ---- Shared state ----

const DRAGGABLE_BONES = new Set(getHandleNames());

const interactionState: InteractionState = {
  boneVisuals: new Map(),
  visualToBone: new Map(),
  modelRoot: null,
  skeleton: null,
};

// ---- Load model ----

new FBXLoader().load('/x-bot.fbx', (fbx) => {
  interactionState.modelRoot = fbx;
  fbx.scale.setScalar(0.01);
  scene.add(fbx);

  // Use the skeleton from the main mesh (Beta_Surface) as the authoritative
  // bone set. Its bones have consistent parent pointers, which IK needs for
  // correct updateMatrixWorld propagation.
  const skinnedMeshes: THREE.SkinnedMesh[] = [];
  fbx.traverse((child) => {
    if ((child as THREE.SkinnedMesh).isSkinnedMesh) {
      child.castShadow = true;
      skinnedMeshes.push(child as THREE.SkinnedMesh);
    }
  });

  // Pick the mesh with the most bones (Beta_Surface) as authoritative
  const primaryMesh = skinnedMeshes.reduce((a, b) =>
    a.skeleton.bones.length >= b.skeleton.bones.length ? a : b
  );
  const skeleton = primaryMesh.skeleton;
  const boneMap = new Map<string, THREE.Bone>();
  for (const bone of skeleton.bones) boneMap.set(bone.name, bone);
  console.log(`Using skeleton from "${primaryMesh.name}" with ${skeleton.bones.length} bones`);

  // Rebind other SkinnedMeshes to use the same bone objects
  for (const sm of skinnedMeshes) {
    if (sm === primaryMesh) continue;
    const oldSkel = sm.skeleton;
    const newBones = oldSkel.bones.map(ob => boneMap.get(ob.name) ?? ob);
    const newSkel = new THREE.Skeleton(newBones, oldSkel.boneInverses);
    sm.bind(newSkel, sm.bindMatrix);
    console.log(`Rebound "${sm.name}" to primary skeleton`);
  }
  if (!skeleton) {
    console.error('No skeleton found');
    return;
  }

  interactionState.skeleton = skeleton;
  timeline.setSkeleton(skeleton, fbx);

  // Visual handles on draggable bones (energy trail groups)
  // Include IK-driven bones + special Hips handle
  const allDraggable = new Set([...DRAGGABLE_BONES, 'mixamorigHips']);
  for (const bone of skeleton.bones) {
    if (allDraggable.has(bone.name)) {
      const handle = createHandleMesh(bone.name);
      bone.add(handle);
      interactionState.boneVisuals.set(bone.name, handle as unknown as THREE.Object3D);
      interactionState.visualToBone.set(handle as unknown as THREE.Object3D, bone);
    }
  }

  // Create scene-level arrow overlays (outside bone hierarchy to avoid scale distortion)
  createArrowOverlays(interactionState.boneVisuals, scene);

  // Ensure world matrices are up-to-date before IK init reads bind poses
  fbx.updateMatrixWorld(true);

  // Create IK solver with anatomical constraints (replaces old CCD + Euler clamp)
  const { solver: ikSolver, targets: ikTargets } = createIKSolver(skeleton);

  // Initialize ghost wireframe previews
  ghostPreview.init(skeleton, fbx);

  // Save T-pose quaternions for reset
  const tPoseQuats = new Map<string, THREE.Quaternion>();
  for (const bone of skeleton.bones) {
    tPoseQuats.set(bone.name, bone.quaternion.clone());
  }
  // Capture T-pose as first keyframe at t=0
  timeline.currentTime = 0;
  timeline.addKeyframe();
  // Default to 2nd snap point so user can start editing immediately
  timeline.currentTime = 1 / SNAP_COUNT;
  timeline.applyAtTime(timeline.currentTime);
  timelineUI.updateMarkers();
  timelineUI.updateSlider();

  // Expose key objects for /eval debugging
  (window as any).__debug = { skeleton, interactionState, timeline, timelineUI, ghostPreview, scene, camera, controls, renderer, THREE, ikSolver, ikTargets };

  // ---- Register debug commands for remote IK testing ----

  registerDebugCommand('pose', (msg: { bone: string; target: { x: number; y: number; z: number } }) => {
    const target = new THREE.Vector3(msg.target.x, msg.target.y, msg.target.z);
    const ok = solveIK(msg.bone, target);
    if (!ok) return { error: `No IK chain for "${msg.bone}"` };
    return { posed: msg.bone, target: { x: target.x, y: target.y, z: target.z } };
  });

  registerDebugCommand('setkey', (msg: { time: number }) => {
    if (msg.time >= 0) timeline.currentTime = msg.time;
    timeline.addKeyframe();
    timelineUI.updateMarkers();
    return { time: timeline.currentTime, keyframeCount: timeline.keyframes.length };
  });

  registerDebugCommand('reset', () => {
    for (const bone of skeleton.bones) {
      const rest = tPoseQuats.get(bone.name);
      if (rest) bone.quaternion.copy(rest);
      else bone.quaternion.set(0, 0, 0, 1);
    }
    fbx.position.set(0, 0, 0); // reset root translation (hips)
    fbx.updateMatrixWorld(true);
    resetTargets();
    return { reset: true };
  });

  // Verify all handles have arrow containers
  for (const [name, handle] of interactionState.boneVisuals) {
    const group = handle as unknown as THREE.Group;
    const hasArrows = group.children.length >= 2 && group.children[1]?.userData?.isArrowContainer;
    if (!hasArrows) console.warn(`Handle "${name}" missing arrow container! children:`, group.children.length);
  }
  console.log('Model loaded. Draggable joints:', [...interactionState.boneVisuals.keys()]);
});

// ---- Wire up interaction ----

setupInteraction(canvas, camera, controls, interactionState, timeline, {
  isPlaying: () => timeline.isPlaying,
  canEdit: () => {
    if (timeline.currentTime <= 0.001) return false;
    if (!timelineUI.isOnSnapPoint()) return false;
    if (timelineUI.isScrubbing()) return false;
    return true;
  },
  onDragStart: () => timelineUI.pushPoseUndo(),
  onDragEnd: () => timelineUI.setDirty(true),
});

// ---- Debug bridge ----

initDebugClient(canvas, () => {
  const skel = interactionState.skeleton;
  const bones: Record<string, { x: number; y: number; z: number; w: number }> = {};
  if (skel) {
    for (const bone of skel.bones) {
      const q = bone.quaternion;
      bones[bone.name] = { x: +q.x.toFixed(4), y: +q.y.toFixed(4), z: +q.z.toFixed(4), w: +q.w.toFixed(4) };
    }
  }
  return {
    currentTime: timeline.currentTime,
    isPlaying: timeline.isPlaying,
    keyframeCount: timeline.keyframes.length,
    keyframes: timeline.keyframes.map(kf => {
      const sample = kf.boneQuaternions.get('mixamorigLeftArm');
      return {
        time: +kf.time.toFixed(3),
        sampleBone: 'mixamorigLeftArm',
        q: sample ? { x: +sample.x.toFixed(4), y: +sample.y.toFixed(4), z: +sample.z.toFixed(4), w: +sample.w.toFixed(4) } : null,
      };
    }),
    currentBones: bones,
  };
});

// ---- Render loop ----

function animate() {
  requestAnimationFrame(animate);

  if (timeline.isPlaying) {
    ghostPreview.hide();
    const stillPlaying = timeline.tick();
    timelineUI.updateSlider();
    if (!stillPlaying) {
      timelineUI.updatePlayStopButton();
      ghostPreview.show();
      ghostPreview.update(timeline.currentTime);
    }
  }

  // Hide handles on first frame (not editable), show otherwise
  const handlesVisible = timeline.currentTime > 0.001 && !timeline.isPlaying;
  for (const [, handle] of interactionState.boneVisuals) {
    handle.visible = handlesVisible;
  }

  // Animate handles (only when visible)
  if (handlesVisible) {
    animateHandles(
      interactionState.boneVisuals as unknown as Map<string, THREE.Mesh>,
      performance.now() / 1000,
      camera,
    );
  }

  controls.update();
  renderer.render(scene, camera);
}

animate();

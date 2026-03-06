import * as THREE from 'three';
import { Timeline, SNAP_COUNT, type PoseKeyframe } from './timeline';
import { getKeyframeColor } from './timeline-ui';

/**
 * Ghost previews showing the skeleton pose at the
 * previous and next keyframes relative to the current scrub time.
 * Uses transparent model clones tinted with keyframe colors.
 */
export class GhostPreview {
  private scene: THREE.Scene;
  private timeline: Timeline;

  private prevHelper: THREE.SkeletonHelper | null = null;
  private nextHelper: THREE.SkeletonHelper | null = null;
  private prevRoot: THREE.Group | null = null;
  private nextRoot: THREE.Group | null = null;
  private prevBoneMap = new Map<string, THREE.Bone>();
  private nextBoneMap = new Map<string, THREE.Bone>();
  private prevMeshes: THREE.Mesh[] = [];
  private nextMeshes: THREE.Mesh[] = [];

  private visible = true;

  constructor(scene: THREE.Scene, timeline: Timeline) {
    this.scene = scene;
    this.timeline = timeline;
  }

  /**
   * Initialize ghost skeletons by cloning the model root.
   * Call once after the FBX model is fully loaded.
   */
  init(skeleton: THREE.Skeleton, modelRoot: THREE.Group) {
    this.prevRoot = this.createGhostClone(modelRoot, skeleton, this.prevBoneMap, this.prevMeshes);
    this.nextRoot = this.createGhostClone(modelRoot, skeleton, this.nextBoneMap, this.nextMeshes);

    // Create SkeletonHelpers for line rendering
    this.prevHelper = new THREE.SkeletonHelper(this.prevRoot);
    this.nextHelper = new THREE.SkeletonHelper(this.nextRoot);

    // Default colors — will be updated per-keyframe
    this.setHelperStyle(this.prevHelper, 0x4488ff);
    this.setHelperStyle(this.nextHelper, 0xff8844);

    this.scene.add(this.prevRoot, this.prevHelper);
    this.scene.add(this.nextRoot, this.nextHelper);

    // Start hidden
    this.setGhostVisible(this.prevRoot, this.prevHelper, false);
    this.setGhostVisible(this.nextRoot, this.nextHelper, false);
  }

  private setHelperStyle(helper: THREE.SkeletonHelper, color: number) {
    const mat = helper.material as THREE.LineBasicMaterial;
    mat.color.set(color);
    mat.transparent = true;
    mat.opacity = 0.5;
    mat.depthTest = false;
  }

  /**
   * Clone the model root. Make meshes transparent ghost versions.
   * Rebind SkinnedMeshes to the cloned skeleton so they actually deform.
   * Collect mesh references for later color updates.
   */
  private createGhostClone(
    modelRoot: THREE.Group,
    _skeleton: THREE.Skeleton,
    boneMap: Map<string, THREE.Bone>,
    meshList: THREE.Mesh[],
  ): THREE.Group {
    const clone = modelRoot.clone(true);

    // First pass: collect handle groups to remove (they have handleColor userData)
    const toRemove: THREE.Object3D[] = [];
    clone.traverse((child) => {
      if (child.userData.handleColor) {
        toRemove.push(child);
      }
    });
    for (const obj of toRemove) {
      obj.parent?.remove(obj);
    }

    // Build bone map from cloned hierarchy
    clone.traverse((child) => {
      if ((child as THREE.Bone).isBone) {
        boneMap.set(child.name, child as THREE.Bone);
      }
    });

    // Second pass: set up ghost materials and rebind SkinnedMeshes to cloned bones
    clone.traverse((child) => {
      if ((child as THREE.SkinnedMesh).isSkinnedMesh) {
        const sm = child as THREE.SkinnedMesh;
        const ghostMat = new THREE.MeshStandardMaterial({
          color: 0x4488ff,
          transparent: true,
          opacity: 0.3,
          depthWrite: false,
          depthTest: false,
          emissive: 0x4488ff,
          emissiveIntensity: 0.5,
          wireframe: false,
        });
        sm.material = ghostMat;
        sm.renderOrder = 500;
        meshList.push(sm);

        // Rebind to cloned bones so the mesh actually deforms with the ghost skeleton
        const oldSkel = sm.skeleton;
        const newBones = oldSkel.bones.map(ob => boneMap.get(ob.name) ?? ob);
        const newSkel = new THREE.Skeleton(newBones, oldSkel.boneInverses.map(bi => bi.clone()));
        sm.bind(newSkel, sm.bindMatrix);
      } else if ((child as THREE.Mesh).isMesh) {
        // Non-skinned meshes (if any)
        const mesh = child as THREE.Mesh;
        const ghostMat = new THREE.MeshStandardMaterial({
          color: 0x4488ff,
          transparent: true,
          opacity: 0.3,
          depthWrite: false,
          depthTest: false,
          emissive: 0x4488ff,
          emissiveIntensity: 0.5,
          wireframe: false,
        });
        mesh.material = ghostMat;
        mesh.renderOrder = 500;
        meshList.push(mesh);
      }
    });

    return clone;
  }

  /**
   * Apply a keyframe pose to a ghost's bone map.
   */
  private applyPoseToGhost(
    pose: PoseKeyframe,
    boneMap: Map<string, THREE.Bone>,
    root: THREE.Group,
  ) {
    for (const [name, q] of pose.boneQuaternions) {
      const bone = boneMap.get(name);
      if (bone) bone.quaternion.copy(q);
    }
    if (pose.rootPosition) {
      root.position.copy(pose.rootPosition);
    }
  }

  /** Set color on all ghost meshes and helper */
  private setGhostColor(
    meshes: THREE.Mesh[],
    helper: THREE.SkeletonHelper | null,
    colorStr: string,
  ) {
    const color = new THREE.Color(colorStr);
    for (const mesh of meshes) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.color.copy(color);
      mat.emissive.copy(color);
    }
    if (helper) {
      (helper.material as THREE.LineBasicMaterial).color.copy(color);
    }
  }

  private setGhostVisible(
    root: THREE.Group | null,
    helper: THREE.SkeletonHelper | null,
    vis: boolean,
  ) {
    if (root) root.visible = vis;
    if (helper) helper.visible = vis;
  }

  /** Get the keyframe index for a given keyframe */
  private getKeyframeIndex(kf: PoseKeyframe): number {
    const tol = 0.5 / SNAP_COUNT;
    return this.timeline.keyframes.findIndex(k => Math.abs(k.time - kf.time) < tol);
  }

  /**
   * Update ghost previews based on the current scrub time.
   *
   * Rules:
   * - Need 2+ keyframes for ghosts to make sense (single key = pose never changes)
   * - Need both prev AND next keyframes (no next = pose holds, no prev = impossible)
   * - Prev ghost: only if we're NOT sitting exactly on the prev keyframe
   * - Next ghost: only if we're NOT sitting exactly on the next keyframe
   */
  update(currentTime: number) {
    if (!this.visible) return;

    const tol = 0.5 / SNAP_COUNT;
    const { prev, next } = this.timeline.getSurroundingKeyframes(currentTime);

    // Both prev and next must exist and be different keyframes for any ghost
    const hasRange = this.timeline.keyframes.length >= 2 && prev !== null && next !== null;

    const showPrev = hasRange && Math.abs(prev!.time - currentTime) > tol;
    if (showPrev && this.prevRoot) {
      this.applyPoseToGhost(prev!, this.prevBoneMap, this.prevRoot);
      this.prevRoot.updateMatrixWorld(true);
      const idx = this.getKeyframeIndex(prev!);
      this.setGhostColor(this.prevMeshes, this.prevHelper, getKeyframeColor(idx));
      this.setGhostVisible(this.prevRoot, this.prevHelper, true);
    } else {
      this.setGhostVisible(this.prevRoot, this.prevHelper, false);
    }

    const showNext = hasRange && Math.abs(next!.time - currentTime) > tol;
    if (showNext && this.nextRoot) {
      this.applyPoseToGhost(next!, this.nextBoneMap, this.nextRoot);
      this.nextRoot.updateMatrixWorld(true);
      const idx = this.getKeyframeIndex(next!);
      this.setGhostColor(this.nextMeshes, this.nextHelper, getKeyframeColor(idx));
      this.setGhostVisible(this.nextRoot, this.nextHelper, true);
    } else {
      this.setGhostVisible(this.nextRoot, this.nextHelper, false);
    }
  }

  hide() {
    this.visible = false;
    this.setGhostVisible(this.prevRoot, this.prevHelper, false);
    this.setGhostVisible(this.nextRoot, this.nextHelper, false);
  }

  show() {
    this.visible = true;
  }

  dispose() {
    if (this.prevHelper) this.scene.remove(this.prevHelper);
    if (this.nextHelper) this.scene.remove(this.nextHelper);
    if (this.prevRoot) this.scene.remove(this.prevRoot);
    if (this.nextRoot) this.scene.remove(this.nextRoot);
  }
}

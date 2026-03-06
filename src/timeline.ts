import * as THREE from 'three';

export const DODGE_WINDOW_SECONDS = 5;
export const SNAP_COUNT = 17;

/** Snap a normalized time (0-1) to the nearest grid point */
export function snapTime(t: number): number {
  return Math.round(t * SNAP_COUNT) / SNAP_COUNT;
}

export interface PoseKeyframe {
  time: number; // 0-1 normalized
  boneQuaternions: Map<string, THREE.Quaternion>;
  rootPosition: THREE.Vector3; // model root translation (hips movement)
}

export class Timeline {
  keyframes: PoseKeyframe[] = [];
  currentTime = 0; // 0-1
  isPlaying = false;
  isLooping = false;
  playStartRealTime = 0;

  private skeleton: THREE.Skeleton | null = null;
  private modelRoot: THREE.Group | null = null;

  // Undo/redo stacks — each entry is a deep clone of keyframes array
  private undoStack: PoseKeyframe[][] = [];
  private redoStack: PoseKeyframe[][] = [];

  setSkeleton(skel: THREE.Skeleton, modelRoot?: THREE.Group) {
    this.skeleton = skel;
    if (modelRoot) this.modelRoot = modelRoot;
  }

  getSkeleton(): THREE.Skeleton | null { return this.skeleton; }
  getModelRoot(): THREE.Group | null { return this.modelRoot; }

  /** Deep-clone the current keyframes array for undo storage */
  private cloneKeyframes(): PoseKeyframe[] {
    return this.keyframes.map(kf => ({
      time: kf.time,
      boneQuaternions: new Map(
        [...kf.boneQuaternions].map(([name, q]) => [name, q.clone()])
      ),
      rootPosition: kf.rootPosition.clone(),
    }));
  }

  /** Push current state to undo stack (call before mutating keyframes) */
  private pushUndo() {
    this.undoStack.push(this.cloneKeyframes());
    this.redoStack.length = 0; // clear redo on new action
  }

  undo(): boolean {
    if (this.undoStack.length === 0) return false;
    this.redoStack.push(this.cloneKeyframes());
    this.keyframes = this.undoStack.pop()!;
    this.applyAtTime(this.currentTime);
    return true;
  }

  redo(): boolean {
    if (this.redoStack.length === 0) return false;
    this.undoStack.push(this.cloneKeyframes());
    this.keyframes = this.redoStack.pop()!;
    this.applyAtTime(this.currentTime);
    return true;
  }

  canUndo(): boolean { return this.undoStack.length > 0; }
  canRedo(): boolean { return this.redoStack.length > 0; }

  capturePose(): PoseKeyframe {
    const boneQuaternions = new Map<string, THREE.Quaternion>();
    if (this.skeleton) {
      for (const bone of this.skeleton.bones) {
        boneQuaternions.set(bone.name, bone.quaternion.clone());
      }
    }
    const rootPosition = this.modelRoot ? this.modelRoot.position.clone() : new THREE.Vector3();
    return { time: this.currentTime, boneQuaternions, rootPosition };
  }

  applyPose(pose: PoseKeyframe) {
    if (!this.skeleton) return;
    for (const bone of this.skeleton.bones) {
      const q = pose.boneQuaternions.get(bone.name);
      if (q) bone.quaternion.copy(q);
    }
    if (this.modelRoot && pose.rootPosition) {
      this.modelRoot.position.copy(pose.rootPosition);
    }
    // Force world matrix update so SkinnedMesh picks up changes
    this.skeleton.bones[0].updateMatrixWorld(true);
  }

  lerpPoses(a: PoseKeyframe, b: PoseKeyframe, t: number) {
    if (!this.skeleton) return;
    for (const bone of this.skeleton.bones) {
      const qa = a.boneQuaternions.get(bone.name);
      const qb = b.boneQuaternions.get(bone.name);
      if (qa && qb) {
        bone.quaternion.slerpQuaternions(qa, qb, t);
      }
    }
    if (this.modelRoot && a.rootPosition && b.rootPosition) {
      this.modelRoot.position.lerpVectors(a.rootPosition, b.rootPosition, t);
    }
    this.skeleton.bones[0].updateMatrixWorld(true);
  }

  applyAtTime(time: number) {
    if (this.keyframes.length === 0) return;
    if (this.keyframes.length === 1) {
      this.applyPose(this.keyframes[0]);
      return;
    }

    const sorted = this.keyframes; // already kept sorted

    if (time <= sorted[0].time) {
      this.applyPose(sorted[0]);
      return;
    }
    if (time >= sorted[sorted.length - 1].time) {
      this.applyPose(sorted[sorted.length - 1]);
      return;
    }

    for (let i = 0; i < sorted.length - 1; i++) {
      if (time >= sorted[i].time && time <= sorted[i + 1].time) {
        const t = (time - sorted[i].time) / (sorted[i + 1].time - sorted[i].time);
        this.lerpPoses(sorted[i], sorted[i + 1], t);
        return;
      }
    }
  }

  addKeyframe() {
    this.pushUndo();

    // Snap to grid before storing
    this.currentTime = snapTime(this.currentTime);

    // Replace existing keyframe at this snap point
    const tolerance = 0.5 / SNAP_COUNT;
    const idx = this.keyframes.findIndex(k => Math.abs(k.time - this.currentTime) < tolerance);
    if (idx >= 0) this.keyframes.splice(idx, 1);

    const kf = this.capturePose();
    this.keyframes.push(kf);
    this.keyframes.sort((a, b) => a.time - b.time);

    // Debug: log a sample bone quaternion to verify keyframes differ
    const sample = kf.boneQuaternions.get('mixamorigLeftArm');
    console.log(`Keyframe at t=${kf.time.toFixed(3)}: leftArm q=(${sample?.x.toFixed(3)}, ${sample?.y.toFixed(3)}, ${sample?.z.toFixed(3)}, ${sample?.w.toFixed(3)}), total keyframes: ${this.keyframes.length}`);
  }

  deleteKeyframe(time: number): boolean {
    if (time <= 0.001) return false; // protect t=0
    this.pushUndo();
    const tolerance = 0.5 / SNAP_COUNT;
    const idx = this.keyframes.findIndex(k => Math.abs(k.time - time) < tolerance);
    if (idx < 0) return false;
    this.keyframes.splice(idx, 1);
    this.applyAtTime(this.currentTime);
    return true;
  }

  /**
   * Find keyframes surrounding the given time.
   * When exactly on a keyframe, prev = that keyframe, next = the one after it.
   * This ensures prev !== next unless there's only one keyframe.
   */
  getSurroundingKeyframes(time: number): { prev: PoseKeyframe | null; next: PoseKeyframe | null } {
    const tol = 0.5 / SNAP_COUNT;
    let prev: PoseKeyframe | null = null;
    let next: PoseKeyframe | null = null;
    for (const kf of this.keyframes) {
      if (kf.time <= time + tol) prev = kf;
      // next must be strictly after (beyond tolerance) unless we haven't found one yet
      if (kf.time > time + tol && !next) next = kf;
    }
    return { prev, next };
  }

  play() {
    if (this.keyframes.length < 2) return;
    this.isPlaying = true;
    this.currentTime = 0;
    this.playStartRealTime = performance.now();
  }

  stop() {
    this.isPlaying = false;
    // Snap to nearest grid point
    this.currentTime = snapTime(this.currentTime);
    this.applyAtTime(this.currentTime);
  }

  /** Call each frame. Returns true if still playing. */
  tick(): boolean {
    if (!this.isPlaying) return false;

    const elapsed = (performance.now() - this.playStartRealTime) / 1000;
    this.currentTime = Math.min(elapsed / DODGE_WINDOW_SECONDS, 1);
    this.applyAtTime(this.currentTime);

    if (this.currentTime >= 1) {
      if (this.isLooping) {
        // Restart from beginning
        this.currentTime = 0;
        this.playStartRealTime = performance.now();
        this.applyAtTime(0);
        return true;
      }
      this.isPlaying = false;
      // Snap to end
      this.currentTime = 1;
      return false;
    }
    return true;
  }
}

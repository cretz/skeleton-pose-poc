import { Timeline, DODGE_WINDOW_SECONDS, SNAP_COUNT, snapTime } from './timeline';

/** Per-keyframe color palette — cycles through these as keyframes are added */
const KEYFRAME_COLORS = [
  '#888',    // 0: first key (locked, grey)
  '#4af',    // 1: blue
  '#f84',    // 2: orange
  '#4f8',    // 3: green
  '#f4f',    // 4: magenta
  '#ff4',    // 5: yellow
  '#4ff',    // 6: cyan
  '#f44',    // 7: red
  '#a6f',    // 8: purple
];

/** Get color for a keyframe by its index */
export function getKeyframeColor(index: number): string {
  if (index === 0) return KEYFRAME_COLORS[0];
  return KEYFRAME_COLORS[((index - 1) % (KEYFRAME_COLORS.length - 1)) + 1];
}

export interface TimelineUIOptions {
  onScrub?: (time: number) => void;
  onKeyframeChange?: () => void;
}

export function createTimelineUI(timeline: Timeline, options: TimelineUIOptions = {}) {
  const container = document.createElement('div');
  container.id = 'timeline';
  container.innerHTML = `
    <div class="timeline-controls">
      <button id="btn-playstop">&#9654; Play</button>
      <label id="loop-toggle" class="loop-toggle"><input type="checkbox" id="chk-loop"> Loop</label>
      <button id="btn-keyframe">&#9679; Set Key</button>
      <button id="btn-reset" style="display:none">&#10007; Reset</button>
      <button id="btn-undo" disabled>&#8630; Undo</button>
      <button id="btn-redo" disabled>&#8631; Redo</button>
      <button id="btn-pose-undo" style="display:none" disabled>&#8630; Undo Drag</button>
      <button id="btn-pose-redo" style="display:none" disabled>&#8631; Redo Drag</button>
      <span id="dirty-indicator" style="display:none; color:#fa4; font-size:12px;">unsaved pose</span>
      <span id="locked-indicator" style="display:none; color:#f66; font-size:12px;">first keyframe locked</span>
      <span id="time-display">0.00s</span>
    </div>
    <div class="timeline-track" id="timeline-track">
      <div class="timeline-track-bar"></div>
      <div class="timeline-keyframes" id="keyframe-markers"></div>
      <div class="timeline-thumb" id="timeline-thumb"></div>
    </div>
  `;
  document.body.appendChild(container);

  // Render snap grid lines
  const track = document.getElementById('timeline-track') as HTMLDivElement;
  for (let i = 0; i <= SNAP_COUNT; i++) {
    const line = document.createElement('div');
    line.className = 'grid-line';
    line.style.left = (i / SNAP_COUNT * 100) + '%';
    track.appendChild(line);
  }

  const thumb = document.getElementById('timeline-thumb') as HTMLDivElement;
  const timeDisplay = document.getElementById('time-display') as HTMLSpanElement;
  const keyframeMarkers = document.getElementById('keyframe-markers') as HTMLDivElement;
  const btnPlayStop = document.getElementById('btn-playstop') as HTMLButtonElement;
  const chkLoop = document.getElementById('chk-loop') as HTMLInputElement;
  const btnKeyframe = document.getElementById('btn-keyframe') as HTMLButtonElement;
  const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;
  const btnUndo = document.getElementById('btn-undo') as HTMLButtonElement;
  const btnRedo = document.getElementById('btn-redo') as HTMLButtonElement;
  const btnPoseUndo = document.getElementById('btn-pose-undo') as HTMLButtonElement;
  const btnPoseRedo = document.getElementById('btn-pose-redo') as HTMLButtonElement;
  const dirtyIndicator = document.getElementById('dirty-indicator') as HTMLSpanElement;
  const lockedIndicator = document.getElementById('locked-indicator') as HTMLSpanElement;

  let dirty = false;
  let selectedKeyframeTime: number | null = null;
  let isDraggingSlider = false;

  // --- Pose undo/redo (within an editing session, for individual bone drags) ---
  interface PoseSnapshot {
    boneQuats: Map<string, { x: number; y: number; z: number; w: number }>;
    rootPos: { x: number; y: number; z: number };
  }
  let poseUndoStack: PoseSnapshot[] = [];
  let poseRedoStack: PoseSnapshot[] = [];

  function capturePoseSnapshot(): PoseSnapshot | null {
    const skel = timeline.getSkeleton();
    const root = timeline.getModelRoot();
    if (!skel) return null;
    const boneQuats = new Map<string, { x: number; y: number; z: number; w: number }>();
    for (const bone of skel.bones) {
      const q = bone.quaternion;
      boneQuats.set(bone.name, { x: q.x, y: q.y, z: q.z, w: q.w });
    }
    const rootPos = root ? { x: root.position.x, y: root.position.y, z: root.position.z } : { x: 0, y: 0, z: 0 };
    return { boneQuats, rootPos };
  }

  function applyPoseSnapshot(snap: PoseSnapshot) {
    const skel = timeline.getSkeleton();
    const root = timeline.getModelRoot();
    if (!skel) return;
    for (const bone of skel.bones) {
      const q = snap.boneQuats.get(bone.name);
      if (q) bone.quaternion.set(q.x, q.y, q.z, q.w);
    }
    if (root) root.position.set(snap.rootPos.x, snap.rootPos.y, snap.rootPos.z);
    skel.bones[0].updateMatrixWorld(true);
  }

  function pushPoseUndo() {
    const snap = capturePoseSnapshot();
    if (snap) {
      poseUndoStack.push(snap);
      poseRedoStack.length = 0;
    }
    updatePoseUndoButtons();
  }

  function updatePoseUndoButtons() {
    btnPoseUndo.disabled = poseUndoStack.length === 0;
    btnPoseRedo.disabled = poseRedoStack.length === 0;
  }

  function updateLockedIndicator() {
    const atFirstKey = timeline.currentTime <= 0.001;
    lockedIndicator.style.display = atFirstKey && !dirty ? '' : 'none';
  }

  function updatePlayStopButton() {
    if (timeline.isPlaying) {
      btnPlayStop.innerHTML = '&#9632; Stop';
      btnPlayStop.classList.add('btn-playing');
    } else {
      btnPlayStop.innerHTML = '&#9654; Play';
      btnPlayStop.classList.remove('btn-playing');
    }
  }

  function updateUndoRedoButtons() {
    btnUndo.disabled = dirty || !timeline.canUndo();
    btnRedo.disabled = dirty || !timeline.canRedo();
    // Show keyframe undo/redo when NOT editing, pose undo/redo when editing
    btnUndo.style.display = dirty ? 'none' : '';
    btnRedo.style.display = dirty ? 'none' : '';
    btnPoseUndo.style.display = dirty ? '' : 'none';
    btnPoseRedo.style.display = dirty ? '' : 'none';
    if (dirty) updatePoseUndoButtons();
  }

  function setDirty(isDirty: boolean) {
    dirty = isDirty;
    btnReset.style.display = isDirty ? '' : 'none';
    dirtyIndicator.style.display = isDirty ? '' : 'none';
    btnPlayStop.style.display = isDirty ? 'none' : '';
    chkLoop.parentElement!.style.display = isDirty ? 'none' : '';
    track.classList.toggle('timeline-track--locked', isDirty);
    if (!isDirty) {
      updatePlayStopButton();
      // Clear pose undo stacks when leaving edit mode
      poseUndoStack = [];
      poseRedoStack = [];
    }
    updateUndoRedoButtons();
    updateLockedIndicator();
  }

  function updateMarkers() {
    keyframeMarkers.innerHTML = '';
    for (let ki = 0; ki < timeline.keyframes.length; ki++) {
      const kf = timeline.keyframes[ki];
      const dot = document.createElement('div');
      dot.className = 'keyframe-dot';
      dot.style.left = (kf.time * 100) + '%';
      dot.title = (kf.time * DODGE_WINDOW_SECONDS).toFixed(2) + 's';

      const kfColor = getKeyframeColor(ki);
      dot.style.background = kfColor;
      dot.style.color = kfColor;

      const isSelected = selectedKeyframeTime !== null &&
        Math.abs(kf.time - selectedKeyframeTime) < 0.5 / SNAP_COUNT;
      if (isSelected) dot.classList.add('keyframe-dot--selected');

      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        if (dirty) return;
        selectedKeyframeTime = kf.time;
        timeline.currentTime = kf.time;
        timeline.applyAtTime(kf.time);
        updateThumb();
        updateMarkers();
        updateLockedIndicator();
        options.onScrub?.(kf.time);
      });

      if (isSelected && kf.time > 0.001) {
        const delBtn = document.createElement('span');
        delBtn.className = 'keyframe-delete';
        delBtn.textContent = '\u00d7';
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          timeline.deleteKeyframe(kf.time);
          selectedKeyframeTime = null;
          updateMarkers();
          updateThumb();
          updateUndoRedoButtons();
          options.onKeyframeChange?.();
        });
        dot.appendChild(delBtn);
      }

      keyframeMarkers.appendChild(dot);
    }
  }

  // --- Custom snap slider ---

  function updateThumb() {
    thumb.style.left = (timeline.currentTime * 100) + '%';
    timeDisplay.textContent = (timeline.currentTime * DODGE_WINDOW_SECONDS).toFixed(2) + 's';
  }

  function getTimeFromPointer(clientX: number): number {
    const rect = track.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio;
  }

  function scrubToSnap(clientX: number) {
    if (timeline.isPlaying || dirty) return;
    const raw = getTimeFromPointer(clientX);
    const snapped = snapTime(raw);
    timeline.currentTime = snapped;
    updateThumb();
    updateMarkers();
    timeline.applyAtTime(timeline.currentTime);
    updateLockedIndicator();
    options.onScrub?.(timeline.currentTime);
  }

  // Click on track → instant snap
  track.addEventListener('pointerdown', (e: PointerEvent) => {
    if (dirty) return;
    // Ignore clicks on keyframe dots (they handle themselves)
    if ((e.target as HTMLElement).classList.contains('keyframe-dot') ||
        (e.target as HTMLElement).classList.contains('keyframe-delete')) return;

    isDraggingSlider = true;
    thumb.classList.add('timeline-thumb--dragging');
    scrubToSnap(e.clientX);
    selectedKeyframeTime = null;

    const onMove = (ev: PointerEvent) => {
      // Free scrub during drag
      if (timeline.isPlaying || dirty) return;
      const raw = getTimeFromPointer(ev.clientX);
      timeline.currentTime = raw;
      updateThumb();
      timeline.applyAtTime(timeline.currentTime);
      options.onScrub?.(timeline.currentTime);
    };

    const onUp = (ev: PointerEvent) => {
      isDraggingSlider = false;
      thumb.classList.remove('timeline-thumb--dragging');
      // Snap on release
      scrubToSnap(ev.clientX);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // Block arrow keys from doing anything useful
  track.addEventListener('keydown', (e) => e.preventDefault());

  btnKeyframe.addEventListener('click', () => {
    timeline.addKeyframe();
    selectedKeyframeTime = null;
    updateMarkers();
    setDirty(false);
    updateUndoRedoButtons();
    options.onKeyframeChange?.();
  });

  btnReset.addEventListener('click', () => {
    timeline.applyAtTime(timeline.currentTime);
    setDirty(false);
  });

  // Play/Stop toggle
  btnPlayStop.addEventListener('click', () => {
    if (timeline.isPlaying) {
      // Stop
      timeline.stop();
      updatePlayStopButton();
      updateThumb();
      updateMarkers();
      options.onScrub?.(timeline.currentTime);
    } else {
      // Play
      if (dirty) return;
      timeline.play();
      updatePlayStopButton();
    }
  });

  // Loop toggle
  chkLoop.addEventListener('change', () => {
    timeline.isLooping = chkLoop.checked;
  });

  btnUndo.addEventListener('click', () => {
    if (dirty) return;
    if (timeline.undo()) {
      selectedKeyframeTime = null;
      updateMarkers();
      updateThumb();
      updateUndoRedoButtons();
      options.onKeyframeChange?.();
    }
  });

  btnRedo.addEventListener('click', () => {
    if (dirty) return;
    if (timeline.redo()) {
      selectedKeyframeTime = null;
      updateMarkers();
      updateThumb();
      updateUndoRedoButtons();
      options.onKeyframeChange?.();
    }
  });

  // Pose undo/redo (during editing)
  btnPoseUndo.addEventListener('click', () => {
    if (!dirty || poseUndoStack.length === 0) return;
    const current = capturePoseSnapshot();
    if (current) poseRedoStack.push(current);
    const prev = poseUndoStack.pop()!;
    applyPoseSnapshot(prev);
    updatePoseUndoButtons();
  });

  btnPoseRedo.addEventListener('click', () => {
    if (!dirty || poseRedoStack.length === 0) return;
    const current = capturePoseSnapshot();
    if (current) poseUndoStack.push(current);
    const next = poseRedoStack.pop()!;
    applyPoseSnapshot(next);
    updatePoseUndoButtons();
  });

  return {
    updateMarkers,
    updateSlider: updateThumb,
    setDirty,
    isDirty: () => dirty,
    isOnSnapPoint: () => {
      const snapped = snapTime(timeline.currentTime);
      return Math.abs(timeline.currentTime - snapped) < 0.5 / SNAP_COUNT;
    },
    isScrubbing: () => isDraggingSlider,
    /** Call before a bone drag starts to snapshot the pose for undo */
    pushPoseUndo,
    /** Update play/stop button state (call from render loop when playback ends) */
    updatePlayStopButton,
  };
}

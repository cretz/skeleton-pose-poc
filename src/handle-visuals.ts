import * as THREE from 'three';

/** Body region color mapping */
const REGION_COLORS: Record<string, number> = {
  // Arms — blue
  mixamorigLeftHand: 0x4488ff,
  mixamorigLeftForeArm: 0x4488ff,
  mixamorigLeftArm: 0x4488ff,
  mixamorigRightHand: 0x4488ff,
  mixamorigRightForeArm: 0x4488ff,
  mixamorigRightArm: 0x4488ff,
  // Hands (wrist) — lighter blue
  mixamorigLeftHandMiddle1: 0x66aaff,
  mixamorigRightHandMiddle1: 0x66aaff,
  // Legs — green
  mixamorigLeftFoot: 0x44cc66,
  mixamorigRightFoot: 0x44cc66,
  mixamorigLeftLeg: 0x44cc66,
  mixamorigRightLeg: 0x44cc66,
  // Feet (ankle) — lighter green
  mixamorigLeftToeBase: 0x66eea0,
  mixamorigRightToeBase: 0x66eea0,
  // Hips — orange
  mixamorigHips: 0xff8844,
  // Spine — yellow
  mixamorigSpine1: 0xcccc44,
  mixamorigSpine2: 0xcccc44,
  // Head — white
  mixamorigHead: 0xeeeeee,
};

/** Number of directional arrows per handle */
const ARROW_COUNT = 6;
/** Length of each arrow in local units */
const ARROW_LENGTH = 14;
/** Radius of the curved arrow tube */
const ARROW_TUBE_RADIUS = 1.0;
/** Size of arrowhead cone */
const ARROWHEAD_RADIUS = 2.2;
const ARROWHEAD_HEIGHT = 3.5;

/** Scale factor for arrow sizes — applied in world space (model is 0.01 scale) */
const WORLD_ARROW_SCALE = 0.01;

/**
 * Scene-level arrow overlays, keyed by bone name.
 * These live outside the bone hierarchy to avoid rotation/scale distortion.
 */
const arrowOverlays = new Map<string, THREE.Group>();

export function getColor(boneName: string): number {
  return REGION_COLORS[boneName] ?? 0x44aaff;
}

/**
 * Create a handle group (core sphere only — arrows are added separately at scene level).
 * The core sphere is parented to the bone for automatic positioning.
 */
export function createHandleMesh(boneName: string): THREE.Group {
  const color = REGION_COLORS[boneName] ?? 0x44aaff;
  const group = new THREE.Group();

  const isHips = boneName === 'mixamorigHips';
  const coreRadius = isHips ? 10 : 4;

  // Core sphere — big, glowing, primary hit target
  const coreGeo = new THREE.SphereGeometry(coreRadius, 12, 8);
  const coreMat = new THREE.MeshStandardMaterial({
    color,
    roughness: 0.15,
    transparent: true,
    opacity: 0.65,
    emissive: color,
    emissiveIntensity: 0.4,
    depthTest: false,
  });
  const core = new THREE.Mesh(coreGeo, coreMat);
  core.renderOrder = 999;
  group.add(core);

  group.userData.handleColor = color;
  group.userData.boneName = boneName;
  group.userData.phaseOffset = Math.random() * Math.PI * 2;

  return group;
}

/**
 * Create arrow overlays for all handles and add them to the scene.
 * Call once after handles are created.
 */
export function createArrowOverlays(
  handles: Map<string, THREE.Object3D>,
  scene: THREE.Scene,
) {
  for (const [boneName] of handles) {
    const color = REGION_COLORS[boneName] ?? 0x44aaff;
    const isHips = boneName === 'mixamorigHips';
    const arrowScale = isHips ? 1.6 : 1.0;

    const arrowContainer = new THREE.Group();
    arrowContainer.userData.isArrowContainer = true;
    arrowContainer.userData.boneName = boneName;
    arrowContainer.renderOrder = 998;

    for (let i = 0; i < ARROW_COUNT; i++) {
      const angle = (i / ARROW_COUNT) * Math.PI * 2;
      const arrow = createCurvedArrow(angle, color, i, arrowScale);
      arrowContainer.add(arrow);
    }

    // Scale to match model world space (arrows are authored in bone-local units)
    arrowContainer.scale.setScalar(WORLD_ARROW_SCALE);

    scene.add(arrowContainer);
    arrowOverlays.set(boneName, arrowContainer);
  }
}

/**
 * Create a single curved arrow — tube along a bezier + cone arrowhead.
 */
function createCurvedArrow(angle: number, color: number, index: number, scale = 1.0): THREE.Group {
  const arrow = new THREE.Group();

  const dir = new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
  const perp = new THREE.Vector3(-Math.sin(angle), Math.cos(angle), 0);
  const bowSign = (index % 2 === 0) ? 1 : -1;

  const len = ARROW_LENGTH * scale;
  const startOffset = 5 * scale;
  const bowAmt = len * 0.15;

  const p0 = dir.clone().multiplyScalar(startOffset);
  const p1 = dir.clone().multiplyScalar(len * 0.55)
    .add(perp.clone().multiplyScalar(bowSign * bowAmt));
  const p2 = dir.clone().multiplyScalar(len);

  const curve = new THREE.QuadraticBezierCurve3(p0, p1, p2);

  const tubeGeo = new THREE.TubeGeometry(curve, 12, ARROW_TUBE_RADIUS * scale, 8, false);
  const tubeMat = new THREE.MeshStandardMaterial({
    color,
    transparent: true,
    opacity: 0.7,
    emissive: color,
    emissiveIntensity: 0.5,
    depthTest: false,
  });
  const tube = new THREE.Mesh(tubeGeo, tubeMat);
  tube.renderOrder = 998;
  arrow.add(tube);

  const coneGeo = new THREE.ConeGeometry(ARROWHEAD_RADIUS * scale, ARROWHEAD_HEIGHT * scale, 6);
  const coneMat = new THREE.MeshStandardMaterial({
    color,
    transparent: true,
    opacity: 0.85,
    emissive: color,
    emissiveIntensity: 0.6,
    depthTest: false,
  });
  const cone = new THREE.Mesh(coneGeo, coneMat);
  cone.renderOrder = 998;

  const tipPos = curve.getPointAt(1);
  const tipTangent = curve.getTangentAt(1).normalize();
  cone.position.copy(tipPos).add(tipTangent.clone().multiplyScalar(ARROWHEAD_HEIGHT * scale * 0.5));

  const up = new THREE.Vector3(0, 1, 0);
  const quat = new THREE.Quaternion().setFromUnitVectors(up, tipTangent);
  cone.quaternion.copy(quat);

  arrow.add(cone);
  arrow.userData.arrowIndex = index;
  arrow.userData.baseAngle = angle;

  return arrow;
}

// Reusable vectors for animation
const _boneWorldPos = new THREE.Vector3();
const _lookDir = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _mat4 = new THREE.Matrix4();

/**
 * Animate all handle groups + their arrow overlays. Call each frame.
 * Positions arrow overlays at bone world positions, billboards toward camera.
 */
export function animateHandles(
  handles: Map<string, THREE.Mesh>,
  time: number,
  camera: THREE.Camera,
) {
  // Camera basis for billboarding (shared across all handles)
  camera.matrixWorld.extractBasis(_camRight, _camUp, _lookDir);
  _lookDir.negate(); // extractBasis gives -Z, we want toward-camera
  _mat4.makeBasis(_camRight, _camUp, _lookDir);
  const billboardQuat = new THREE.Quaternion().setFromRotationMatrix(_mat4);

  for (const [boneName, mesh] of handles) {
    const group = mesh as unknown as THREE.Group;
    if (!group.userData.handleColor) continue;

    const phase = group.userData.phaseOffset ?? 0;

    // Pulse the core sphere
    const core = group.children[0] as THREE.Mesh;
    if (core && core.material) {
      const mat = core.material as THREE.MeshStandardMaterial;
      const pulse = 0.3 + Math.sin(time * 2 + phase) * 0.15;
      mat.emissiveIntensity = pulse;
      const scalePulse = 1.0 + Math.sin(time * 1.5 + phase) * 0.08;
      core.scale.setScalar(scalePulse);
    }

    // Update the scene-level arrow overlay
    const overlay = arrowOverlays.get(boneName);
    if (overlay) {
      // Match visibility to handle
      overlay.visible = group.visible;

      if (group.visible) {
        // Position at bone's world pos
        group.getWorldPosition(_boneWorldPos);
        overlay.position.copy(_boneWorldPos);

        // Billboard rotation (already in world space, no parent transform issues)
        overlay.quaternion.copy(billboardQuat);

        // Animate arrows — subtle breathing
        for (let i = 0; i < overlay.children.length; i++) {
          const arrow = overlay.children[i] as THREE.Group;
          const breathe = 0.55 + Math.sin(time * 1.8 + phase + i * 0.9) * 0.15;
          for (const child of arrow.children) {
            if ((child as THREE.Mesh).isMesh) {
              const mat = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
              mat.opacity = breathe;
            }
          }
        }
      }
    }
  }
}

export function setHandleHover(mesh: THREE.Mesh, hovered: boolean) {
  const group = mesh as unknown as THREE.Group;
  if (!group.children) return;
  const core = group.children[0] as THREE.Mesh;
  if (!core || !core.material) return;
  const mat = core.material as THREE.MeshStandardMaterial;
  mat.emissiveIntensity = hovered ? 0.7 : 0.4;
  mat.opacity = hovered ? 0.9 : 0.65;

  // Brighten arrows on hover
  const boneName = group.userData.boneName;
  const overlay = boneName ? arrowOverlays.get(boneName) : null;
  if (overlay) {
    for (const arrow of overlay.children) {
      for (const child of (arrow as THREE.Group).children) {
        if ((child as THREE.Mesh).isMesh) {
          const m = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
          m.opacity = hovered ? 0.85 : 0.55;
          m.emissiveIntensity = hovered ? 0.7 : 0.5;
        }
      }
    }
  }
}

export function setHandleActive(mesh: THREE.Mesh, active: boolean) {
  const group = mesh as unknown as THREE.Group;
  if (!group.children) return;
  const core = group.children[0] as THREE.Mesh;
  if (!core || !core.material) return;
  const mat = core.material as THREE.MeshStandardMaterial;
  mat.emissiveIntensity = active ? 0.9 : 0.4;
  mat.opacity = active ? 1.0 : 0.65;
}

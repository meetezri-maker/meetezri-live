import * as THREE from "three";

/**
 * DEV-ONLY rendering experiment for the Romy presence review ("render B").
 *
 * Kept apart from the animation layers so a review can attribute a visible
 * difference to rendering OR to behaviour, never both at once. Production never
 * sets the variant (every entry is behind `import.meta.env.DEV`), and "a" is the
 * accepted appearance untouched. Every change is applied to the loaded scene in
 * memory only: no asset, texture or appearance profile file is modified.
 */
export const hyper3dRenderReviewAvailable = import.meta.env.DEV === true;

export type Hyper3dRenderReviewVariant = "a" | "b";
let variant: Hyper3dRenderReviewVariant = "a";
/** Set only by a DEV review page; exposes the loaded scene for inspection. */
let reviewPage = false;

export function setHyper3dRenderReviewVariant(next: Hyper3dRenderReviewVariant): void {
  if (!hyper3dRenderReviewAvailable) return;
  variant = next;
  reviewPage = true;
}

export function getHyper3dRenderReviewVariant(): Hyper3dRenderReviewVariant {
  return hyper3dRenderReviewAvailable ? variant : "a";
}

type Tunable = THREE.MeshStandardMaterial & Partial<THREE.MeshPhysicalMaterial>;

/**
 * Applied once after the accepted appearance. Returns what it changed so the
 * page can show it. Filled in from the measured material inspection below.
 */
export function applyHyper3dRenderReview(
  avatar: THREE.Object3D,
  hostScene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  lights: readonly THREE.Light[],
): string[] {
  if (!hyper3dRenderReviewAvailable) return [];
  if (reviewPage) (globalThis as { __hyper3dReviewScene?: unknown }).__hyper3dReviewScene = { avatar, hostScene, renderer, lights };
  if (variant !== "b") return [];
  const changed: string[] = [];
  avatar.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const raw of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      const material = raw as Tunable;
      if (!material || !("roughness" in material)) continue;
      const tweak = RENDER_B[mesh.name];
      if (!tweak) continue;
      tweak(material, mesh);
      changed.push(`${mesh.name}/${material.name}`);
    }
  });
  RENDER_B_LIGHTS(lights, renderer);
  return changed;
}

/**
 * Per-mesh experiment. Keys are the loaded mesh names for arfv2.glb.
 *
 * Measured A: eyes are ONE MeshPhysicalMaterial ("corneal") with clearcoat 1.0
 * and envMapIntensity 1.25 — the hard rectangular catchlight and grey sclera.
 * The face is MeshStandardMaterial, roughness 0.645, NO normal or roughness map,
 * so the whole face has one uniform plastic sheen.
 */
const RENDER_B: Record<string, (m: Tunable, mesh: THREE.Mesh) => void> = {
  Eyes: (m) => {
    m.clearcoat = 0.6;
    m.clearcoatRoughness = 0.12;
    m.envMapIntensity = 0.85;
    m.roughness = 0.3;
    m.needsUpdate = true;
  },
  blendshapes001: (m) => {
    m.roughness = 0.56;
    m.envMapIntensity = 0.85;
  },
  blendshapes001_1: (m) => {
    m.roughness = 0.56;
  },
};

/**
 * Lights. Measured A: ACES filmic at exposure 1.12, warm key 3.15 against a
 * 0.8 fill (≈4:1) and 0.15 ambient — orange, high-contrast skin. B: same ACES,
 * lower exposure, a less saturated key and a stronger fill (≈2.3:1).
 */
const RENDER_B_LIGHTS = (lights: readonly THREE.Light[], renderer: THREE.WebGLRenderer) => {
  // Tried and REJECTED: AgX tone mapping (exposure 1.25) — it desaturated the
  // skin to an ashen grey, a complexion change rather than a realism gain.
  // ACES is kept; only exposure and the key/fill balance move.
  renderer.toneMappingExposure = 1.04;
  const directional = lights.filter((l) => (l as THREE.DirectionalLight).isDirectionalLight);
  const [key, fill] = directional;
  if (key) {
    key.color.set("#fff4ea");
    key.intensity = 2.8;
  }
  if (fill) fill.intensity = 1.2;
  const ambient = lights.find((l) => (l as THREE.AmbientLight).isAmbientLight);
  if (ambient) ambient.intensity = 0.2;
};

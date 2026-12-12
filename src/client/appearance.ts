/**
 * Applies and reads ped appearance/clothing. Shapes map 1:1 onto natives (see shared/api.ts).
 */
import {
  CLOTHING_COMPONENT_IDS,
  FACE_FEATURE_COUNT,
  HEAD_OVERLAY_COUNT,
  PROP_IDS,
  type Appearance,
  type Clothing,
  type HeadBlend,
  type HeadOverlay,
} from '../shared/api';

/** Overlay colour type per overlay id: 1 = hair palette, 2 = makeup palette, 0 = not colourable. */
function overlayColorType(overlayId: number): number {
  if (overlayId === 1 || overlayId === 2 || overlayId === 10) return 1;
  if (overlayId === 5 || overlayId === 8) return 2;
  return 0;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function applyAppearance(ped: number, a: Appearance): void {
  const hb = a.headBlend;
  SetPedHeadBlendData(ped, hb.shapeFirst, hb.shapeSecond, 0, hb.skinFirst, hb.skinSecond, 0, hb.shapeMix, hb.skinMix, 0, false);

  a.faceFeatures.forEach((scale, i) => SetPedFaceFeature(ped, i, scale));

  a.headOverlays.forEach((o, i) => {
    SetPedHeadOverlay(ped, i, o.index, o.opacity);
    const colorType = overlayColorType(i);
    if (colorType !== 0) SetPedHeadOverlayColor(ped, i, colorType, o.color, o.secondColor);
  });

  SetPedComponentVariation(ped, 2, a.hair.style, a.hair.texture, 0);
  SetPedHairColor(ped, a.hair.color, a.hair.highlight);
  SetPedEyeColor(ped, a.eyeColor);
}

export function applyClothing(ped: number, c: Clothing): void {
  for (const { component, drawable, texture } of c.components) {
    SetPedComponentVariation(ped, component, drawable, texture, 0);
  }
  for (const { prop, drawable, texture } of c.props) {
    if (drawable < 0) ClearPedProp(ped, prop);
    else SetPedPropIndex(ped, prop, drawable, texture, true);
  }
}

/**
 * GET_PED_HEAD_BLEND_DATA writes a struct (6 ints + 3 floats + bool, 8-byte aligned),
 * which the generated JS binding can't express — read it through a raw buffer instead.
 */
function readHeadBlend(ped: number): HeadBlend {
  const buffer = new ArrayBuffer(80);
  Citizen.invokeNative('0x2746BD9D88C5C5D0', ped, new Float32Array(buffer));
  const ints = new Uint32Array(buffer);
  const floats = new Float32Array(buffer, 48);
  return {
    shapeFirst: ints[0],
    shapeSecond: ints[2],
    skinFirst: ints[6],
    skinSecond: ints[8],
    shapeMix: round3(floats[0]),
    skinMix: round3(floats[2]),
  };
}

function readHeadOverlay(ped: number, overlayId: number): HeadOverlay {
  const [found, value, , firstColor, secondColor, opacity] = GetPedHeadOverlayData(ped, overlayId);
  if (!found || value === 255) return { index: 255, opacity: 1, color: 0, secondColor: 0 };
  return { index: value, opacity: round3(opacity), color: firstColor, secondColor };
}

export function readAppearance(ped: number): Appearance {
  return {
    headBlend: readHeadBlend(ped),
    faceFeatures: Array.from({ length: FACE_FEATURE_COUNT }, (_, i) => round3(GetPedFaceFeature(ped, i))),
    headOverlays: Array.from({ length: HEAD_OVERLAY_COUNT }, (_, i) => readHeadOverlay(ped, i)),
    hair: {
      style: GetPedDrawableVariation(ped, 2),
      texture: GetPedTextureVariation(ped, 2),
      color: GetPedHairColor(ped),
      highlight: GetPedHairHighlightColor(ped),
    },
    eyeColor: GetPedEyeColor(ped),
  };
}

export function readClothing(ped: number): Clothing {
  return {
    components: CLOTHING_COMPONENT_IDS.map((component) => ({
      component,
      drawable: GetPedDrawableVariation(ped, component),
      texture: GetPedTextureVariation(ped, component),
    })),
    props: PROP_IDS.map((prop) => {
      const drawable = GetPedPropIndex(ped, prop);
      return { prop, drawable, texture: drawable < 0 ? 0 : Math.max(0, GetPedPropTextureIndex(ped, prop)) };
    }),
  };
}

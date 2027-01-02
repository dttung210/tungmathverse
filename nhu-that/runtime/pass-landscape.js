/**
 * STEM x MathVerse — Nhu That Plan 3: Landscape & Foliage Refinement Pass
 * - Campus & House Builder grass/lawn refinement: softens neon-saturated green into
 *   natural warm-olive afternoon grass matching the 16h30 golden sun (matte roughness,
 *   subtle organic blotch breakup, preserves existing grass textures).
 * - House Builder & Campus tree foliage refinement: removes shiny plastic glare
 *   (gloss <= 0.14, metalness = 0, clearCoat = 0), creates 5 subtle natural foliage
 *   material variants (+/-8% warm-olive / sunlit / deep-pine) assigned deterministically
 *   per tree on House Builder, and applies subtle organic yaw & scale variation (0.90-1.12x)
 *   on decorative non-collider background trees ONLY.
 * - Zero extra draw calls, zero network requests, respects ?nhuthatOff=1, idempotent,
 *   with 1 delayed soft re-apply at 2.5s for async-loaded trees/props.
 */

const REAPPLY_DELAY_MS = 2500;

// Strict token boundaries for short Vietnamese words ('co', 'cay', 'la', 'tan')
// so we never misclassify 'concrete', 'column', 'play', 'glass', 'lantern', 'plaza', etc.
const GRASS_NAME_PATTERN =
    /\b(grass|lawn|turf|meadow|terrain|co|tham_co|bai_co)\b|grass|lawn|turf|meadow|terrain|tham_co|bai_co|(?:^|[\s_-])co(?:$|[\s_-])/i;

const FOLIAGE_NAME_PATTERN =
    /\b(tree|trees|foliage|leaf|leaves|canopy|bush|bushes|shrub|hedge|crown|pine|oak|palm|cypress|cay|la|tan)\b|tree|foliage|canopy|leaf|leaves|bush|shrub|cay_|_cay|tan_la|la_cay/i;

const TRUNK_OR_WOOD_PATTERN =
    /\b(trunk|bark|stem|wood|bench|log|branch|than_cay|goc_cay|go|ghe)\b|trunk|bark|bench|than_cay|goc_cay/i;

const SKIP_ENTITY_PATTERN =
    /\b(avatar|doraemon|stem_bot|player|character|glass|window|kinh|lamp|pole|bollard|metal|steel|iron|grid|blueprint|wire|line|label|badge|sign|board|ui|hud|camera|light|collider|collision|trigger)\b/i;

const HOUSE_BUILDER_PROTECTED_PATTERN =
    /\b(house|wall|roof|floor|slab|lot|grid|build|part|room|door|window|stair|furniture|table|chair|bed|sofa|cabinet|player|avatar|collider|interact|gizmo|cursor|helper|camera|light)\b/i;

const NON_GRASS_SURFACE_PATTERN =
    /\b(road|path|plaza|concrete|paving|stone|tile|brick|asphalt|sidewalk|walkway|lot|slab|floor|san|gach|duong)\b/i;

const STRICT_GRASS_NAME_PATTERN =
    /\b(grass|lawn|turf|meadow|co|tham_co|bai_co)\b|grass|lawn|turf|meadow|tham_co|bai_co|(?:^|[\s_-])co(?:$|[\s_-])/i;

// Target natural warm-olive afternoon grass palette
const NATURAL_OLIVE_RGB = Object.freeze([0.36, 0.46, 0.24]);
const GRASS_WARM_MULT = Object.freeze([0.92, 0.84, 0.72]);
const GRASS_SOLID_MULT = Object.freeze([0.94, 0.86, 0.76]);
const GRASS_OLIVE_BLEND = 0.28;
const GRASS_TARGET_GLOSS = 0.12;

// 5 subtle natural foliage variants (+/-8% warm-olive / sunlit-green / deep-pine)
const FOLIAGE_VARIANTS = Object.freeze([
    Object.freeze({ name: 'sunlit-olive', mult: Object.freeze([1.06, 1.03, 0.90]), gloss: 0.12 }),
    Object.freeze({ name: 'natural-olive', mult: Object.freeze([0.97, 0.98, 0.92]), gloss: 0.11 }),
    Object.freeze({ name: 'deep-pine', mult: Object.freeze([0.91, 0.93, 0.88]), gloss: 0.13 }),
    Object.freeze({ name: 'golden-tip', mult: Object.freeze([1.08, 1.01, 0.86]), gloss: 0.12 }),
    Object.freeze({ name: 'soft-sage', mult: Object.freeze([0.94, 1.02, 0.95]), gloss: 0.10 }),
]);

const FOLIAGE_TARGET_GLOSS = 0.12;

const foliageVariantPools = new WeakMap();
let sharedBlotchTexture = null;
let blotchTextureAttempted = false;
let reapplyTimerId = null;

let landscapeStats = {
    applied: false,
    page: null,
    reapplyCount: 0,
    grassMaterialsModified: 0,
    foliageMaterialsModified: 0,
    foliageVariantsCreated: 0,
    foliageMeshesAssigned: 0,
    treesVaried: 0,
    blotchTextureCreated: false,
    timestamp: null,
};

function isNhuThatDisabled() {
    try {
        return new URLSearchParams(window.location.search).get('nhuthatOff') === '1';
    } catch {
        return false;
    }
}

function detectPage(opts) {
    if (opts && (opts.page === 'campus' || opts.page === 'house-builder')) {
        return opts.page;
    }
    if (window.__HOUSE_BUILDER__ || document.getElementById('hb-canvas')) {
        return 'house-builder';
    }
    return 'campus';
}

function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function makeColorLike(existing, r, g, b, a = 1) {
    const cr = clamp01(r);
    const cg = clamp01(g);
    const cb = clamp01(b);
    if (existing && typeof existing.constructor === 'function' && existing.constructor !== Object) {
        try {
            return new existing.constructor(cr, cg, cb, a);
        } catch {
            // Fall through
        }
    }
    if (existing && typeof existing.set === 'function') {
        existing.set(cr, cg, cb, a);
        return existing;
    }
    return { r: cr, g: cg, b: cb, a };
}

function getEntityHierarchyNames(entity, maxDepth = 3) {
    const names = [];
    let cur = entity;
    let depth = 0;
    while (cur && depth < maxDepth) {
        if (cur.name) names.push(cur.name);
        cur = cur.parent;
        depth += 1;
    }
    return names.join(' ');
}

function isEmissiveOrUiMaterial(mat) {
    if (!mat) return true;
    const em = mat.emissive;
    if (em) {
        const emIntensity = typeof mat.emissiveIntensity === 'number' ? mat.emissiveIntensity : 1;
        const emLum = ((em.r || 0) + (em.g || 0) + (em.b || 0)) * emIntensity;
        if (emLum > 0.45) return true;
    }
    if (mat.emissiveMap) return true;
    return false;
}

function isNeonGreenColor(diff) {
    if (!diff) return false;
    const r = Number(diff.r ?? 0);
    const g = Number(diff.g ?? 0);
    const b = Number(diff.b ?? 0);
    return g > 0.45 && g > r * 1.25 && g > b * 1.35;
}

function isGreenColor(diff) {
    if (!diff) return false;
    const r = Number(diff.r ?? 0);
    const g = Number(diff.g ?? 0);
    const b = Number(diff.b ?? 0);
    return g > 0.28 && g > r * 1.15 && g > b * 1.15;
}

function isFlatGroundMeshInstance(mi) {
    try {
        const aabb = mi && mi.aabb;
        if (!aabb || !aabb.halfExtents || !aabb.center) return false;
        const he = aabb.halfExtents;
        const center = aabb.center;
        const horiz = Math.max(Math.abs(he.x || 0), Math.abs(he.z || 0));
        const vert = Math.abs(he.y || 0);
        if (horiz >= 2.0 && vert <= 0.65 && Math.abs(center.y || 0) <= 1.2) {
            return true;
        }
        if (horiz >= 4.0 && vert > 0 && horiz / vert >= 5.0 && (center.y || 0) <= 1.5) {
            return true;
        }
    } catch {
        // Ignore AABB read issues
    }
    return false;
}

function isElevatedCrownMeshInstance(mi) {
    try {
        const aabb = mi && mi.aabb;
        if (!aabb || !aabb.halfExtents || !aabb.center) return false;
        const he = aabb.halfExtents;
        const center = aabb.center;
        const hx = Math.abs(he.x || 0);
        const hy = Math.abs(he.y || 0);
        const hz = Math.abs(he.z || 0);
        const maxDim = Math.max(hx, hy, hz);
        // Elevated volumetric crown/sphere (not flat ground, not giant terrain/building)
        if ((center.y || 0) >= 0.85 && hy >= 0.32 && hx >= 0.3 && hz >= 0.3 && maxDim <= 10.0) {
            const flatness = Math.max(hx, hz) / Math.max(hy, 0.01);
            if (flatness <= 3.2) {
                return true;
            }
        }
    } catch {
        // Ignore AABB read issues
    }
    return false;
}

function setMattePbr(mat, targetGloss) {
    if (!mat) return;
    const clampedGloss = Math.max(0.06, Math.min(0.14, targetGloss));
    if (mat.glossInvert === true) {
        mat.gloss = 1 - clampedGloss;
    } else {
        mat.gloss = clampedGloss;
    }
    if ('metalness' in mat) {
        mat.metalness = 0;
    }
    if ('clearCoat' in mat) {
        mat.clearCoat = 0;
    }
    if ('clearCoatGloss' in mat) {
        mat.clearCoatGloss = 0;
    }
}

function findTextureConstructor(app) {
    if (window.pc && typeof window.pc.Texture === 'function') {
        return window.pc.Texture;
    }
    try {
        if (app && app.root && typeof app.root.findComponents === 'function') {
            const comps = [
                ...(app.root.findComponents('render') || []),
                ...(app.root.findComponents('model') || []),
            ];
            for (const comp of comps) {
                for (const mi of comp.meshInstances || []) {
                    const mat = mi && mi.material;
                    if (!mat) continue;
                    const tex =
                        mat.diffuseMap ||
                        mat.normalMap ||
                        mat.glossMap ||
                        mat.aoMap ||
                        mat.emissiveMap;
                    if (tex && typeof tex.constructor === 'function') {
                        return tex.constructor;
                    }
                }
            }
        }
    } catch {
        // Ignore
    }
    return null;
}

function hash2D(ix, iy, seed) {
    let n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
    n = (n ^ (n >>> 13)) * 1274126177;
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function tileableValueNoise(x, y, period, seed) {
    const gx = x * period;
    const gy = y * period;
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);

    const ix0 = ((x0 % period) + period) % period;
    const iy0 = ((y0 % period) + period) % period;
    const ix1 = (ix0 + 1) % period;
    const iy1 = (iy0 + 1) % period;

    const v00 = hash2D(ix0, iy0, seed);
    const v10 = hash2D(ix1, iy0, seed);
    const v01 = hash2D(ix0, iy1, seed);
    const v11 = hash2D(ix1, iy1, seed);

    const a = v00 + (v10 - v00) * ux;
    const b = v01 + (v11 - v01) * ux;
    return a + (b - a) * uy;
}

function getOrCreateGrassBlotchTexture(app) {
    if (sharedBlotchTexture) return sharedBlotchTexture;
    if (blotchTextureAttempted) return null;
    blotchTextureAttempted = true;

    const device = app && app.graphicsDevice;
    const TextureCtor = findTextureConstructor(app);
    if (!device || !TextureCtor || typeof document === 'undefined') {
        return null;
    }

    try {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;

        const imgData = ctx.createImageData(size, size);
        const data = imgData.data;

        for (let y = 0; y < size; y += 1) {
            const ny = y / size;
            for (let x = 0; x < size; x += 1) {
                const nx = x / size;
                // 2-layer large organic blotch + medium variation
                const coarse = tileableValueNoise(nx, ny, 4, 17);
                const medium = tileableValueNoise(nx, ny, 12, 53);
                const n = coarse * 0.68 + medium * 0.32;
                // Map into [0.65 .. 1.0] so glossMap subtly modulates matte grass without wet spots
                const val = Math.round((0.65 + n * 0.35) * 255);
                const idx = (y * size + x) * 4;
                data[idx] = val;
                data[idx + 1] = val;
                data[idx + 2] = val;
                data[idx + 3] = 255;
            }
        }
        ctx.putImageData(imgData, 0, 0);

        const ADDRESS_REPEAT = window.pc?.ADDRESS_REPEAT ?? 0;
        const FILTER_LINEAR = window.pc?.FILTER_LINEAR ?? 1;
        const FILTER_LINEAR_MIPMAP_LINEAR = window.pc?.FILTER_LINEAR_MIPMAP_LINEAR ?? 5;

        const tex = new TextureCtor(device, {
            width: size,
            height: size,
            mipmaps: true,
            addressU: ADDRESS_REPEAT,
            addressV: ADDRESS_REPEAT,
            minFilter: FILTER_LINEAR_MIPMAP_LINEAR,
            magFilter: FILTER_LINEAR,
        });
        tex.name = 'nhuthat-grass-blotch';
        tex.setSource(canvas);

        sharedBlotchTexture = tex;
        landscapeStats.blotchTextureCreated = true;
        return tex;
    } catch {
        return null;
    }
}

function refineGrassMaterial(mat, app) {
    if (!mat || mat._nhuthatLandscapeDone) return false;

    const diff = mat.diffuse;
    if (diff) {
        const r = Number(diff.r ?? 1);
        const g = Number(diff.g ?? 1);
        const b = Number(diff.b ?? 1);

        if (mat.diffuseMap) {
            // Preserve existing grass texture; gently warm/olive-tint diffuse multiplier
            const isNearWhite = r > 0.82 && g > 0.82 && b > 0.82;
            if (isNearWhite || isNeonGreenColor(diff)) {
                mat.diffuse = makeColorLike(
                    diff,
                    r * GRASS_WARM_MULT[0],
                    g * GRASS_WARM_MULT[1],
                    b * GRASS_WARM_MULT[2],
                    diff.a ?? 1
                );
            } else {
                // Blend subtly toward natural olive
                const nr = r * (1 - 0.18) + NATURAL_OLIVE_RGB[0] * 0.18;
                const ng = g * (1 - 0.18) + NATURAL_OLIVE_RGB[1] * 0.18;
                const nb = b * (1 - 0.18) + NATURAL_OLIVE_RGB[2] * 0.18;
                mat.diffuse = makeColorLike(diff, nr, ng, nb, diff.a ?? 1);
            }
        } else {
            // Solid-color lawn: blend 28% toward warm olive + soft warm-afternoon attenuation
            const br = r * (1 - GRASS_OLIVE_BLEND) + NATURAL_OLIVE_RGB[0] * GRASS_OLIVE_BLEND;
            const bg = g * (1 - GRASS_OLIVE_BLEND) + NATURAL_OLIVE_RGB[1] * GRASS_OLIVE_BLEND;
            const bb = b * (1 - GRASS_OLIVE_BLEND) + NATURAL_OLIVE_RGB[2] * GRASS_OLIVE_BLEND;
            mat.diffuse = makeColorLike(
                diff,
                br * GRASS_SOLID_MULT[0],
                bg * GRASS_SOLID_MULT[1],
                bb * GRASS_SOLID_MULT[2],
                diff.a ?? 1
            );
        }
    }

    // Matte afternoon grass (gloss 0.10-0.14, metalness 0, clearCoat 0)
    const hasBlotchCandidate = !mat.glossMap && mat.glossInvert !== true;
    setMattePbr(mat, hasBlotchCandidate ? 0.14 : GRASS_TARGET_GLOSS);

    if (hasBlotchCandidate) {
        const blotchTex = getOrCreateGrassBlotchTexture(app);
        if (blotchTex) {
            mat.glossMap = blotchTex;
            if (mat.glossMapTiling && typeof mat.glossMapTiling.set === 'function') {
                mat.glossMapTiling.set(2, 2);
            }
        }
    }

    mat._nhuthatLandscapeDone = true;
    mat._nhuthatLandscapeRole = 'grass';
    if (typeof mat.update === 'function') {
        mat.update();
    }
    return true;
}

function computeSoftenedFoliageBaseRgb(diff, hasDiffuseMap) {
    const r = Number(diff?.r ?? 0.35);
    const g = Number(diff?.g ?? 0.55);
    const b = Number(diff?.b ?? 0.25);

    if (hasDiffuseMap) {
        if (r > 0.85 && g > 0.85 && b > 0.85) {
            return [0.95, 0.92, 0.84];
        }
        return [r * 0.96, g * 0.93, b * 0.88];
    }

    if (isNeonGreenColor(diff)) {
        // Tone down plastic neon green toward natural afternoon foliage
        const br = r * 0.78 + NATURAL_OLIVE_RGB[0] * 0.22;
        const bg = g * 0.78 + NATURAL_OLIVE_RGB[1] * 0.22;
        const bb = b * 0.78 + NATURAL_OLIVE_RGB[2] * 0.22;
        return [br * 0.96, bg * 0.91, bb * 0.84];
    }

    return [r, g, b];
}

function refineFoliageBaseMaterial(mat) {
    if (!mat || mat._nhuthatLandscapeDone) return false;

    if (mat.diffuse) {
        const baseRgb = computeSoftenedFoliageBaseRgb(mat.diffuse, Boolean(mat.diffuseMap));
        mat.diffuse = makeColorLike(mat.diffuse, baseRgb[0], baseRgb[1], baseRgb[2], mat.diffuse.a ?? 1);
    }

    setMattePbr(mat, FOLIAGE_TARGET_GLOSS);
    mat._nhuthatLandscapeDone = true;
    mat._nhuthatLandscapeRole = 'foliage';
    if (typeof mat.update === 'function') {
        mat.update();
    }
    return true;
}

function getOrCreateFoliageVariantPool(baseMat) {
    if (!baseMat) return null;
    if (foliageVariantPools.has(baseMat)) {
        return foliageVariantPools.get(baseMat);
    }
    if (typeof baseMat.clone !== 'function') {
        return null;
    }

    // Ensure base material itself is softened first so variants inherit matte foliage base
    if (refineFoliageBaseMaterial(baseMat)) {
        landscapeStats.foliageMaterialsModified += 1;
    }

    const baseDiff = baseMat.diffuse;
    const baseR = Number(baseDiff?.r ?? 0.35);
    const baseG = Number(baseDiff?.g ?? 0.50);
    const baseB = Number(baseDiff?.b ?? 0.24);
    const baseA = baseDiff?.a ?? 1;

    const pool = [];
    for (let i = 0; i < FOLIAGE_VARIANTS.length; i += 1) {
        const preset = FOLIAGE_VARIANTS[i];
        try {
            const variant = baseMat.clone();
            variant.name = `${baseMat.name || 'foliage'}_${preset.name}`;
            if (variant.diffuse) {
                variant.diffuse = makeColorLike(
                    variant.diffuse,
                    baseR * preset.mult[0],
                    baseG * preset.mult[1],
                    baseB * preset.mult[2],
                    baseA
                );
            }
            setMattePbr(variant, preset.gloss);
            variant._nhuthatLandscapeDone = true;
            variant._nhuthatLandscapeVariant = true;
            variant._nhuthatLandscapeRole = 'foliage-variant';
            if (typeof variant.update === 'function') {
                variant.update();
            }
            pool.push(variant);
            landscapeStats.foliageVariantsCreated += 1;
        } catch {
            // Fall back cleanly if clone fails on a custom shader material
        }
    }

    if (!pool.length) return null;
    foliageVariantPools.set(baseMat, pool);
    return pool;
}

function deterministicTreeHash(entity) {
    let str = (entity && entity.name) || '';
    try {
        if (entity && typeof entity.getPosition === 'function') {
            const p = entity.getPosition();
            if (p) {
                str += `|${Math.round((p.x || 0) * 10)},${Math.round((p.y || 0) * 10)},${Math.round((p.z || 0) * 10)}`;
            }
        }
    } catch {
        // Ignore
    }
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function hasColliderOrGameplayComponent(entity) {
    if (!entity) return true;
    // Check entity and immediate parent/children for physics/gameplay components
    const checkOne = (ent) => {
        if (!ent) return false;
        if (ent.collision || ent.rigidbody || ent.script || ent.anim || ent.animation) return true;
        if (typeof ent.findComponent === 'function') {
            try {
                if (ent.findComponent('collision') || ent.findComponent('rigidbody')) return true;
            } catch {
                // Ignore
            }
        }
        return false;
    };

    if (checkOne(entity)) return true;
    if (entity.parent && checkOne(entity.parent)) return true;
    return false;
}

function applyOrganicTreeTransformVariation(entity, hash) {
    if (!entity || entity._nhuthatTreeVarDone) return false;

    const hierarchyNames = getEntityHierarchyNames(entity, 3);
    if (HOUSE_BUILDER_PROTECTED_PATTERN.test(hierarchyNames)) return false;
    if (hasColliderOrGameplayComponent(entity)) return false;

    // Pick target transform node: either a small single-tree parent container or the foliage entity itself
    let target = entity;
    const parent = entity.parent;
    if (
        parent &&
        !parent._nhuthatTreeVarDone &&
        parent.name &&
        FOLIAGE_NAME_PATTERN.test(parent.name) &&
        !HOUSE_BUILDER_PROTECTED_PATTERN.test(parent.name) &&
        !hasColliderOrGameplayComponent(parent) &&
        Array.isArray(parent.children) &&
        parent.children.length > 0 &&
        parent.children.length <= 6
    ) {
        target = parent;
    }

    if (target._nhuthatTreeVarDone) return false;

    try {
        if (typeof target.getLocalScale !== 'function' || typeof target.setLocalScale !== 'function') {
            return false;
        }
        const origScale = target.getLocalScale();
        if (!origScale) return false;

        // Deterministic pseudo-randoms in [0, 1]
        const u1 = ((hash & 0xffff) / 0xffff);
        const u2 = (((hash >>> 16) & 0xffff) / 0xffff);
        const u3 = (((Math.imul(hash, 2654435761) >>> 0) & 0xffff) / 0xffff);

        // Scale variation strictly within 0.90 .. 1.12
        const baseScale = 0.92 + u1 * 0.18; // 0.92 .. 1.10
        const sx = Math.max(0.90, Math.min(1.12, baseScale * (0.96 + u2 * 0.08)));
        const sy = Math.max(0.90, Math.min(1.12, baseScale * (0.95 + u3 * 0.10)));
        const sz = Math.max(0.90, Math.min(1.12, baseScale * (0.96 + (1 - u2) * 0.08)));

        target.setLocalScale(origScale.x * sx, origScale.y * sy, origScale.z * sz);

        // Organic Y rotation (yaw) while preserving X/Z tilt
        if (typeof target.getLocalEulerAngles === 'function' && typeof target.setLocalEulerAngles === 'function') {
            const euler = target.getLocalEulerAngles();
            if (euler) {
                const yawOffset = u3 * 360;
                target.setLocalEulerAngles(euler.x, (euler.y || 0) + yawOffset, euler.z);
            }
        }

        target._nhuthatTreeVarDone = true;
        entity._nhuthatTreeVarDone = true;
        return true;
    } catch {
        return false;
    }
}

function classifyMeshTarget(entity, mi, mat) {
    if (!entity || !mat) return null;
    if (isEmissiveOrUiMaterial(mat)) return null;

    const hierarchyNames = getEntityHierarchyNames(entity, 3);
    const matName = mat.name || '';
    const combinedNames = `${hierarchyNames} ${matName}`;

    if (SKIP_ENTITY_PATTERN.test(combinedNames)) return null;

    const isGrassByName = GRASS_NAME_PATTERN.test(combinedNames);
    const isFoliageByName = FOLIAGE_NAME_PATTERN.test(combinedNames);
    const isTrunkByName = TRUNK_OR_WOOD_PATTERN.test(combinedNames);

    // Exclude brown tree trunks/wood benches from green foliage pass
    if (isTrunkByName && !isGreenColor(mat.diffuse)) {
        return null;
    }

    const isFlatGround = isFlatGroundMeshInstance(mi);
    const isNeonGreen = isNeonGreenColor(mat.diffuse);

    // 1. Grass / Lawn check (by name, or bright saturated green flat ground)
    if (isGrassByName && !isFoliageByName && !NON_GRASS_SURFACE_PATTERN.test(combinedNames)) {
        // If matched only via generic 'terrain', require green diffuse or a texture so grey/white slabs stay untouched
        if (STRICT_GRASS_NAME_PATTERN.test(combinedNames) || isGreenColor(mat.diffuse) || Boolean(mat.diffuseMap)) {
            return 'grass';
        }
    }
    if (isFlatGround && isNeonGreen && !isFoliageByName && !NON_GRASS_SURFACE_PATTERN.test(combinedNames)) {
        return 'grass';
    }

    // 2. Tree Foliage check (by name, or elevated green sphere/crown)
    if (isFoliageByName) {
        // If transparent decal/UI leaf, skip; otherwise refine foliage
        if (mat.blendType && mat.blendType !== 0 && !mat.diffuseMap) {
            return null;
        }
        return 'foliage';
    }

    if (isGreenColor(mat.diffuse) && isElevatedCrownMeshInstance(mi)) {
        // Skip transparent objects when matching by geometry/color heuristic alone
        if (mat.blendType && mat.blendType !== 0) return null;
        return 'foliage';
    }

    return null;
}

function applyLandscapeOnce(app, opts = {}) {
    if (!app || !app.root || typeof app.root.findComponents !== 'function') {
        return { applied: false, reason: 'no-playcanvas-app' };
    }

    const page = detectPage(opts);
    const comps = [
        ...(app.root.findComponents('render') || []),
        ...(app.root.findComponents('model') || []),
    ];

    for (const comp of comps) {
        if (!comp || !comp.entity) continue;
        const entity = comp.entity;
        const meshInstances = comp.meshInstances || [];

        for (const mi of meshInstances) {
            const mat = mi && mi.material;
            if (!mat) continue;

            // Already assigned one of our cloned foliage variants
            if (mat._nhuthatLandscapeVariant) {
                if (page === 'house-builder' && !entity._nhuthatTreeVarDone) {
                    const hash = deterministicTreeHash(entity);
                    if (applyOrganicTreeTransformVariation(entity, hash)) {
                        landscapeStats.treesVaried += 1;
                    }
                }
                continue;
            }

            const role = classifyMeshTarget(entity, mi, mat);
            if (!role) continue;

            if (role === 'grass') {
                if (refineGrassMaterial(mat, app)) {
                    landscapeStats.grassMaterialsModified += 1;
                }
                continue;
            }

            if (role === 'foliage') {
                const hash = deterministicTreeHash(entity);

                if (page === 'house-builder') {
                    // Use 5 cloned matte natural foliage variants (0 extra draw calls)
                    const pool = getOrCreateFoliageVariantPool(mat);
                    if (pool && pool.length) {
                        const variantIdx = hash % pool.length;
                        mi.material = pool[variantIdx];
                        landscapeStats.foliageMeshesAssigned += 1;
                    } else if (refineFoliageBaseMaterial(mat)) {
                        landscapeStats.foliageMaterialsModified += 1;
                    }

                    // Organic yaw & scale variation (0.90-1.12x) on decorative non-collider background trees ONLY
                    if (!entity._nhuthatTreeVarDone && applyOrganicTreeTransformVariation(entity, hash)) {
                        landscapeStats.treesVaried += 1;
                    }
                } else {
                    // Campus: matte foliage + soften neon plastic glare
                    if (refineFoliageBaseMaterial(mat)) {
                        landscapeStats.foliageMaterialsModified += 1;
                    }
                }
            }
        }
    }

    landscapeStats = {
        ...landscapeStats,
        applied: true,
        page,
        reapplyCount: (landscapeStats.reapplyCount || 0) + 1,
        timestamp: new Date().toISOString(),
    };

    return getLandscapeStats();
}

export function clearLandscapeTimers() {
    if (reapplyTimerId !== null) {
        clearTimeout(reapplyTimerId);
        reapplyTimerId = null;
    }
}

export function getLandscapeStats() {
    return { ...landscapeStats };
}

export function applyLandscapePass(app, opts = {}) {
    if (isNhuThatDisabled()) {
        return { applied: false, skipped: true, reason: 'nhuthatOff=1' };
    }
    if (!app) {
        return { applied: false, reason: 'no-playcanvas-app' };
    }

    const result = applyLandscapeOnce(app, opts);

    // Schedule 1 soft re-apply at 2.5s for async-loaded trees/props
    if (opts.scheduleReapply !== false) {
        clearLandscapeTimers();
        reapplyTimerId = setTimeout(() => {
            reapplyTimerId = null;
            if (isNhuThatDisabled()) return;
            try {
                applyLandscapeOnce(app, { ...opts, scheduleReapply: false });
            } catch (err) {
                console.warn('[nhu-that/pass-landscape] Delayed re-apply skipped:', err);
            }
        }, REAPPLY_DELAY_MS);
    }

    return result;
}

export default applyLandscapePass;

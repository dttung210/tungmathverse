/**
 * STEM x MathVerse — Nhu That Plan 2: Golden-Afternoon Lighting Pass
 * Prompts 1, 2, 3, 4, 8, 9:
 * - Anti-overexposure (no clipped whites on Campus plaza & House Builder lot)
 * - 1 Golden-Afternoon Cross-Sun (~4200K warm sun vs ~8000K cool sky shadow)
 * - HDRI skybox yaw alignment to sun azimuth
 * - Subtle warm-afternoon aerial perspective FogExp2
 * - Idempotent delayed re-apply (1.5s & 4s) without fighting user toggles
 */

const REAPPLY_DELAYS_MS = [1500, 4000];

const LIGHTING_PRESETS = Object.freeze({
    campus: Object.freeze({
        exposure: 0.84,
        skyboxIntensity: 0.75,
        sunEuler: Object.freeze([23, 128, 0]),
        sunColor: Object.freeze([1.0, 0.87, 0.7]),
        sunIntensity: 1.35,
        shadowResolution: 2048,
        shadowBias: 0.22,
        normalOffsetBias: 0.045,
        shadowDistance: 64,
        fillAttenuation: 0.22,
        ambientColor: Object.freeze([0.26, 0.34, 0.46]),
        skyboxYawDeg: 128,
        fogColor: Object.freeze([0.76, 0.83, 0.9]),
        fogDensity: 0.0042,
    }),
    'house-builder': Object.freeze({
        exposure: 0.8,
        skyboxIntensity: 0.75,
        sunEuler: Object.freeze([23, 128, 0]),
        sunColor: Object.freeze([1.0, 0.87, 0.7]),
        sunIntensity: 1.2,
        shadowResolution: 2048,
        shadowBias: 0.22,
        normalOffsetBias: 0.045,
        shadowDistance: 64,
        fillAttenuation: 0.22,
        ambientColor: Object.freeze([0.26, 0.34, 0.46]),
        skyboxYawDeg: 128,
        fogColor: Object.freeze([0.76, 0.83, 0.9]),
        fogDensity: 0.0032,
        lotClampColor: Object.freeze([0.86, 0.85, 0.82]),
        lotTexturedTint: Object.freeze([0.88, 0.87, 0.84]),
    }),
});

const GROUND_LOT_PATTERN = /ground|lot|floor|slab|plaza|base|plane|terrain|khu|grid|platform|yard|site/i;

const adjustedMaterials = new WeakSet();
let scheduledTimers = [];
let lastLightingState = {
    applied: false,
    page: null,
    reapplyCount: 0,
    exposure: null,
    skyboxIntensity: null,
    primaryLightName: null,
    attenuatedLightsCount: 0,
    clampedMaterialsCount: 0,
    fogDensity: null,
    skyboxYawDeg: null,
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

function makeColorLike(existing, r, g, b, a = 1) {
    if (existing && typeof existing.constructor === 'function' && existing.constructor !== Object) {
        try {
            return new existing.constructor(r, g, b, a);
        } catch {
            // Fall through
        }
    }
    if (existing && typeof existing.set === 'function') {
        existing.set(r, g, b, a);
        return existing;
    }
    return { r, g, b, a };
}

function setColorProperty(target, prop, rgb) {
    if (!target) return false;
    const [r, g, b] = rgb;
    try {
        const current = target[prop];
        if (current && typeof current.constructor === 'function' && current.constructor !== Object) {
            target[prop] = new current.constructor(r, g, b, current.a ?? 1);
            return true;
        }
        if (current && typeof current.set === 'function') {
            current.set(r, g, b, current.a ?? 1);
            target[prop] = current;
            return true;
        }
        target[prop] = { r, g, b, a: 1 };
        return true;
    } catch {
        return false;
    }
}

function applySkyboxYaw(scene, yawDeg) {
    if (!scene || !scene.skyboxRotation) return false;
    try {
        const current = scene.skyboxRotation;
        if (typeof current.constructor === 'function' && current.constructor !== Object) {
            const q = new current.constructor();
            if (typeof q.setFromEulerAngles === 'function') {
                q.setFromEulerAngles(0, yawDeg, 0);
                scene.skyboxRotation = q;
                return true;
            }
        }
        if (typeof current.setFromEulerAngles === 'function') {
            current.setFromEulerAngles(0, yawDeg, 0);
            scene.skyboxRotation = current;
            return true;
        }
    } catch {
        // Ignore if skyboxRotation unsupported
    }
    return false;
}

function applyAerialFog(scene, fogRgb, fogDensity) {
    if (!scene) return false;
    try {
        // PlayCanvas v2 uses FogParams object on scene.fog ({ type, color, density })
        if (scene.fog && typeof scene.fog === 'object') {
            scene.fog.type = 'exp2';
            scene.fog.density = fogDensity;
            setColorProperty(scene.fog, 'color', fogRgb);
            return true;
        }
        // PlayCanvas v1 fallback
        scene.fog = 'exp2';
        scene.fogDensity = fogDensity;
        setColorProperty(scene, 'fogColor', fogRgb);
        return true;
    } catch {
        return false;
    }
}

function pickPrimaryDirectionalLight(lights) {
    const directionals = lights.filter((l) => l && l.type === 'directional');
    if (!directionals.length) return null;

    // Prefer already-tagged primary light for strict idempotency
    const tagged = directionals.find((l) => l.__nhuthatPrimarySun === true);
    if (tagged) return tagged;

    // Otherwise score by shadow-casting, naming, and intensity
    let best = directionals[0];
    let bestScore = -Infinity;
    for (const light of directionals) {
        let score = 0;
        if (light.castShadows) score += 100;
        const name = (light.entity && light.entity.name) || '';
        if (/sun|main|key|primary/i.test(name)) score += 50;
        if (/fill|rim|bounce|back/i.test(name)) score -= 40;
        score += Number(light.intensity || 0) * 10;
        if (score > bestScore) {
            bestScore = score;
            best = light;
        }
    }
    best.__nhuthatPrimarySun = true;
    return best;
}

function isGroundOrLotEntity(entity, comp) {
    if (!entity) return false;
    const name = entity.name || '';
    const parentName = entity.parent ? entity.parent.name || '' : '';
    if (GROUND_LOT_PATTERN.test(name) || GROUND_LOT_PATTERN.test(parentName)) {
        return true;
    }
    // Also detect flat wide ground planes near Y=0
    try {
        const mis = comp && comp.meshInstances;
        if (mis && mis.length) {
            for (const mi of mis) {
                const aabb = mi && mi.aabb;
                if (!aabb || !aabb.halfExtents || !aabb.center) continue;
                const he = aabb.halfExtents;
                const center = aabb.center;
                if (he.y <= 0.35 && Math.max(he.x, he.z) >= 6 && Math.abs(center.y) <= 0.5) {
                    return true;
                }
            }
        }
    } catch {
        // Ignore AABB read errors
    }
    return false;
}

function clampHouseBuilderLotMaterials(app, preset) {
    if (!app || !app.root || typeof app.root.findComponents !== 'function') return 0;

    const comps = [
        ...(app.root.findComponents('render') || []),
        ...(app.root.findComponents('model') || []),
    ];

    let clamped = 0;
    for (const comp of comps) {
        if (!comp || !comp.entity) continue;
        const isGround = isGroundOrLotEntity(comp.entity, comp);
        const meshInstances = comp.meshInstances || [];

        for (const mi of meshInstances) {
            const mat = mi && mi.material;
            if (!mat || adjustedMaterials.has(mat)) continue;

            const diff = mat.diffuse;
            if (!diff) continue;

            const r = Number(diff.r ?? 0);
            const g = Number(diff.g ?? 0);
            const b = Number(diff.b ?? 0);
            const isOverlyBrightWhite = r > 0.93 && g > 0.93 && b > 0.93;

            if (!isOverlyBrightWhite) continue;

            // Leave transparent/emissive line overlays untouched
            if (mat.blendType && mat.blendType !== 0 && !isGround) continue;

            // On ground/lot meshes: clamp both untextured white lots and white-multiplied grid textures
            // so pure white becomes warm cream while blue grid lines stay 100% crisp.
            if (isGround) {
                const targetRgb = mat.diffuseMap ? preset.lotTexturedTint : preset.lotClampColor;
                mat.diffuse = makeColorLike(diff, targetRgb[0], targetRgb[1], targetRgb[2], diff.a ?? 1);
                if (typeof mat.update === 'function') {
                    mat.update();
                }
                adjustedMaterials.add(mat);
                clamped += 1;
            }
        }
    }
    return clamped;
}

function applyLightingOnce(app, opts = {}) {
    if (!app || !app.scene) {
        return { applied: false, reason: 'no-playcanvas-app' };
    }

    const page = detectPage(opts);
    const preset = LIGHTING_PRESETS[page] || LIGHTING_PRESETS.campus;
    const scene = app.scene;

    // 1. Prompt 2: Anti-overexposure (exposure & skyboxIntensity)
    const targetExposure = typeof opts.exposure === 'number' ? opts.exposure : preset.exposure;
    const targetSkyboxIntensity =
        typeof opts.skyboxIntensity === 'number' ? opts.skyboxIntensity : preset.skyboxIntensity;

    scene.exposure = targetExposure;
    scene.skyboxIntensity = targetSkyboxIntensity;

    // 2. Prompt 1, 4, 8: Golden-Afternoon Cross-Sun + Cool Sky Ambient
    setColorProperty(scene, 'ambientLight', preset.ambientColor);

    let primaryLightName = null;
    let attenuatedLightsCount = 0;

    if (app.root && typeof app.root.findComponents === 'function') {
        const lights = app.root.findComponents('light') || [];
        const primary = pickPrimaryDirectionalLight(lights);

        if (primary) {
            primaryLightName = (primary.entity && primary.entity.name) || 'directional-sun';

            if (primary.entity && typeof primary.entity.setEulerAngles === 'function') {
                primary.entity.setEulerAngles(preset.sunEuler[0], preset.sunEuler[1], preset.sunEuler[2]);
            }

            setColorProperty(primary, 'color', preset.sunColor);
            primary.intensity =
                typeof opts.sunIntensity === 'number' ? opts.sunIntensity : preset.sunIntensity;
            primary.castShadows = true;

            // Respect explicit quality-driven shadow resolution & distance if provided
            const quality = opts.quality || window.__NHU_THAT__?._currentQuality || null;
            let shadowRes = preset.shadowResolution;
            let shadowDist = preset.shadowDistance;
            if (quality === 'nhe' || quality === 'low') {
                shadowRes = 1024;
                shadowDist = 42;
            } else if (quality === 'vua' || quality === 'balanced') {
                shadowRes = 1536;
                shadowDist = 56;
            }
            if (typeof opts.shadowResolution === 'number') {
                shadowRes = opts.shadowResolution;
            }
            if (typeof opts.shadowDistance === 'number') {
                shadowDist = opts.shadowDistance;
            }

            primary.shadowResolution = shadowRes;
            primary.shadowBias = preset.shadowBias;
            primary.normalOffsetBias = preset.normalOffsetBias;
            primary.shadowDistance = shadowDist;
        }

        // Attenuate redundant flat fill directional/omni lights (idempotently)
        for (const light of lights) {
            if (!light || light === primary) continue;
            if (light.type !== 'directional' && light.type !== 'omni') continue;

            if (typeof light.__nhuthatOrigIntensity !== 'number') {
                light.__nhuthatOrigIntensity = Number(light.intensity ?? 1);
            }
            light.intensity = Math.round(light.__nhuthatOrigIntensity * preset.fillAttenuation * 1000) / 1000;
            attenuatedLightsCount += 1;
        }
    }

    // 3. Prompt 3: Align HDRI skybox yaw with cross-sun azimuth
    applySkyboxYaw(scene, preset.skyboxYawDeg);

    // 4. Prompt 9: Warm-afternoon aerial perspective FogExp2
    applyAerialFog(scene, preset.fogColor, preset.fogDensity);

    // 5. House Builder anti-overexposure lot material clamp
    let clampedMaterialsCount = lastLightingState.clampedMaterialsCount || 0;
    if (page === 'house-builder') {
        clampedMaterialsCount += clampHouseBuilderLotMaterials(app, preset);
    }

    lastLightingState = {
        applied: true,
        page,
        reapplyCount: (lastLightingState.reapplyCount || 0) + 1,
        exposure: scene.exposure,
        skyboxIntensity: scene.skyboxIntensity,
        primaryLightName,
        attenuatedLightsCount,
        clampedMaterialsCount,
        fogDensity: preset.fogDensity,
        skyboxYawDeg: preset.skyboxYawDeg,
        timestamp: new Date().toISOString(),
    };

    return lastLightingState;
}

export function clearLightingTimers() {
    for (const id of scheduledTimers) {
        clearTimeout(id);
    }
    scheduledTimers = [];
}

export function getLightingStats() {
    return { ...lastLightingState };
}

export function applyLightingPass(app, opts = {}) {
    if (isNhuThatDisabled()) {
        return { applied: false, skipped: true, reason: 'nhuthatOff=1' };
    }
    if (!app) {
        return { applied: false, reason: 'no-playcanvas-app' };
    }

    const result = applyLightingOnce(app, opts);

    // Schedule soft idempotent re-applies after 1.5s & 4s in case async scene setup resets exposure/lights
    if (opts.scheduleReapply !== false) {
        clearLightingTimers();
        for (const delayMs of REAPPLY_DELAYS_MS) {
            const timerId = setTimeout(() => {
                if (isNhuThatDisabled()) return;
                if (window.__NHU_THAT__ && window.__NHU_THAT__._userLightingOverride) return;
                try {
                    applyLightingOnce(app, { ...opts, scheduleReapply: false });
                } catch (err) {
                    console.warn('[nhu-that/pass-lighting] Delayed re-apply skipped:', err);
                }
            }, delayMs);
            scheduledTimers.push(timerId);
        }
    }

    return result;
}

export default applyLightingPass;

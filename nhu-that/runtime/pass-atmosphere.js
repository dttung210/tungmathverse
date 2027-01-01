/**
 * STEM x MathVerse — Nhu That Plan 4: Atmosphere & Shared Wind Pass
 * - Shared wind state exposed at window.__NHU_THAT_WIND__ = { strength, phase, dirX, dirZ },
 *   updated smoothly via multi-sine slow gust in a single app.on('update') hook (zero per-frame allocations).
 * - Gentle +/-1.2 deg out-of-phase Z/X sway on decorative tree/foliage/bush/palm entities
 *   (strictly excluding avatars, colliders, doors, buildings, UI, and gameplay components).
 * - Lightweight 2D canvas overlay (#nhuthat-dust-layer, z-index: 2, pointer-events: none)
 *   rendering ~60 soft warm golden afternoon dust motes drifting slowly with the shared wind
 *   (0 WebGL draw calls, auto-paused when tab hidden or on 'nhe' quality preset).
 * - Respects ?nhuthatOff=1 and is 100% idempotent.
 */

const DUST_COUNT = 60;
const DUST_CANVAS_ID = 'nhuthat-dust-layer';
const MAX_SWAY_DEG = 1.2;
const RESCAN_DELAY_MS = 2800;
const DUST_FRAME_INTERVAL = 1 / 30; // ~30 FPS cap for ultra-low 2D canvas overhead
const TWO_PI = Math.PI * 2;

const TREE_INCLUDE_PATTERN =
    /\b(tree|trees|foliage|palm|bush|bushes|canopy|shrub|hedge|pine|oak|cypress)\b|tree|foliage|palm|bush|canopy|(?:^|[\s_-])cay(?:\d*|$|[\s_-])|cay_|_cay/i;

const ENTITY_EXCLUDE_PATTERN =
    /\b(avatar|doraemon|stem_bot|player|character|collider|collision|trigger|door|gate|building|house|wall|roof|floor|slab|room|stair|ui|hud|label|badge|sign|board|camera|light|gizmo|cursor|helper|grid|blueprint|ground|grass|lawn|road|path|plaza|furniture|table|chair|bed|sofa)\b/i;

// Single shared wind object mutated in-place (zero per-frame allocations)
const sharedWind = {
    strength: 0,
    phase: 0,
    dirX: 0.85,
    dirZ: 0.52,
};

let boundApp = null;
let updateHandlerAttached = false;
let visibilityHandlerAttached = false;
let resizeHandlerAttached = false;
let rescanTimerId = null;

let atmosphereEnabled = true;
let windTime = 0;
let dustAccum = 0;
let isTabHidden = typeof document !== 'undefined' ? Boolean(document.hidden) : false;

// Cached decorative tree targets: { entity, baseX, baseY, baseZ, phaseOffset, freqScale, ampDeg }
const swayTargets = [];
const swayEntitySet = new WeakSet();

// 2D dust canvas state (all typed arrays pre-allocated once)
let dustCanvas = null;
let dustCtx = null;
let dustWidth = 0;
let dustHeight = 0;
let dustInitialized = false;

const dustX = new Float32Array(DUST_COUNT);
const dustY = new Float32Array(DUST_COUNT);
const dustR = new Float32Array(DUST_COUNT);
const dustPhase = new Float32Array(DUST_COUNT);
const dustTwinkle = new Float32Array(DUST_COUNT);
const dustDepth = new Float32Array(DUST_COUNT);
const dustDriftY = new Float32Array(DUST_COUNT);

let atmosphereStats = {
    applied: false,
    enabled: false,
    page: null,
    swayEntityCount: 0,
    dustCount: DUST_COUNT,
    canvasAttached: false,
    pausedByHidden: false,
    wind: { ...sharedWind },
    timestamp: null,
};

function isNhuThatDisabled() {
    try {
        return new URLSearchParams(window.location.search).get('nhuthatOff') === '1';
    } catch {
        return false;
    }
}

function getRequestedQuality(opts) {
    if (opts && typeof opts.quality === 'string') {
        return opts.quality;
    }
    try {
        const q = new URLSearchParams(window.location.search).get('nhuthatQuality');
        if (q === 'dep' || q === 'vua' || q === 'nhe') return q;
    } catch {
        // Ignore
    }
    if (window.__NHU_THAT__ && typeof window.__NHU_THAT__._currentQuality === 'string') {
        return window.__NHU_THAT__._currentQuality;
    }
    return 'vua';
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

function deterministicHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function hasPhysicsOrGameplayComponent(entity) {
    if (!entity) return true;
    const check = (ent) => {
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
    if (check(entity)) return true;
    if (entity.parent && check(entity.parent)) return true;
    return false;
}

function hasExcludedAncestor(entity) {
    let cur = entity;
    let depth = 0;
    while (cur && depth < 5) {
        if (cur.name && ENTITY_EXCLUDE_PATTERN.test(cur.name)) {
            return true;
        }
        if (cur !== entity && swayEntitySet.has(cur)) {
            return true;
        }
        cur = cur.parent;
        depth += 1;
    }
    return false;
}

function hasRenderableSubtree(entity) {
    if (!entity) return false;
    if (entity.render || entity.model) return true;
    if (typeof entity.findComponent === 'function') {
        try {
            return Boolean(entity.findComponent('render') || entity.findComponent('model'));
        } catch {
            return false;
        }
    }
    return false;
}

function scanDecorativeTrees(app) {
    if (!app || !app.root) return;

    const stack = [app.root];
    while (stack.length > 0) {
        const node = stack.pop();
        if (!node || node._destroyed) continue;

        const name = typeof node.name === 'string' ? node.name : '';
        if (name && ENTITY_EXCLUDE_PATTERN.test(name)) {
            continue;
        }

        let matchedSelf = false;
        if (
            node !== app.root &&
            name &&
            TREE_INCLUDE_PATTERN.test(name) &&
            !swayEntitySet.has(node) &&
            !hasExcludedAncestor(node) &&
            !hasPhysicsOrGameplayComponent(node) &&
            hasRenderableSubtree(node) &&
            typeof node.getLocalEulerAngles === 'function' &&
            typeof node.setLocalEulerAngles === 'function'
        ) {
            try {
                const euler = node.getLocalEulerAngles();
                if (euler) {
                    let posKey = name;
                    if (typeof node.getPosition === 'function') {
                        const p = node.getPosition();
                        if (p) {
                            posKey += `|${Math.round((p.x || 0) * 10)},${Math.round((p.y || 0) * 10)},${Math.round((p.z || 0) * 10)}`;
                        }
                    }
                    const h = deterministicHash(posKey);
                    const u1 = (h & 0xffff) / 0xffff;
                    const u2 = ((h >>> 16) & 0xffff) / 0xffff;
                    const u3 = ((Math.imul(h, 2654435761) >>> 0) & 0xffff) / 0xffff;

                    swayTargets.push({
                        entity: node,
                        baseX: Number(euler.x) || 0,
                        baseY: Number(euler.y) || 0,
                        baseZ: Number(euler.z) || 0,
                        phaseOffset: u1 * TWO_PI,
                        freqScale: 0.72 + u2 * 0.44,
                        ampDeg: 0.85 + u3 * (MAX_SWAY_DEG - 0.85), // 0.85 .. 1.20 deg
                    });
                    swayEntitySet.add(node);
                    matchedSelf = true;
                }
            } catch {
                // Skip unreadable transform
            }
        }

        // If this node is already swaying as a tree root, do not also sway its children
        if (!matchedSelf && Array.isArray(node.children)) {
            for (let i = 0; i < node.children.length; i += 1) {
                stack.push(node.children[i]);
            }
        }
    }

    atmosphereStats.swayEntityCount = swayTargets.length;
}

function restoreAllTreesToBase() {
    for (let i = 0; i < swayTargets.length; i += 1) {
        const t = swayTargets[i];
        const ent = t.entity;
        if (!ent || ent._destroyed) continue;
        try {
            ent.setLocalEulerAngles(t.baseX, t.baseY, t.baseZ);
        } catch {
            // Ignore destroyed/detached entities
        }
    }
}

function initDustParticles() {
    if (dustInitialized) return;
    dustInitialized = true;
    const w = Math.max(320, dustWidth || window.innerWidth || 1280);
    const h = Math.max(240, dustHeight || window.innerHeight || 720);

    for (let i = 0; i < DUST_COUNT; i += 1) {
        const h1 = deterministicHash(`dust-${i}-a`);
        const h2 = deterministicHash(`dust-${i}-b`);
        const u1 = (h1 & 0xffff) / 0xffff;
        const u2 = ((h1 >>> 16) & 0xffff) / 0xffff;
        const u3 = (h2 & 0xffff) / 0xffff;
        const u4 = ((h2 >>> 16) & 0xffff) / 0xffff;

        dustX[i] = u1 * w;
        dustY[i] = u2 * h;
        dustR[i] = 1.0 + u3 * 1.4; // 1.0 .. 2.4 px
        dustPhase[i] = u4 * TWO_PI;
        dustTwinkle[i] = 0.55 + u3 * 0.75;
        dustDepth[i] = 0.55 + u1 * 0.75;
        dustDriftY[i] = -3.2 - u2 * 3.8; // Gentle warm upward drift (px/sec)
    }
}

function resizeDustCanvas() {
    if (!dustCanvas) return;
    const w = Math.max(1, Math.floor(window.innerWidth || 1280));
    const h = Math.max(1, Math.floor(window.innerHeight || 720));
    if (dustCanvas.width !== w || dustCanvas.height !== h) {
        const prevW = dustWidth || w;
        const prevH = dustHeight || h;
        dustCanvas.width = w;
        dustCanvas.height = h;
        dustWidth = w;
        dustHeight = h;

        if (dustInitialized && prevW > 0 && prevH > 0) {
            const sx = w / prevW;
            const sy = h / prevH;
            for (let i = 0; i < DUST_COUNT; i += 1) {
                dustX[i] *= sx;
                dustY[i] *= sy;
            }
        }
    }
}

function ensureDustCanvas() {
    if (typeof document === 'undefined' || !document.body) return false;

    let canvas = document.getElementById(DUST_CANVAS_ID);
    if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.id = DUST_CANVAS_ID;
        canvas.setAttribute('aria-hidden', 'true');
        canvas.style.cssText =
            'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;display:block;';
        document.body.appendChild(canvas);
    }

    dustCanvas = canvas;
    dustCtx = canvas.getContext('2d');
    resizeDustCanvas();
    initDustParticles();

    if (!resizeHandlerAttached) {
        resizeHandlerAttached = true;
        window.addEventListener('resize', resizeDustCanvas, { passive: true });
    }

    atmosphereStats.canvasAttached = Boolean(dustCtx);
    return Boolean(dustCtx);
}

function clearDustCanvas() {
    if (dustCtx && dustWidth > 0 && dustHeight > 0) {
        dustCtx.clearRect(0, 0, dustWidth, dustHeight);
    }
}

function updateAndDrawDust(stepDt) {
    if (!dustCtx || !dustCanvas || dustWidth <= 0 || dustHeight <= 0) return;

    dustCtx.clearRect(0, 0, dustWidth, dustHeight);

    const w = dustWidth;
    const h = dustHeight;
    const pad = 6;
    const windSpeedX = (8.0 + sharedWind.strength * 14.0) * sharedWind.dirX;

    for (let i = 0; i < DUST_COUNT; i += 1) {
        const depth = dustDepth[i];
        const phase = dustPhase[i];
        const wobbleX = Math.sin(windTime * 0.6 + phase) * 3.5;
        const wobbleY = Math.cos(windTime * 0.45 + phase * 1.3) * 2.2;

        let x = dustX[i] + (windSpeedX * depth + wobbleX) * stepDt;
        let y = dustY[i] + (dustDriftY[i] * depth + wobbleY) * stepDt;

        if (x > w + pad) x = -pad;
        else if (x < -pad) x = w + pad;

        if (y < -pad) y = h + pad;
        else if (y > h + pad) y = -pad;

        dustX[i] = x;
        dustY[i] = y;

        // Gentle alpha twinkle strictly within 0.08 .. 0.28
        const tw = 0.5 + 0.5 * Math.sin(windTime * dustTwinkle[i] + phase);
        const alpha = 0.08 + tw * 0.20;
        const r = dustR[i];

        dustCtx.fillStyle = `rgba(255,232,185,${alpha.toFixed(3)})`;
        dustCtx.beginPath();
        dustCtx.arc(x, y, r, 0, TWO_PI);
        dustCtx.fill();
    }
}

function onVisibilityChange() {
    isTabHidden = Boolean(document.hidden);
    atmosphereStats.pausedByHidden = isTabHidden;
}

function onAppUpdate(rawDt) {
    if (!atmosphereEnabled || isTabHidden) return;

    const dt = rawDt > 0 && rawDt < 0.05 ? rawDt : 0.016;
    windTime += dt;

    // Multi-sine slow afternoon breeze gust (0.12 .. 1.00)
    const gust =
        0.55 +
        0.28 * Math.sin(windTime * 0.37) +
        0.15 * Math.sin(windTime * 0.89 + 1.35);
    const clampedStrength = gust < 0.12 ? 0.12 : gust > 1.0 ? 1.0 : gust;

    const dirAngle = 0.54 + 0.22 * Math.sin(windTime * 0.19);
    sharedWind.strength = clampedStrength;
    sharedWind.phase = windTime * 0.85;
    sharedWind.dirX = Math.cos(dirAngle);
    sharedWind.dirZ = Math.sin(dirAngle);

    // Apply gentle +/-1.2 deg out-of-phase sway to cached decorative trees
    const dirX = sharedWind.dirX;
    const dirZ = sharedWind.dirZ;
    for (let i = 0; i < swayTargets.length; i += 1) {
        const t = swayTargets[i];
        const ent = t.entity;
        if (!ent || ent._destroyed || !ent.enabled) continue;

        const wave =
            Math.sin(windTime * t.freqScale + t.phaseOffset) * 0.72 +
            Math.sin(windTime * (t.freqScale * 1.63) + t.phaseOffset * 1.7) * 0.28;
        let sway = wave * clampedStrength * t.ampDeg;
        if (sway > MAX_SWAY_DEG) sway = MAX_SWAY_DEG;
        else if (sway < -MAX_SWAY_DEG) sway = -MAX_SWAY_DEG;

        ent.setLocalEulerAngles(
            t.baseX + sway * dirZ * 0.75,
            t.baseY,
            t.baseZ - sway * dirX
        );
    }

    // Update 2D afternoon dust overlay (throttled to ~30fps, 0 WebGL draw calls)
    dustAccum += dt;
    if (dustAccum >= DUST_FRAME_INTERVAL) {
        const step = dustAccum > 0.1 ? 0.1 : dustAccum;
        dustAccum = 0;
        updateAndDrawDust(step);
    }
}

export function setAtmosphereEnabled(enabled) {
    const next = Boolean(enabled) && !isNhuThatDisabled();
    atmosphereEnabled = next;
    atmosphereStats.enabled = next;

    if (!next) {
        sharedWind.strength = 0;
        restoreAllTreesToBase();
        clearDustCanvas();
        if (dustCanvas) {
            dustCanvas.style.display = 'none';
        }
    } else {
        if (dustCanvas) {
            dustCanvas.style.display = 'block';
            resizeDustCanvas();
        }
    }

    return getAtmosphereStats();
}

export function getAtmosphereStats() {
    return {
        ...atmosphereStats,
        enabled: atmosphereEnabled,
        swayEntityCount: swayTargets.length,
        pausedByHidden: isTabHidden,
        wind: {
            strength: Number(sharedWind.strength.toFixed(3)),
            phase: Number(sharedWind.phase.toFixed(3)),
            dirX: Number(sharedWind.dirX.toFixed(3)),
            dirZ: Number(sharedWind.dirZ.toFixed(3)),
        },
    };
}

export function applyAtmospherePass(app, opts = {}) {
    if (isNhuThatDisabled()) {
        return { applied: false, skipped: true, reason: 'nhuthatOff=1' };
    }
    if (!app || !app.root) {
        return { applied: false, reason: 'no-playcanvas-app' };
    }

    const page = detectPage(opts);
    const quality = getRequestedQuality(opts);
    const startEnabled = opts.enabled !== undefined ? Boolean(opts.enabled) : quality !== 'nhe';

    window.__NHU_THAT_WIND__ = sharedWind;
    boundApp = app;

    ensureDustCanvas();
    scanDecorativeTrees(app);

    if (!visibilityHandlerAttached && typeof document !== 'undefined') {
        visibilityHandlerAttached = true;
        document.addEventListener('visibilitychange', onVisibilityChange, { passive: true });
    }

    if (!updateHandlerAttached && typeof app.on === 'function') {
        updateHandlerAttached = true;
        app.on('update', onAppUpdate);
    }

    setAtmosphereEnabled(startEnabled);

    // 1 soft rescan after async props / pass-landscape finish loading
    if (opts.scheduleRescan !== false) {
        if (rescanTimerId !== null) {
            clearTimeout(rescanTimerId);
        }
        rescanTimerId = setTimeout(() => {
            rescanTimerId = null;
            if (isNhuThatDisabled() || !boundApp) return;
            try {
                scanDecorativeTrees(boundApp);
            } catch (err) {
                console.warn('[nhu-that/pass-atmosphere] Delayed tree rescan skipped:', err);
            }
        }, RESCAN_DELAY_MS);
    }

    atmosphereStats = {
        ...atmosphereStats,
        applied: true,
        enabled: atmosphereEnabled,
        page,
        swayEntityCount: swayTargets.length,
        pausedByHidden: isTabHidden,
        timestamp: new Date().toISOString(),
    };

    return getAtmosphereStats();
}

export default applyAtmospherePass;

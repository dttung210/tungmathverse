/**
 * STEM x MathVerse — Nhu That Plan 2: Anti-Lag & Adaptive Governor Pass
 * Prompts 92 & 94:
 * - Smart Shadow Culling (tiny props < 0.28m, far/horizon/ground/UI meshes > 48m)
 * - Single-Cascade High-Efficiency Shadows (numCascades = 1)
 * - Safe Static Mesh Batching (when app.batcher is available, with rollback safety)
 * - Pixel Ratio Cap per quality preset ('dep' | 'vua' | 'nhe')
 * - Adaptive 60-Frame FPS Governor (auto step-down if median FPS < 45)
 */

const QUALITY_TIERS = Object.freeze({
    dep: Object.freeze({
        id: 'dep',
        label: 'Đẹp (High)',
        maxPixelRatio: 1.25,
        shadowResolution: 2048,
        numCascades: 1,
        shadowDistance: 64,
        shadowCullRadius: 52,
        tinyPropThreshold: 0.24,
    }),
    vua: Object.freeze({
        id: 'vua',
        label: 'Vừa (Balanced)',
        maxPixelRatio: 1.0,
        shadowResolution: 1536,
        numCascades: 1,
        shadowDistance: 56,
        shadowCullRadius: 48,
        tinyPropThreshold: 0.28,
    }),
    nhe: Object.freeze({
        id: 'nhe',
        label: 'Nhẹ (Performance)',
        maxPixelRatio: 0.8,
        shadowResolution: 1024,
        numCascades: 1,
        shadowDistance: 42,
        shadowCullRadius: 34,
        tinyPropThreshold: 0.36,
    }),
});

const SHADOW_CULL_NAME_PATTERN =
    /horizon|sky|far|cloud|ring|grass|ground|floor|plaza|grid|line|wire|label|badge|terrain|road|path|pavement|sidewalk|water|pond|lake|carpet|lot|khu|border|helper|gizmo|decal/i;

const HERO_KEEP_SHADOW_PATTERN =
    /building|hall|pavilion|lab|tower|zone|arch|gate|avatar|player|character|tree|trunk|canopy|bench|lamp|lightpost|planter|wall|roof|column|pillar|stair|house|room|furniture|table|chair|bed|sofa|cabinet|window|door/i;

const BATCH_SKIP_NAME_PATTERN =
    /avatar|player|character|door|gate|lift|elevator|mover|anim|swing|fan|wheel|portal|hologram|interact|click|hover|cursor|gizmo|grid|line|wire|sky|cloud|water|label|badge|ui|hud|camera/i;

const originalCastShadows = new WeakMap();
let activeApp = null;
let activePage = 'campus';
let currentQuality = 'vua';
let governorTimerId = null;
let governorRafId = null;
let batchAttempted = false;

let antiLagStats = {
    applied: false,
    page: null,
    quality: 'vua',
    maxPixelRatio: null,
    shadowResolution: null,
    numCascades: null,
    shadowDistance: null,
    totalRenderComponents: 0,
    shadowCastersBefore: 0,
    shadowCastersAfter: 0,
    shadowCulledTiny: 0,
    shadowCulledFarOrGround: 0,
    batchingAvailable: false,
    batchingAttempted: false,
    batchedComponents: 0,
    batchError: null,
    governor: {
        state: 'idle',
        targetFps: 45,
        sampledFrames: 0,
        medianFps: null,
        autoSteppedDown: false,
        steppedTo: null,
    },
    timestamp: null,
};

function isNhuThatDisabled() {
    try {
        return new URLSearchParams(window.location.search).get('nhuthatOff') === '1';
    } catch {
        return false;
    }
}

function normalizeQuality(tier) {
    const t = String(tier || '').toLowerCase().trim();
    if (t === 'dep' || t === 'high' || t === 'ultra') return 'dep';
    if (t === 'nhe' || t === 'low' || t === 'perf' || t === 'performance') return 'nhe';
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

function getEntityHierarchyNames(entity) {
    const names = [];
    let cur = entity;
    let depth = 0;
    while (cur && depth < 3) {
        if (cur.name) names.push(cur.name);
        cur = cur.parent;
        depth += 1;
    }
    return names.join(' ');
}

function getComponentMaxHalfExtent(comp) {
    const mis = comp && comp.meshInstances;
    if (!mis || !mis.length) return null;
    let maxExtent = 0;
    let found = false;
    for (const mi of mis) {
        const he = mi && mi.aabb && mi.aabb.halfExtents;
        if (!he) continue;
        const m = Math.max(Math.abs(he.x || 0), Math.abs(he.y || 0), Math.abs(he.z || 0));
        if (Number.isFinite(m) && m > 0) {
            found = true;
            if (m > maxExtent) maxExtent = m;
        }
    }
    return found ? maxExtent : null;
}

function getEntityHorizontalDistance(entity) {
    try {
        if (entity && typeof entity.getPosition === 'function') {
            const pos = entity.getPosition();
            if (pos) {
                return Math.hypot(pos.x || 0, pos.z || 0);
            }
        }
    } catch {
        // Ignore
    }
    return 0;
}

function applySmartShadowCulling(app, tierCfg, page) {
    if (!app || !app.root || typeof app.root.findComponents !== 'function') {
        return {
            totalRenderComponents: 0,
            shadowCastersBefore: 0,
            shadowCastersAfter: 0,
            shadowCulledTiny: 0,
            shadowCulledFarOrGround: 0,
        };
    }

    const comps = [
        ...(app.root.findComponents('render') || []),
        ...(app.root.findComponents('model') || []),
    ];

    let shadowCastersBefore = 0;
    let shadowCastersAfter = 0;
    let shadowCulledTiny = 0;
    let shadowCulledFarOrGround = 0;

    for (const comp of comps) {
        if (!comp || !comp.entity) continue;

        if (!originalCastShadows.has(comp)) {
            originalCastShadows.set(comp, Boolean(comp.castShadows));
        }
        const origCast = originalCastShadows.get(comp);
        if (origCast) shadowCastersBefore += 1;

        if (!origCast) {
            continue;
        }

        const entity = comp.entity;
        const names = getEntityHierarchyNames(entity);
        const isExplicitHero = HERO_KEEP_SHADOW_PATTERN.test(names);
        const isCullName = SHADOW_CULL_NAME_PATTERN.test(names);
        const dist = getEntityHorizontalDistance(entity);
        const maxExtent = getComponentMaxHalfExtent(comp);

        let shouldCast = true;

        // Rule (b): Far/horizon/ground/grid/UI entities never need to cast shadows
        if (isCullName && !isExplicitHero) {
            shouldCast = false;
            shadowCulledFarOrGround += 1;
        } else if (dist > tierCfg.shadowCullRadius) {
            shouldCast = false;
            shadowCulledFarOrGround += 1;
        } else if (
            maxExtent !== null &&
            maxExtent < tierCfg.tinyPropThreshold &&
            !(page === 'house-builder' && isExplicitHero)
        ) {
            // Rule (a): Tiny props (< 0.28m on Balanced) skip shadow pass
            shouldCast = false;
            shadowCulledTiny += 1;
        }

        if (comp.castShadows !== shouldCast) {
            comp.castShadows = shouldCast;
        }
        if (comp.meshInstances) {
            for (const mi of comp.meshInstances) {
                if (mi && mi.castShadow !== shouldCast) {
                    mi.castShadow = shouldCast;
                }
            }
        }

        if (shouldCast) shadowCastersAfter += 1;
    }

    return {
        totalRenderComponents: comps.length,
        shadowCastersBefore,
        shadowCastersAfter,
        shadowCulledTiny,
        shadowCulledFarOrGround,
    };
}

function applyLightShadowBudget(app, tierCfg) {
    if (!app || !app.root || typeof app.root.findComponents !== 'function') return;
    const lights = app.root.findComponents('light') || [];
    if (!lights.length) return;

    // Identify primary directional sun
    let primary = lights.find((l) => l && l.__nhuthatPrimarySun === true);
    if (!primary) {
        const dirs = lights.filter((l) => l && l.type === 'directional');
        primary = dirs.find((l) => l.castShadows) || dirs[0] || null;
    }

    for (const light of lights) {
        if (!light) continue;
        if (light === primary) {
            light.castShadows = true;
            light.numCascades = tierCfg.numCascades;
            light.shadowResolution = tierCfg.shadowResolution;
            light.shadowDistance = tierCfg.shadowDistance;
        } else if (light.castShadows) {
            // Secondary fill/omni lights should not burn extra shadow passes
            light.castShadows = false;
        }
    }
}

function applyPixelRatioCap(app, tierCfg) {
    const device = app && app.graphicsDevice;
    if (!device) return null;
    const nativeDpr = window.devicePixelRatio || 1;
    const capped = Math.round(Math.min(nativeDpr, tierCfg.maxPixelRatio) * 100) / 100;
    try {
        device.maxPixelRatio = capped;
        if (typeof app.resizeCanvas === 'function') {
            app.resizeCanvas();
        }
    } catch {
        // Ignore if graphicsDevice refuses resize
    }
    return capped;
}

function isBatchSafeRenderComponent(comp) {
    if (!comp || !comp.entity || !comp.enabled) return false;
    if (comp.batchGroupId && comp.batchGroupId >= 0) return false;

    const entity = comp.entity;
    if (!entity.enabled) return false;
    if (entity.anim || entity.animation || entity.rigidbody || entity.script) return false;

    const names = getEntityHierarchyNames(entity);
    if (BATCH_SKIP_NAME_PATTERN.test(names)) return false;

    const mis = comp.meshInstances;
    if (!mis || !mis.length || mis.length > 8) return false;

    for (const mi of mis) {
        if (!mi || !mi.mesh || !mi.material) return false;
        if (mi.skinInstance || mi.morphInstance) return false;
        // Skip transparent / blended materials so draw order never glitches
        if (mi.material.blendType && mi.material.blendType !== 0) return false;
    }
    return true;
}

function trySafeStaticBatching(app, page) {
    const result = {
        batchingAvailable: false,
        batchingAttempted: false,
        batchedComponents: 0,
        batchError: null,
    };

    if (batchAttempted) {
        result.batchingAvailable = Boolean(
            app && app.batcher && typeof app.batcher.addGroup === 'function' && typeof app.batcher.generate === 'function'
        );
        result.batchingAttempted = true;
        result.batchedComponents = antiLagStats.batchedComponents || 0;
        return result;
    }

    // House Builder rebuilds parts dynamically on user edits; avoid freezing dynamic builder geometry
    if (page === 'house-builder') {
        return result;
    }

    const batcher = app && app.batcher;
    if (!batcher || typeof batcher.addGroup !== 'function' || typeof batcher.generate !== 'function') {
        return result;
    }

    result.batchingAvailable = true;
    result.batchingAttempted = true;
    batchAttempted = true;

    const assigned = [];
    let groupId = null;

    try {
        const renders = (app.root && app.root.findComponents('render')) || [];
        const candidates = renders.filter(isBatchSafeRenderComponent);

        if (candidates.length < 16) {
            return result;
        }

        const group = batcher.addGroup('nhuthat-static-batch', false, 48);
        if (!group || group.id === undefined) {
            return result;
        }
        groupId = group.id;

        for (const comp of candidates) {
            comp.batchGroupId = groupId;
            assigned.push(comp);
        }

        batcher.generate([groupId]);
        result.batchedComponents = assigned.length;
    } catch (err) {
        result.batchError = err instanceof Error ? err.message : String(err);
        // Rollback safely so visuals never glitch
        for (const comp of assigned) {
            try {
                comp.batchGroupId = -1;
            } catch {
                // Ignore
            }
        }
        if (groupId !== null && typeof batcher.destroyGroup === 'function') {
            try {
                batcher.destroyGroup(groupId);
            } catch {
                // Ignore
            }
        }
        result.batchedComponents = 0;
    }

    return result;
}

function median(values) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function stopGovernor() {
    if (governorTimerId !== null) {
        clearTimeout(governorTimerId);
        governorTimerId = null;
    }
    if (governorRafId !== null) {
        cancelAnimationFrame(governorRafId);
        governorRafId = null;
    }
}

function scheduleAdaptiveGovernor(app) {
    stopGovernor();

    antiLagStats.governor = {
        state: 'waiting-settle',
        targetFps: 45,
        sampledFrames: 0,
        medianFps: null,
        autoSteppedDown: false,
        steppedTo: null,
    };

    // Wait 2.5s after scene settle before measuring 60 frames
    governorTimerId = setTimeout(() => {
        governorTimerId = null;
        if (isNhuThatDisabled() || !activeApp) return;

        antiLagStats.governor.state = 'sampling';
        const SAMPLE_FRAMES = 60;
        const deltas = [];
        let lastTs = 0;

        function tick(now) {
            if (isNhuThatDisabled()) {
                governorRafId = null;
                return;
            }

            if (lastTs > 0) {
                const dt = now - lastTs;
                if (dt > 0 && dt < 500) {
                    deltas.push(dt);
                }
            }
            lastTs = now;

            if (deltas.length < SAMPLE_FRAMES) {
                governorRafId = requestAnimationFrame(tick);
                return;
            }

            governorRafId = null;
            const medMs = median(deltas);
            const medFps = medMs > 0 ? Math.round((1000 / medMs) * 10) / 10 : 60;
            antiLagStats.governor.sampledFrames = deltas.length;
            antiLagStats.governor.medianFps = medFps;
            antiLagStats.governor.state = 'done';

            if (medFps < 45 && currentQuality !== 'nhe') {
                const nextTier = currentQuality === 'dep' ? 'vua' : 'nhe';
                antiLagStats.governor.autoSteppedDown = true;
                antiLagStats.governor.steppedTo = nextTier;
                setQuality(nextTier, { fromGovernor: true });
            }
        }

        governorRafId = requestAnimationFrame(tick);
    }, 2500);
}

export function setQuality(tier, opts = {}) {
    if (isNhuThatDisabled()) {
        return { ok: false, skipped: true, reason: 'nhuthatOff=1' };
    }
    const normalized = normalizeQuality(tier);
    currentQuality = normalized;
    if (window.__NHU_THAT__) {
        window.__NHU_THAT__._currentQuality = normalized;
    }

    if (!activeApp) {
        antiLagStats.quality = normalized;
        return { ok: true, quality: normalized, pendingApp: true };
    }

    const tierCfg = QUALITY_TIERS[normalized];
    const cappedDpr = applyPixelRatioCap(activeApp, tierCfg);
    applyLightShadowBudget(activeApp, tierCfg);
    const cullStats = applySmartShadowCulling(activeApp, tierCfg, activePage);

    antiLagStats = {
        ...antiLagStats,
        applied: true,
        page: activePage,
        quality: normalized,
        maxPixelRatio: cappedDpr,
        shadowResolution: tierCfg.shadowResolution,
        numCascades: tierCfg.numCascades,
        shadowDistance: tierCfg.shadowDistance,
        ...cullStats,
        timestamp: new Date().toISOString(),
    };

    if (!opts.fromGovernor && opts.restartGovernor) {
        scheduleAdaptiveGovernor(activeApp);
    }

    return {
        ok: true,
        quality: normalized,
        label: tierCfg.label,
        stats: getAntiLagStats(),
    };
}

export function getAntiLagStats() {
    let currentDrawCalls = null;
    try {
        if (activeApp && activeApp.stats && activeApp.stats.drawCalls) {
            currentDrawCalls = activeApp.stats.drawCalls.total ?? null;
        }
    } catch {
        // Ignore
    }
    return {
        ...antiLagStats,
        governor: { ...antiLagStats.governor },
        currentDrawCalls,
    };
}

export function applyAntiLagPass(app, opts = {}) {
    if (isNhuThatDisabled()) {
        return { applied: false, skipped: true, reason: 'nhuthatOff=1' };
    }
    if (!app) {
        return { applied: false, reason: 'no-playcanvas-app' };
    }

    activeApp = app;
    activePage = detectPage(opts);

    let urlQuality = null;
    try {
        urlQuality = new URLSearchParams(window.location.search).get('nhuthatQuality');
    } catch {
        // Ignore
    }

    const initialTier = normalizeQuality(opts.quality || urlQuality || currentQuality || 'vua');
    const tierCfg = QUALITY_TIERS[initialTier];
    currentQuality = initialTier;
    if (window.__NHU_THAT__) {
        window.__NHU_THAT__._currentQuality = initialTier;
    }

    const cappedDpr = applyPixelRatioCap(app, tierCfg);
    applyLightShadowBudget(app, tierCfg);
    const cullStats = applySmartShadowCulling(app, tierCfg, activePage);
    const batchStats = trySafeStaticBatching(app, activePage);

    antiLagStats = {
        ...antiLagStats,
        applied: true,
        page: activePage,
        quality: initialTier,
        maxPixelRatio: cappedDpr,
        shadowResolution: tierCfg.shadowResolution,
        numCascades: tierCfg.numCascades,
        shadowDistance: tierCfg.shadowDistance,
        ...cullStats,
        ...batchStats,
        timestamp: new Date().toISOString(),
    };

    // Re-run smart shadow culling once after 2.0s in case async GLBs/buildings finished streaming in
    setTimeout(() => {
        if (isNhuThatDisabled() || !activeApp) return;
        try {
            const cfg = QUALITY_TIERS[currentQuality] || QUALITY_TIERS.vua;
            applyLightShadowBudget(activeApp, cfg);
            const updatedCull = applySmartShadowCulling(activeApp, cfg, activePage);
            antiLagStats = {
                ...antiLagStats,
                ...updatedCull,
                timestamp: new Date().toISOString(),
            };
        } catch (err) {
            console.warn('[nhu-that/pass-antilag] Delayed shadow cull refresh skipped:', err);
        }
    }, 2000);

    // Start adaptive 60-frame governor unless explicitly disabled
    if (opts.enableGovernor !== false) {
        scheduleAdaptiveGovernor(app);
    }

    return getAntiLagStats();
}

export default applyAntiLagPass;

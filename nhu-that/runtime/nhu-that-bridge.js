/**
 * STEM x MathVerse — Nhu That Bridge (Plan 4: Lighting + Anti-Lag + PBR + Landscape + PostFX + Atmosphere)
 * Preserves 100% of Plan 1 observer & URL automation; skips visual/perf passes if ?nhuthatOff=1.
 */

(function syncNhuThatOffClass() {
    try {
        if (
            new URLSearchParams(window.location.search).get('nhuthatOff') === '1' &&
            document.documentElement
        ) {
            document.documentElement.classList.add('nhuthat-off');
        }
    } catch {
        // Ignore
    }
})();

const CAMERA_PRESETS = Object.freeze({
    'truoc-1': Object.freeze({
        name: 'truoc-1',
        page: 'campus',
        description: 'Campus main plaza player view',
        avatar: Object.freeze({ x: 0, z: 16, yawDeg: 180 }),
        orbit: Object.freeze({ yaw: 0, pitch: 18, distance: 28 }),
    }),
    'truoc-2': Object.freeze({
        name: 'truoc-2',
        page: 'campus',
        description: 'Close-up avatar & ground contact view',
        avatar: Object.freeze({ x: 0, z: 16, yawDeg: 180 }),
        orbit: Object.freeze({ yaw: 35, pitch: 10, distance: 7.5 }),
    }),
    'truoc-3': Object.freeze({
        name: 'truoc-3',
        page: 'campus',
        description: 'Wide horizon & 6 zones view',
        avatar: Object.freeze({ x: 0, z: 16, yawDeg: 180 }),
        orbit: Object.freeze({ yaw: 25, pitch: 38, distance: 48 }),
    }),
    'hb-truoc-1': Object.freeze({
        name: 'hb-truoc-1',
        page: 'house-builder',
        description: 'House Builder V10 default architectural model view',
        orbit: Object.freeze({ yaw: 38, pitch: 30, distance: 26 }),
    }),
});

window.__NHU_THAT_CAM__ = CAMERA_PRESETS;

function getActiveCanvas() {
    return (
        document.getElementById('application-canvas') ||
        document.getElementById('hb-canvas') ||
        document.querySelector('canvas')
    );
}

function getWebGLContext(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function') return null;
    try {
        return canvas.getContext('webgl2') || canvas.getContext('webgl') || null;
    } catch {
        return null;
    }
}

function getPlayCanvasApp(canvas) {
    try {
        if (window.pc && window.pc.Application && typeof window.pc.Application.getApplication === 'function') {
            const app = window.pc.Application.getApplication();
            if (app) return app;
        }
    } catch {
        // Ignore
    }
    if (canvas && canvas.__pc) return canvas.__pc;
    if (window.__PLAYCANVAS_APP__) return window.__PLAYCANVAS_APP__;
    return null;
}

function collectPlayCanvasSceneMetrics(app) {
    if (!app) {
        return {
            toneMapping: null,
            exposure: null,
            lightsCount: null,
            materialsCount: null,
            stats: null,
        };
    }

    const scene = app.scene || null;
    let lightsCount = null;
    let materialsCount = null;

    try {
        if (app.root && typeof app.root.findComponents === 'function') {
            lightsCount = app.root.findComponents('light').length;
            const renders = app.root.findComponents('render') || [];
            const models = app.root.findComponents('model') || [];
            const matSet = new Set();
            for (const comp of renders) {
                for (const mi of comp.meshInstances || []) {
                    if (mi && mi.material) matSet.add(mi.material);
                }
            }
            for (const comp of models) {
                for (const mi of comp.meshInstances || []) {
                    if (mi && mi.material) matSet.add(mi.material);
                }
            }
            materialsCount = matSet.size;
        }
    } catch {
        // Read-only best effort
    }

    let stats = null;
    try {
        if (app.stats) {
            stats = {
                fps: app.stats.frame?.fps ?? null,
                ms: app.stats.frame?.ms ?? null,
                triangles: app.stats.frame?.triangles ?? null,
                drawCalls: app.stats.drawCalls?.total ?? null,
                shaders: app.stats.shaders?.linked ?? null,
            };
        }
    } catch {
        // Read-only best effort
    }

    return {
        toneMapping: scene ? (scene.toneMapping ?? null) : null,
        exposure: scene ? (scene.exposure ?? null) : null,
        lightsCount,
        materialsCount,
        stats,
    };
}

let benchmarkModulePromise = null;
let lightingModule = null;
let antiLagModule = null;
let materialsModule = null;
let landscapeModule = null;
let postFxModule = null;
let atmosphereModule = null;
let lightingApplied = false;
let plan2InitPromise = null;

function isNhuThatOff() {
    try {
        return new URLSearchParams(window.location.search).get('nhuthatOff') === '1';
    } catch {
        return false;
    }
}

function detectCurrentPage() {
    return window.__HOUSE_BUILDER__ || document.getElementById('hb-canvas')
        ? 'house-builder'
        : 'campus';
}

function getInitialQuality() {
    try {
        const q = new URLSearchParams(window.location.search).get('nhuthatQuality');
        if (q === 'dep' || q === 'vua' || q === 'nhe') return q;
    } catch {
        // Ignore
    }
    return 'vua';
}

const bridge = {
    version: isNhuThatOff() ? '1.0-baseline' : '4.0-postfx-atmosphere',
    passes: [],
    _currentQuality: getInitialQuality(),
    _userLightingOverride: false,

    registerPass(id, fn) {
        if (!id || typeof fn !== 'function') {
            throw new TypeError('registerPass(id, fn) requires a non-empty id and function');
        }
        const existingIdx = this.passes.findIndex((p) => p.id === id);
        const entry = { id: String(id), fn };
        if (existingIdx >= 0) {
            this.passes[existingIdx] = entry;
        } else {
            this.passes.push(entry);
        }
        return entry;
    },

    setQuality(tier) {
        if (isNhuThatOff()) {
            return { ok: false, skipped: true, reason: 'nhuthatOff=1' };
        }
        const raw = String(tier || '').toLowerCase().trim();
        const normalized =
            raw === 'nhe' || raw === 'low' || raw === 'perf' || raw === 'performance'
                ? 'nhe'
                : raw === 'dep' || raw === 'high' || raw === 'ultra'
                  ? 'dep'
                  : 'vua';
        this._currentQuality = normalized;

        let antiLagResult = null;
        if (antiLagModule && typeof antiLagModule.setQuality === 'function') {
            antiLagResult = antiLagModule.setQuality(normalized);
        }

        let postFxResult = null;
        if (postFxModule && typeof postFxModule.setPostFxQuality === 'function') {
            try {
                postFxResult = postFxModule.setPostFxQuality(normalized);
            } catch {
                // Non-fatal
            }
        }

        let atmosphereResult = null;
        if (atmosphereModule && typeof atmosphereModule.setAtmosphereEnabled === 'function') {
            try {
                atmosphereResult = atmosphereModule.setAtmosphereEnabled(normalized !== 'nhe');
            } catch {
                // Non-fatal
            }
        }

        if (antiLagResult) {
            return {
                ...antiLagResult,
                postFx: postFxResult,
                atmosphere: atmosphereResult,
            };
        }
        return {
            ok: true,
            quality: this._currentQuality,
            pendingInit: true,
            postFx: postFxResult,
            atmosphere: atmosphereResult,
        };
    },

    getAntiLagStats() {
        if (antiLagModule && typeof antiLagModule.getAntiLagStats === 'function') {
            return antiLagModule.getAntiLagStats();
        }
        return null;
    },

    getLightingStats() {
        if (lightingModule && typeof lightingModule.getLightingStats === 'function') {
            return lightingModule.getLightingStats();
        }
        return null;
    },

    getMaterialsStats() {
        if (materialsModule && typeof materialsModule.getMaterialsStats === 'function') {
            return materialsModule.getMaterialsStats();
        }
        return null;
    },

    getLandscapeStats() {
        if (landscapeModule && typeof landscapeModule.getLandscapeStats === 'function') {
            return landscapeModule.getLandscapeStats();
        }
        return null;
    },

    getPostFxStats() {
        if (postFxModule && typeof postFxModule.getPostFxStats === 'function') {
            return postFxModule.getPostFxStats();
        }
        return null;
    },

    getAtmosphereStats() {
        if (atmosphereModule && typeof atmosphereModule.getAtmosphereStats === 'function') {
            return atmosphereModule.getAtmosphereStats();
        }
        return null;
    },

    getEngineInfo() {
        const canvas = getActiveCanvas();
        const gl = getWebGLContext(canvas);
        const app = getPlayCanvasApp(canvas);
        const pcMetrics = collectPlayCanvasSceneMetrics(app);

        let webglInfo = null;
        if (gl) {
            try {
                const dbg = gl.getExtension('WEBGL_debug_renderer_info');
                webglInfo = {
                    version: gl.getParameter(gl.VERSION),
                    shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
                    vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
                    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
                    drawingBufferWidth: gl.drawingBufferWidth,
                    drawingBufferHeight: gl.drawingBufferHeight,
                    attributes: typeof gl.getContextAttributes === 'function' ? gl.getContextAttributes() : null,
                };
            } catch {
                webglInfo = { available: true };
            }
        }

        let stemStats = null;
        try {
            if (window.__STEM_UNIVERSE__ && typeof window.__STEM_UNIVERSE__.getStats === 'function') {
                stemStats = window.__STEM_UNIVERSE__.getStats();
            }
        } catch {
            // Read-only best effort
        }

        const page = detectCurrentPage();
        const lightingStats = this.getLightingStats();
        const antiLagStats = this.getAntiLagStats();
        const materialsStats = this.getMaterialsStats();
        const landscapeStats = this.getLandscapeStats();
        const postFxStats = this.getPostFxStats();
        const atmosphereStats = this.getAtmosphereStats();

        return {
            version: this.version,
            page,
            nhuthatOff: isNhuThatOff(),
            canvas: canvas
                ? {
                      id: canvas.id || null,
                      width: canvas.width,
                      height: canvas.height,
                      clientWidth: canvas.clientWidth,
                      clientHeight: canvas.clientHeight,
                  }
                : null,
            dpr: window.devicePixelRatio || 1,
            toneMapping: pcMetrics.toneMapping,
            exposure: pcMetrics.exposure,
            lightsCount: pcMetrics.lightsCount,
            materialsCount: pcMetrics.materialsCount,
            stats: pcMetrics.stats || stemStats || null,
            stemStats,
            hasPlayCanvasApp: Boolean(app),
            hasStemUniverse: Boolean(window.__STEM_UNIVERSE__),
            hasHouseBuilder: Boolean(window.__HOUSE_BUILDER__),
            lightingApplied: Boolean(lightingApplied),
            lightingStats,
            antiLagStats,
            materialsStats,
            landscapeStats,
            postFxStats,
            atmosphereStats,
            webgl: webglInfo,
            registeredPasses: this.passes.map((p) => p.id),
        };
    },

    setCameraPreset(name) {
        const preset = CAMERA_PRESETS[name];
        if (!preset) {
            return {
                ok: false,
                error: `Unknown camera preset: ${name}. Available: ${Object.keys(CAMERA_PRESETS).join(', ')}`,
            };
        }

        if (preset.page === 'campus') {
            const stem = window.__STEM_UNIVERSE__;
            if (!stem) {
                return { ok: false, preset: name, error: 'window.__STEM_UNIVERSE__ is not ready' };
            }
            if (preset.avatar && typeof stem.teleport === 'function') {
                stem.teleport(preset.avatar.x, preset.avatar.z, preset.avatar.yawDeg);
            }
            if (preset.orbit && typeof stem.setCameraOrbit === 'function') {
                stem.setCameraOrbit(preset.orbit.yaw, preset.orbit.pitch, preset.orbit.distance);
            }
            return { ok: true, preset: name, applied: preset };
        }

        if (preset.page === 'house-builder') {
            const hb = window.__HOUSE_BUILDER__;
            if (!hb) {
                return { ok: false, preset: name, error: 'window.__HOUSE_BUILDER__ is not ready' };
            }
            if (preset.orbit && typeof hb.setBuildOrbit === 'function') {
                hb.setBuildOrbit(preset.orbit.yaw, preset.orbit.pitch, preset.orbit.distance);
            }
            return { ok: true, preset: name, applied: preset };
        }

        return { ok: false, preset: name, error: 'Unsupported preset page' };
    },

    loadBenchmark() {
        if (!benchmarkModulePromise) {
            benchmarkModulePromise = import('../debug/benchmark.js');
        }
        return benchmarkModulePromise;
    },
};

window.__NHU_THAT__ = bridge;

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function isLoadingOverlayHidden() {
    const ids = ['v55-loading-screen', 'hb-loading'];
    for (const id of ids) {
        const el = document.getElementById(id);
        if (!el) continue;
        const style = window.getComputedStyle(el);
        const hidden =
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            parseFloat(style.opacity || '1') < 0.05 ||
            el.classList.contains('hidden') ||
            el.classList.contains('hb-hidden');
        if (!hidden) return false;
    }
    return true;
}

function isEngineReadyForPreset(presetName) {
    const preset = presetName ? CAMERA_PRESETS[presetName] : null;
    if (preset && preset.page === 'house-builder') {
        return Boolean(window.__HOUSE_BUILDER__);
    }
    if (preset && preset.page === 'campus') {
        return Boolean(window.__STEM_UNIVERSE__);
    }
    return Boolean(window.__STEM_UNIVERSE__ || window.__HOUSE_BUILDER__);
}

async function waitForSceneReady(presetName, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (isLoadingOverlayHidden() && isEngineReadyForPreset(presetName)) {
            return true;
        }
        await sleep(150);
    }
    return isEngineReadyForPreset(presetName);
}

async function waitForPlayCanvasApp(timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const app = getPlayCanvasApp(getActiveCanvas());
        if (app && app.scene && app.root) {
            return app;
        }
        await sleep(150);
    }
    return getPlayCanvasApp(getActiveCanvas());
}

async function initPlan2Passes() {
    if (isNhuThatOff()) {
        return { skipped: true, reason: 'nhuthatOff=1' };
    }

    const [app] = await Promise.all([
        waitForPlayCanvasApp(25000),
        waitForSceneReady(null, 25000),
    ]);

    if (!app) {
        console.warn('[nhu-that-bridge] PlayCanvas app unavailable; skipping Plan 2 passes');
        return { applied: false, reason: 'no-playcanvas-app' };
    }

    const page = detectCurrentPage();

    try {
        const [lMod, aMod] = await Promise.all([
            import('./pass-lighting.js'),
            import('./pass-antilag.js'),
        ]);
        lightingModule = lMod;
        antiLagModule = aMod;

        bridge.registerPass('lighting', lMod.applyLightingPass);
        bridge.registerPass('antilag', aMod.applyAntiLagPass);

        const lightingResult = lMod.applyLightingPass(app, { page });
        lightingApplied = Boolean(lightingResult && lightingResult.applied);

        const antiLagResult = aMod.applyAntiLagPass(app, {
            page,
            quality: bridge._currentQuality,
        });

        // Plan 3: PBR Materials + Landscape passes (safe dynamic imports, skipped if ?nhuthatOff=1)
        let materialsResult = null;
        try {
            const mMod = await import('./pass-materials.js');
            materialsModule = mMod;
            if (typeof mMod.applyMaterialsPass === 'function') {
                bridge.registerPass('materials', mMod.applyMaterialsPass);
                materialsResult = mMod.applyMaterialsPass(app, { page });
            }
        } catch (err) {
            console.warn('[nhu-that-bridge] Optional pass-materials.js skipped:', err);
        }

        let landscapeResult = null;
        try {
            const lsMod = await import('./pass-landscape.js');
            landscapeModule = lsMod;
            if (typeof lsMod.applyLandscapePass === 'function') {
                bridge.registerPass('landscape', lsMod.applyLandscapePass);
                landscapeResult = lsMod.applyLandscapePass(app, { page });
            }
        } catch (err) {
            console.warn('[nhu-that-bridge] Optional pass-landscape.js skipped:', err);
        }

        // Plan 4: Subtle Cinematic PostFX + Shared Wind & Dust Motes Atmosphere
        let postFxResult = null;
        try {
            const pMod = await import('./pass-postfx.js');
            postFxModule = pMod;
            if (typeof pMod.applyPostFxPass === 'function') {
                bridge.registerPass('postfx', pMod.applyPostFxPass);
                postFxResult = pMod.applyPostFxPass(app, {
                    page,
                    quality: bridge._currentQuality,
                });
            }
        } catch (err) {
            console.warn('[nhu-that-bridge] Optional pass-postfx.js skipped:', err);
        }

        let atmosphereResult = null;
        try {
            const atMod = await import('./pass-atmosphere.js');
            atmosphereModule = atMod;
            if (typeof atMod.applyAtmospherePass === 'function') {
                bridge.registerPass('atmosphere', atMod.applyAtmospherePass);
                atmosphereResult = atMod.applyAtmospherePass(app, {
                    page,
                    quality: bridge._currentQuality,
                    enabled: bridge._currentQuality !== 'nhe',
                });
                if (
                    bridge._currentQuality === 'nhe' &&
                    typeof atMod.setAtmosphereEnabled === 'function'
                ) {
                    atMod.setAtmosphereEnabled(false);
                }
            }
        } catch (err) {
            console.warn('[nhu-that-bridge] Optional pass-atmosphere.js skipped:', err);
        }

        return {
            applied: lightingApplied,
            lighting: lightingResult,
            antiLag: antiLagResult,
            materials: materialsResult,
            landscape: landscapeResult,
            postFx: postFxResult,
            atmosphere: atmosphereResult,
        };
    } catch (err) {
        console.warn('[nhu-that-bridge] Failed to initialize Plan 2 passes:', err);
        return { applied: false, error: err instanceof Error ? err.message : String(err) };
    }
}

function ensurePlan2PassesStarted() {
    if (!plan2InitPromise) {
        plan2InitPromise = initPlan2Passes();
    }
    return plan2InitPromise;
}

async function runUrlAutomation(params) {
    const debugFlag = params.get('nhuthatDebug') === '1';
    const autoBench = params.get('nhuthatAutoBench') === '1';
    const camPreset = params.get('nhuthatCam');

    // Load benchmark hooks as early as possible when debugging or auto-benchmarking
    let benchLoadPromise = null;
    if (debugFlag || autoBench) {
        benchLoadPromise = bridge.loadBenchmark().catch((err) => {
            console.warn('[nhu-that-bridge] Failed to load debug/benchmark.js:', err);
            return null;
        });
    }

    if (!camPreset && !autoBench) {
        return;
    }

    const effectivePreset =
        camPreset || (document.getElementById('hb-canvas') ? 'hb-truoc-1' : 'truoc-1');

    await waitForSceneReady(effectivePreset, 20000);

    if (!isNhuThatOff()) {
        await ensurePlan2PassesStarted();
    }

    if (camPreset) {
        bridge.setCameraPreset(camPreset);
        await sleep(800);
        bridge.setCameraPreset(camPreset);
        if (document.body) {
            document.body.dataset.nhuthatCamReady = camPreset;
        }
    }

    if (autoBench) {
        await sleep(1200);
        if (benchLoadPromise) {
            await benchLoadPromise;
        } else {
            await bridge.loadBenchmark();
        }

        const benchApi = window.__NHU_THAT_BENCH__;
        if (!benchApi || typeof benchApi.run200Frames !== 'function') {
            console.warn('[nhu-that-bridge] __NHU_THAT_BENCH__ unavailable for autoBench');
            return;
        }

        const benchResult = await benchApi.run200Frames(effectivePreset);
        const engineInfo = bridge.getEngineInfo();
        const payload = {
            preset: effectivePreset,
            engineInfo,
            bench: benchResult,
            consoleErrors: benchApi.consoleErrors || [],
            failedRequests: benchApi.failedRequests || [],
            timestamp: new Date().toISOString(),
        };

        try {
            await fetch(`/__nhuthat_report?name=${encodeURIComponent(effectivePreset)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload, null, 2),
            });
        } catch (err) {
            console.warn('[nhu-that-bridge] Failed to POST benchmark report:', err);
        }

        if (document.body) {
            document.body.dataset.nhuthatBenchDone = effectivePreset;
            const existing = document.getElementById('nhuthat-bench-done');
            if (existing) existing.remove();
            const badge = document.createElement('div');
            badge.id = 'nhuthat-bench-done';
            badge.style.cssText =
                'position:fixed;bottom:4px;left:4px;z-index:99999;font:11px monospace;background:rgba(0,0,0,0.75);color:#4ade80;padding:2px 6px;border-radius:4px;pointer-events:none';
            badge.textContent = `DONE: ${effectivePreset} | ${benchResult.fps} FPS`;
            document.body.appendChild(badge);
        }
    }
}

try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('nhuthatDebug') === '1' || params.get('nhuthatAutoBench') === '1') {
        document.documentElement.classList.add('nhuthat-debug');
    }
    if (!isNhuThatOff()) {
        // Prompt 94: Silently sync existing Campus & House Builder quality selectors
        document.addEventListener('change', (ev) => {
            const el = ev.target;
            if (!el || typeof el.value !== 'string') return;
            const v = el.value.toLowerCase();
            if (el.id === 'v11-quality' || el.getAttribute('data-uni-input') === 'hostQualityTier') {
                const map = { low: 'nhe', lite: 'nhe', medium: 'vua', balanced: 'vua', high: 'dep', ultra: 'dep' };
                if (map[v] && typeof bridge.setQuality === 'function') {
                    bridge.setQuality(map[v]);
                }
            }
        });
        ensurePlan2PassesStarted().catch((err) => {
            console.warn('[nhu-that-bridge] Plan 2 pass startup error:', err);
        });
    }
    if (
        params.get('nhuthatDebug') === '1' ||
        params.get('nhuthatAutoBench') === '1' ||
        params.has('nhuthatCam')
    ) {
        runUrlAutomation(params).catch((err) => {
            console.warn('[nhu-that-bridge] URL automation error:', err);
        });
    }
} catch {
    // Ignore URL parsing issues
}

export default bridge;

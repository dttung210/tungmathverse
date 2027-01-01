/**
 * STEM x MathVerse — Nhu That Plan 4: Subtle Cinematic Grade & Camera Lens Pass
 * - Soft 11% 4-corner vignette + whisper-subtle warm-afternoon / cool-shadow sheen
 * - ZERO extra WebGL draw calls (GPU-composited pointer-events:none fixed overlays)
 * - Strictly z-index: 2 (ABOVE 3D canvas auto/0, BELOW #labels-layer(6)/#ui-root(12)/#hb-ui(20))
 * - Cleanly disabled on ?nhuthatOff=1 or quality 'nhe'
 * - Non-intrusive PlayCanvas camera FOV inspection (only clamps extreme > 62 deg or < 24 deg)
 */

const VIGNETTE_ID = 'nhuthat-cine-grade';
const SHEEN_ID = 'nhuthat-cine-sheen';

const FOV_MIN_DEG = 24;
const FOV_MAX_DEG = 62;

const QUALITY_SETTINGS = Object.freeze({
    dep: Object.freeze({
        enabled: true,
        vignetteOpacity: '1',
        sheenOpacity: '0.12',
    }),
    vua: Object.freeze({
        enabled: true,
        vignetteOpacity: '1',
        sheenOpacity: '0.12',
    }),
    nhe: Object.freeze({
        enabled: false,
        vignetteOpacity: '0',
        sheenOpacity: '0',
    }),
});

let currentQuality = 'vua';

let postFxStats = {
    applied: false,
    enabled: false,
    page: null,
    quality: 'vua',
    overlayInjected: false,
    sheenInjected: false,
    overlayZIndex: 2,
    extraDrawCalls: 0,
    camerasInspected: 0,
    activeCameraName: null,
    fovBefore: null,
    fovAfter: null,
    fovClamped: false,
    timestamp: null,
};

function isNhuThatDisabled() {
    try {
        if (document.documentElement && document.documentElement.classList.contains('nhuthat-off')) {
            return true;
        }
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

function removeOverlays() {
    const vig = document.getElementById(VIGNETTE_ID);
    if (vig) vig.remove();
    const sheen = document.getElementById(SHEEN_ID);
    if (sheen) sheen.remove();
}

function ensureOverlays() {
    if (!document.body) return { vig: null, sheen: null };

    let vig = document.getElementById(VIGNETTE_ID);
    if (!vig) {
        vig = document.createElement('div');
        vig.id = VIGNETTE_ID;
        vig.setAttribute('aria-hidden', 'true');
        vig.style.cssText = [
            'position:fixed',
            'inset:0',
            'z-index:2',
            'pointer-events:none',
            'background:radial-gradient(ellipse at center, rgba(0,0,0,0) 60%, rgba(16,22,32,0.14) 100%)',
            'opacity:1',
            'transition:opacity 0.25s ease',
        ].join(';');
        document.body.appendChild(vig);
    }

    // Separate root-context sibling so mix-blend-mode: soft-light blends directly
    // against the 3D WebGL canvas behind z-index: 2 without touching #ui-root/#hb-ui.
    let sheen = document.getElementById(SHEEN_ID);
    if (!sheen) {
        sheen = document.createElement('div');
        sheen.id = SHEEN_ID;
        sheen.setAttribute('aria-hidden', 'true');
        sheen.style.cssText = [
            'position:fixed',
            'inset:0',
            'z-index:2',
            'pointer-events:none',
            'background:linear-gradient(180deg, rgba(255,214,158,1) 0%, rgba(255,232,196,0.35) 38%, rgba(186,214,242,0.22) 72%, rgba(128,168,214,0.85) 100%)',
            'mix-blend-mode:soft-light',
            'opacity:0.12',
            'transition:opacity 0.25s ease',
        ].join(';');
        document.body.appendChild(sheen);
    }

    return { vig, sheen };
}

function applyOverlayState(tier) {
    const normalized = normalizeQuality(tier);
    currentQuality = normalized;

    if (isNhuThatDisabled()) {
        removeOverlays();
        postFxStats.enabled = false;
        postFxStats.quality = normalized;
        postFxStats.overlayInjected = false;
        postFxStats.sheenInjected = false;
        return { ok: false, skipped: true, reason: 'nhuthatOff=1' };
    }

    const cfg = QUALITY_SETTINGS[normalized] || QUALITY_SETTINGS.vua;
    const { vig, sheen } = ensureOverlays();

    if (vig) {
        vig.style.display = cfg.enabled ? 'block' : 'none';
        vig.style.opacity = cfg.vignetteOpacity;
    }
    if (sheen) {
        sheen.style.display = cfg.enabled ? 'block' : 'none';
        sheen.style.opacity = cfg.sheenOpacity;
    }

    postFxStats.enabled = cfg.enabled;
    postFxStats.quality = normalized;
    postFxStats.overlayInjected = Boolean(vig);
    postFxStats.sheenInjected = Boolean(sheen);
    postFxStats.timestamp = new Date().toISOString();

    return {
        ok: true,
        quality: normalized,
        enabled: cfg.enabled,
    };
}

function inspectCameraFov(app) {
    const result = {
        camerasInspected: 0,
        activeCameraName: null,
        fovBefore: null,
        fovAfter: null,
        fovClamped: false,
    };

    if (!app || !app.root || typeof app.root.findComponents !== 'function') {
        return result;
    }

    try {
        const cameras = app.root.findComponents('camera') || [];
        result.camerasInspected = cameras.length;

        const activeCam =
            cameras.find((c) => c && c.enabled && c.entity && c.entity.enabled) ||
            cameras[0] ||
            null;

        if (!activeCam) return result;

        result.activeCameraName = (activeCam.entity && activeCam.entity.name) || 'camera';

        if (typeof activeCam.fov === 'number' && Number.isFinite(activeCam.fov)) {
            const before = activeCam.fov;
            result.fovBefore = before;
            let after = before;

            // Only gently clamp extreme FOV values; never fight normal zoom/orbit.
            if (before > FOV_MAX_DEG) {
                after = FOV_MAX_DEG;
                activeCam.fov = after;
                result.fovClamped = true;
            } else if (before < FOV_MIN_DEG) {
                after = FOV_MIN_DEG;
                activeCam.fov = after;
                result.fovClamped = true;
            }

            result.fovAfter = after;
        }
    } catch {
        // Non-fatal read-only / clamp fallback
    }

    return result;
}

export function setPostFxQuality(tier) {
    return applyOverlayState(tier);
}

export function getPostFxStats() {
    return { ...postFxStats };
}

export function applyPostFxPass(app, opts = {}) {
    if (isNhuThatDisabled()) {
        removeOverlays();
        postFxStats = {
            ...postFxStats,
            applied: false,
            enabled: false,
            overlayInjected: false,
            sheenInjected: false,
            timestamp: new Date().toISOString(),
        };
        return { applied: false, skipped: true, reason: 'nhuthatOff=1' };
    }

    const page = detectPage(opts);
    const tier = normalizeQuality(opts.quality || currentQuality);

    applyOverlayState(tier);
    const camInfo = inspectCameraFov(app);

    postFxStats = {
        ...postFxStats,
        applied: true,
        page,
        quality: tier,
        overlayZIndex: 2,
        extraDrawCalls: 0,
        camerasInspected: camInfo.camerasInspected,
        activeCameraName: camInfo.activeCameraName,
        fovBefore: camInfo.fovBefore,
        fovAfter: camInfo.fovAfter,
        fovClamped: camInfo.fovClamped,
        timestamp: new Date().toISOString(),
    };

    return getPostFxStats();
}

export default {
    applyPostFxPass,
    setPostFxQuality,
    getPostFxStats,
};

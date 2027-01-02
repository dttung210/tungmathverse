/**
 * STEM x MathVerse — Nhu That Plan 3: PBR Materials & Procedural Roughness Pass
 * - Generates ONE shared 512x512 tileable procedural roughnessNoise Texture in RAM (0 network, 0 extra draw calls)
 * - Classifies PlayCanvas StandardMaterials by entity/ancestor/material name & properties:
 *   * Avatar / Doraemon: Smooth Pixar/Stand-By-Me semi-gloss (clearCoat 0.35, clearCoatGloss 0.88, gloss 0.58)
 *   * Glass / Windows: Fresnel afternoon sky reflection (gloss 0.92, metalness 0.12, reflectivity 1.0)
 *   * Metal / Lamps / Bollards / Frames: metalness 0.82, gloss 0.72 (reflects golden HDRI)
 *   * Wood / Benches / Pergola: metalness 0.0, gloss 0.34 + subtle roughness noise
 *   * Ground / Plaza / Tile / Concrete / Wall / Roof: subtle procedural glossMap + balanced gloss
 * - Skips grass/foliage (owned by pass-landscape.js) and emissive UI/signboard/grid-line materials
 * - Idempotent (_nhuthatPbrDone = true) + 1 soft re-apply after 2.5s for async-loaded props
 */

const REAPPLY_DELAY_MS = 2500;
const NOISE_TEXTURE_SIZE = 512;

// PlayCanvas Texture numeric constants (identical across PlayCanvas v1 & v2, no window.pc needed)
const PC_ADDRESS_REPEAT = 0;
const PC_FILTER_LINEAR = 1;
const PC_FILTER_LINEAR_MIPMAP_LINEAR = 5;

// Ownership & safety skip patterns
const LANDSCAPE_EN_RE = /grass|lawn|turf|meadow|tree|leaf|leaves|foliage|canopy|bush|shrub/i;
const LANDSCAPE_VN_TOKENS = new Set(['co', 'cay', 'la', 'tan']);

const SKIP_UI_RE =
    /sign|board|banner|text|label|billboard|screen|poster|badge|icon|blueprint|wireframe|marker|highlight|cursor|gizmo|skydome|sky_dome|cloud|hud/i;
const SKIP_UI_VN_TOKENS = new Set(['bien', 'bang', 'chu']);

const GRID_LOT_RE = /grid|lot|blueprint|canvas_grid|floor_grid/i;

// Material classification patterns
const AVATAR_RE = /avatar|doraemon|stem_bot|player|character|nhan_vat/i;
const GLASS_RE = /glass|window|cua_kinh|windshield|pane|glaze/i;
const GLASS_VN_TOKENS = new Set(['kinh']);

const METAL_RE =
    /lamp|pole|bollard|metal|steel|iron|rail|frame|khung|chrome|alum|brass|copper|fence|gate|post|lantern|street_light/i;
const METAL_VN_TOKENS = new Set(['den']);

const WOOD_RE = /wood|bench|pergola|beam|timber|plank|deck|lumber|oak|pine|mahogany/i;
const WOOD_VN_TOKENS = new Set(['ghe', 'go']);

const STONE_TILE_RE = /plaza|ground|tile|paving|stone|walk|path|road|marble|granite|curb|step|stair|cobble|flagstone/i;
const STONE_TILE_VN_TOKENS = new Set(['san', 'gach']);

const CONCRETE_WALL_ROOF_RE = /concrete|wall|roof|pillar|column|floor|brick|facade|building|house|slab|cement|plaster/i;
const CONCRETE_WALL_ROOF_VN_TOKENS = new Set(['tuong', 'mai', 'cot', 'nha']);

let cachedNoiseDevice = null;
let cachedNoiseTexture = null;
let reapplyTimerId = null;

let lastMaterialsState = {
    applied: false,
    page: null,
    reapplyCount: 0,
    noiseTextureReady: false,
    noiseTextureSize: NOISE_TEXTURE_SIZE,
    totalScanned: 0,
    totalModified: 0,
    skipped: 0,
    byCategory: {
        avatar: 0,
        glass: 0,
        metal: 0,
        wood: 0,
        stoneTile: 0,
        concreteWallRoof: 0,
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

function detectPage(opts) {
    if (opts && (opts.page === 'campus' || opts.page === 'house-builder')) {
        return opts.page;
    }
    if (window.__HOUSE_BUILDER__ || document.getElementById('hb-canvas')) {
        return 'house-builder';
    }
    return 'campus';
}

function tokenizeName(str) {
    if (!str) return [];
    return str
        .toLowerCase()
        .replace(/([a-z])([A-Z])/g, '$1_$2')
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
}

function hasAnyToken(tokens, tokenSet) {
    for (let i = 0; i < tokens.length; i += 1) {
        if (tokenSet.has(tokens[i])) return true;
    }
    return false;
}

function getEntityContextName(entity, mat) {
    const parts = [];
    if (mat && mat.name) parts.push(String(mat.name));
    let cur = entity;
    let depth = 0;
    while (cur && depth < 5) {
        if (cur.name) parts.push(String(cur.name));
        cur = cur.parent || null;
        depth += 1;
    }
    return parts.join(' ');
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

/**
 * Deterministic fast PRNG (Mulberry32) for repeatable procedural noise.
 */
function createPrng(seed) {
    let a = seed >>> 0;
    return function next() {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function buildPeriodicGrid(gridSize, rand) {
    const grid = new Float32Array(gridSize * gridSize);
    for (let i = 0; i < grid.length; i += 1) {
        grid[i] = rand();
    }
    return grid;
}

function samplePeriodicNoise(grid, gridSize, u, v) {
    const fx = u * gridSize;
    const fy = v * gridSize;
    const x0 = Math.floor(fx) % gridSize;
    const y0 = Math.floor(fy) % gridSize;
    const x1 = (x0 + 1) % gridSize;
    const y1 = (y0 + 1) % gridSize;

    let tx = fx - Math.floor(fx);
    let ty = fy - Math.floor(fy);
    // Smoothstep curve for organic interpolation
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);

    const v00 = grid[y0 * gridSize + x0];
    const v10 = grid[y0 * gridSize + x1];
    const v01 = grid[y1 * gridSize + x0];
    const v11 = grid[y1 * gridSize + x1];

    const vx0 = v00 + (v10 - v00) * tx;
    const vx1 = v01 + (v11 - v01) * tx;
    return vx0 + (vx1 - vx0) * ty;
}

function createNoiseCanvas(size) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const rand = createPrng(0x5eed2027);
    const largeGrid = buildPeriodicGrid(16, rand);
    const fineGrid = buildPeriodicGrid(64, rand);

    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;

    const invSize = 1 / size;
    let idx = 0;
    for (let y = 0; y < size; y += 1) {
        const v = y * invSize;
        for (let x = 0; x < size; x += 1) {
            const u = x * invSize;
            // 2-layer large + fine tileable value noise mapped to ~0.35..0.85
            const nLarge = samplePeriodicNoise(largeGrid, 16, u, v);
            const nFine = samplePeriodicNoise(fineGrid, 64, u, v);
            const combined = nLarge * 0.65 + nFine * 0.35;
            const value = 0.35 + combined * 0.5;
            const byte = Math.max(0, Math.min(255, Math.round(value * 255)));

            data[idx] = byte;
            data[idx + 1] = byte;
            data[idx + 2] = byte;
            data[idx + 3] = 255;
            idx += 4;
        }
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas;
}

function findPlayCanvasTextureConstructor(app, materials) {
    try {
        if (window.pc && typeof window.pc.Texture === 'function') {
            return window.pc.Texture;
        }
    } catch {
        // Ignore
    }

    const textureSlots = ['diffuseMap', 'normalMap', 'glossMap', 'aoMap', 'emissiveMap', 'opacityMap', 'metalnessMap'];
    for (const mat of materials) {
        if (!mat) continue;
        for (const slot of textureSlots) {
            const tex = mat[slot];
            if (tex && typeof tex.setSource === 'function' && typeof tex.constructor === 'function') {
                return tex.constructor;
            }
        }
    }

    try {
        const scene = app && app.scene;
        if (scene) {
            for (const candidate of [scene.skybox, scene.envAtlas]) {
                if (candidate && typeof candidate.setSource === 'function' && typeof candidate.constructor === 'function') {
                    return candidate.constructor;
                }
            }
        }
    } catch {
        // Ignore
    }

    try {
        const assets = app && app.assets && app.assets._assets;
        if (Array.isArray(assets)) {
            for (const asset of assets) {
                if (asset && asset.type === 'texture' && asset.resource && typeof asset.resource.setSource === 'function') {
                    return asset.resource.constructor;
                }
            }
        }
    } catch {
        // Ignore
    }

    return null;
}

function getOrCreateRoughnessNoiseTexture(app, materials) {
    const device = app && app.graphicsDevice;
    if (!device) return null;

    if (cachedNoiseTexture && cachedNoiseDevice === device) {
        return cachedNoiseTexture;
    }

    const TextureCtor = findPlayCanvasTextureConstructor(app, materials);
    if (!TextureCtor) return null;

    const canvas = createNoiseCanvas(NOISE_TEXTURE_SIZE);
    if (!canvas) return null;

    try {
        const tex = new TextureCtor(device, {
            width: NOISE_TEXTURE_SIZE,
            height: NOISE_TEXTURE_SIZE,
            mipmaps: true,
            minFilter: PC_FILTER_LINEAR_MIPMAP_LINEAR,
            magFilter: PC_FILTER_LINEAR,
            addressU: PC_ADDRESS_REPEAT,
            addressV: PC_ADDRESS_REPEAT,
            anisotropy: Math.min(4, Number(device.maxAnisotropy || 1)),
        });
        tex.name = 'nhuthat-roughness-noise-512';
        tex.setSource(canvas);

        cachedNoiseDevice = device;
        cachedNoiseTexture = tex;
        return tex;
    } catch (err) {
        console.warn('[nhu-that/pass-materials] Could not create procedural roughness texture:', err);
        return null;
    }
}

function isStandardLikeMaterial(mat) {
    if (!mat || typeof mat !== 'object') return false;
    return 'gloss' in mat && 'useMetalness' in mat && typeof mat.update === 'function';
}

function isEmissiveOrUnlit(mat) {
    if (mat.useLighting === false) return true;
    if (mat.emissiveMap) return true;
    const em = mat.emissive;
    const emIntensity = typeof mat.emissiveIntensity === 'number' ? mat.emissiveIntensity : 1;
    if (em && emIntensity > 0.35) {
        const sum = Number(em.r || 0) + Number(em.g || 0) + Number(em.b || 0);
        if (sum > 0.45) return true;
    }
    return false;
}

function isBrightSaturatedGreen(mat) {
    const diff = mat && mat.diffuse;
    if (!diff) return false;
    const r = Number(diff.r ?? 0);
    const g = Number(diff.g ?? 0);
    const b = Number(diff.b ?? 0);
    return g > 0.45 && g > r * 1.25 && g > b * 1.35;
}

function isLandscapeOwned(contextName, tokens, mat) {
    if (LANDSCAPE_EN_RE.test(contextName) || hasAnyToken(tokens, LANDSCAPE_VN_TOKENS)) {
        return true;
    }
    // Avoid touching neon grass/foliage materials owned by pass-landscape.js
    if (isBrightSaturatedGreen(mat) && !AVATAR_RE.test(contextName) && !GLASS_RE.test(contextName)) {
        return true;
    }
    return false;
}

function setGlossMapTiling(mat, u, v) {
    try {
        if (mat.glossMapTiling && typeof mat.glossMapTiling.set === 'function') {
            mat.glossMapTiling.set(u, v);
        }
    } catch {
        // Ignore
    }
}

function applyRoughnessNoiseIfFree(mat, noiseTex, tileU, tileV) {
    if (!noiseTex || mat.glossMap) return false;
    mat.glossMap = noiseTex;
    if ('glossMapChannel' in mat) mat.glossMapChannel = 'r';
    if ('glossInvert' in mat) mat.glossInvert = false;
    setGlossMapTiling(mat, tileU, tileV);
    return true;
}

function classifyAndApplyMaterial(mat, entity, noiseTex, page) {
    const contextName = getEntityContextName(entity, mat);
    const tokens = tokenizeName(contextName);

    // 0. Skip landscape/foliage (owned by @ground-foliage) and UI/signboard/emissive materials
    if (isLandscapeOwned(contextName, tokens, mat)) {
        return { modified: false, reason: 'landscape-owned' };
    }
    if (SKIP_UI_RE.test(contextName) || hasAnyToken(tokens, SKIP_UI_VN_TOKENS)) {
        return { modified: false, reason: 'ui-signboard' };
    }
    if (isEmissiveOrUnlit(mat)) {
        return { modified: false, reason: 'emissive-unlit' };
    }

    // 1. Avatar / Doraemon: Smooth Pixar/Stand-By-Me semi-gloss (keep exact Doraemon blue!)
    if (AVATAR_RE.test(contextName)) {
        mat.useMetalness = true;
        mat.metalness = 0.02;
        mat.gloss = 0.58;
        if ('clearCoat' in mat) mat.clearCoat = 0.35;
        if ('clearCoatGloss' in mat) mat.clearCoatGloss = 0.88;
        return { modified: true, category: 'avatar' };
    }

    // 2. Glass / Windows: Fresnel afternoon sky reflection
    const isTransparentGlass =
        typeof mat.opacity === 'number' &&
        mat.opacity < 0.92 &&
        mat.opacity > 0.05 &&
        !GRID_LOT_RE.test(contextName);

    if (GLASS_RE.test(contextName) || hasAnyToken(tokens, GLASS_VN_TOKENS) || isTransparentGlass) {
        mat.useMetalness = true;
        mat.metalness = 0.12;
        mat.gloss = 0.92;
        if ('reflectivity' in mat) mat.reflectivity = 1.0;

        // Deepen overly pale cyan tint slightly for realistic architectural glass
        const diff = mat.diffuse;
        if (diff && !mat.diffuseMap) {
            const r = Number(diff.r ?? 1);
            const g = Number(diff.g ?? 1);
            const b = Number(diff.b ?? 1);
            if (b > 0.72 && g > 0.72 && r < 0.88) {
                mat.diffuse = makeColorLike(diff, r * 0.78, g * 0.84, b * 0.9, diff.a ?? 1);
            }
        }
        return { modified: true, category: 'glass' };
    }

    // 3. Metal / Lamps / Bollards / Frames: reflects golden HDRI instead of flat black
    if (METAL_RE.test(contextName) || hasAnyToken(tokens, METAL_VN_TOKENS)) {
        mat.useMetalness = true;
        mat.metalness = 0.82;
        mat.gloss = 0.72;
        if ('reflectivity' in mat) mat.reflectivity = 1.0;

        // Lift dead-black metal slightly to dark charcoal so HDRI specular reads clearly
        const diff = mat.diffuse;
        if (diff && !mat.diffuseMap) {
            const r = Number(diff.r ?? 0);
            const g = Number(diff.g ?? 0);
            const b = Number(diff.b ?? 0);
            if (r < 0.08 && g < 0.08 && b < 0.08) {
                mat.diffuse = makeColorLike(diff, 0.14, 0.15, 0.17, diff.a ?? 1);
            }
        }
        return { modified: true, category: 'metal' };
    }

    // 4. Wood / Benches / Pergola: warm matte wood with subtle roughness noise
    if (WOOD_RE.test(contextName) || hasAnyToken(tokens, WOOD_VN_TOKENS)) {
        mat.useMetalness = true;
        mat.metalness = 0.0;
        mat.gloss = 0.34;
        applyRoughnessNoiseIfFree(mat, noiseTex, 2, 2);
        return { modified: true, category: 'wood' };
    }

    // 5. Ground / Plaza / Tile / Stone / Concrete / Wall / Roof / Pillar
    const isStoneTile = STONE_TILE_RE.test(contextName) || hasAnyToken(tokens, STONE_TILE_VN_TOKENS);
    const isConcreteWallRoof =
        CONCRETE_WALL_ROOF_RE.test(contextName) || hasAnyToken(tokens, CONCRETE_WALL_ROOF_VN_TOKENS);

    if (isStoneTile || isConcreteWallRoof) {
        // Protect House Builder white-blue blueprint grid texture on ground/lot
        if (page === 'house-builder' && (GRID_LOT_RE.test(contextName) || (isStoneTile && mat.diffuseMap))) {
            return { modified: false, reason: 'hb-blueprint-grid' };
        }

        mat.useMetalness = true;
        mat.metalness = 0.0;

        if (isStoneTile) {
            const appliedNoise = applyRoughnessNoiseIfFree(mat, noiseTex, 4, 4);
            // With glossMap in 0.35..0.85, base gloss 0.42 yields effective gloss ~0.15..0.36
            mat.gloss = appliedNoise ? 0.42 : 0.32;
            return { modified: true, category: 'stoneTile' };
        }

        const appliedNoise = applyRoughnessNoiseIfFree(mat, noiseTex, 3, 3);
        mat.gloss = appliedNoise ? 0.28 : 0.2;
        return { modified: true, category: 'concreteWallRoof' };
    }

    return { modified: false, reason: 'unclassified' };
}

function applyMaterialsOnce(app, opts = {}) {
    if (!app || !app.root || typeof app.root.findComponents !== 'function') {
        return { applied: false, reason: 'no-playcanvas-app' };
    }

    const page = detectPage(opts);
    const comps = [
        ...(app.root.findComponents('render') || []),
        ...(app.root.findComponents('model') || []),
    ];

    // Collect unique materials mapped to their primary entity
    const uniqueMatEntries = new Map();
    for (const comp of comps) {
        if (!comp || !comp.entity) continue;
        const meshInstances = comp.meshInstances || [];
        for (const mi of meshInstances) {
            const mat = mi && mi.material;
            if (!mat) continue;
            if (!uniqueMatEntries.has(mat)) {
                uniqueMatEntries.set(mat, comp.entity);
            }
        }
    }

    const allMaterials = Array.from(uniqueMatEntries.keys());
    const noiseTex = getOrCreateRoughnessNoiseTexture(app, allMaterials);

    const byCategory = { ...lastMaterialsState.byCategory };
    let scannedNow = 0;
    let modifiedNow = 0;
    let skippedNow = 0;

    for (const [mat, entity] of uniqueMatEntries.entries()) {
        if (mat._nhuthatPbrDone || mat._nhuthatLandscapeDone) continue;
        scannedNow += 1;

        if (!isStandardLikeMaterial(mat)) {
            skippedNow += 1;
            continue;
        }

        try {
            const res = classifyAndApplyMaterial(mat, entity, noiseTex, page);
            if (res.modified) {
                mat._nhuthatPbrDone = true;
                mat._nhuthatPbrCategory = res.category;
                mat.update();
                modifiedNow += 1;
                if (res.category && typeof byCategory[res.category] === 'number') {
                    byCategory[res.category] += 1;
                }
            } else {
                skippedNow += 1;
            }
        } catch (err) {
            skippedNow += 1;
            console.warn('[nhu-that/pass-materials] Skipped material due to error:', err);
        }
    }

    lastMaterialsState = {
        applied: true,
        page,
        reapplyCount: (lastMaterialsState.reapplyCount || 0) + 1,
        noiseTextureReady: Boolean(noiseTex),
        noiseTextureSize: NOISE_TEXTURE_SIZE,
        totalScanned: (lastMaterialsState.totalScanned || 0) + scannedNow,
        totalModified: (lastMaterialsState.totalModified || 0) + modifiedNow,
        skipped: (lastMaterialsState.skipped || 0) + skippedNow,
        byCategory,
        timestamp: new Date().toISOString(),
    };

    return lastMaterialsState;
}

export function clearMaterialsTimers() {
    if (reapplyTimerId !== null) {
        clearTimeout(reapplyTimerId);
        reapplyTimerId = null;
    }
}

export function getMaterialsStats() {
    return {
        ...lastMaterialsState,
        byCategory: { ...lastMaterialsState.byCategory },
    };
}

export function applyMaterialsPass(app, opts = {}) {
    if (isNhuThatDisabled()) {
        return { applied: false, skipped: true, reason: 'nhuthatOff=1' };
    }
    if (!app) {
        return { applied: false, reason: 'no-playcanvas-app' };
    }

    const result = applyMaterialsOnce(app, opts);

    // Schedule 1 soft idempotent re-apply after 2.5s for async-loaded props/GLBs
    if (opts.scheduleReapply !== false) {
        clearMaterialsTimers();
        reapplyTimerId = setTimeout(() => {
            reapplyTimerId = null;
            if (isNhuThatDisabled()) return;
            try {
                applyMaterialsOnce(app, { ...opts, scheduleReapply: false });
            } catch (err) {
                console.warn('[nhu-that/pass-materials] Delayed re-apply skipped:', err);
            }
        }, REAPPLY_DELAY_MS);
    }

    return result;
}

export default applyMaterialsPass;

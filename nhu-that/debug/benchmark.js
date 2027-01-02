/**
 * STEM x MathVerse — Nhu That Debug Benchmark (Plan 1)
 * Loaded only on ?nhuthatDebug=1 or window.__NHU_THAT__.loadBenchmark().
 */

const consoleErrors = [];
const failedRequests = [];

let hooksInstalled = false;

function installErrorHooks() {
    if (hooksInstalled) return;
    hooksInstalled = true;

    const origConsoleError = console.error.bind(console);
    console.error = (...args) => {
        try {
            consoleErrors.push({
                time: Date.now(),
                message: args
                    .map((a) => {
                        if (a instanceof Error) return a.stack || a.message;
                        if (typeof a === 'string') return a;
                        try {
                            return JSON.stringify(a);
                        } catch {
                            return String(a);
                        }
                    })
                    .join(' '),
            });
        } catch {
            // Never break console.error
        }
        return origConsoleError(...args);
    };

    window.addEventListener(
        'error',
        (event) => {
            const target = event.target;
            if (target && target !== window && (target.src || target.href)) {
                failedRequests.push({
                    time: Date.now(),
                    type: 'resource',
                    tagName: target.tagName || 'UNKNOWN',
                    url: target.src || target.href,
                    status: 0,
                });
            } else if (event.message) {
                consoleErrors.push({
                    time: Date.now(),
                    message: `Uncaught error: ${event.message}`,
                });
            }
        },
        true
    );

    window.addEventListener('unhandledrejection', (event) => {
        const reason = event.reason;
        consoleErrors.push({
            time: Date.now(),
            message: `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`,
        });
    });

    if (typeof window.fetch === 'function') {
        const origFetch = window.fetch.bind(window);
        window.fetch = async (...args) => {
            const reqUrl =
                typeof args[0] === 'string'
                    ? args[0]
                    : args[0] && typeof args[0].url === 'string'
                      ? args[0].url
                      : String(args[0]);
            try {
                const res = await origFetch(...args);
                if (!res.ok) {
                    failedRequests.push({
                        time: Date.now(),
                        type: 'fetch',
                        url: res.url || reqUrl,
                        status: res.status,
                        statusText: res.statusText,
                    });
                }
                return res;
            } catch (err) {
                failedRequests.push({
                    time: Date.now(),
                    type: 'fetch',
                    url: reqUrl,
                    status: 0,
                    error: err instanceof Error ? err.message : String(err),
                });
                throw err;
            }
        };
    }
}

installErrorHooks();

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

function primitiveTriangleCount(gl, mode, count) {
    if (!count || count <= 0) return 0;
    if (mode === gl.TRIANGLES) return Math.floor(count / 3);
    if (mode === gl.TRIANGLE_STRIP || mode === gl.TRIANGLE_FAN) return Math.max(0, count - 2);
    return 0;
}

function attachTemporaryGlCounters(gl) {
    if (!gl) return null;
    const state = {
        drawCalls: 0,
        triangles: 0,
        restore() {},
    };

    const origDrawElements = gl.drawElements;
    const origDrawArrays = gl.drawArrays;
    const origDrawElementsInstanced = gl.drawElementsInstanced;
    const origDrawArraysInstanced = gl.drawArraysInstanced;

    if (typeof origDrawElements === 'function') {
        gl.drawElements = function (mode, count, type, offset) {
            state.drawCalls += 1;
            state.triangles += primitiveTriangleCount(gl, mode, count);
            return origDrawElements.call(this, mode, count, type, offset);
        };
    }
    if (typeof origDrawArrays === 'function') {
        gl.drawArrays = function (mode, first, count) {
            state.drawCalls += 1;
            state.triangles += primitiveTriangleCount(gl, mode, count);
            return origDrawArrays.call(this, mode, first, count);
        };
    }
    if (typeof origDrawElementsInstanced === 'function') {
        gl.drawElementsInstanced = function (mode, count, type, offset, instanceCount) {
            state.drawCalls += 1;
            state.triangles += primitiveTriangleCount(gl, mode, count) * Math.max(1, instanceCount || 1);
            return origDrawElementsInstanced.call(this, mode, count, type, offset, instanceCount);
        };
    }
    if (typeof origDrawArraysInstanced === 'function') {
        gl.drawArraysInstanced = function (mode, first, count, instanceCount) {
            state.drawCalls += 1;
            state.triangles += primitiveTriangleCount(gl, mode, count) * Math.max(1, instanceCount || 1);
            return origDrawArraysInstanced.call(this, mode, first, count, instanceCount);
        };
    }

    state.restore = () => {
        if (origDrawElements) gl.drawElements = origDrawElements;
        if (origDrawArrays) gl.drawArrays = origDrawArrays;
        if (origDrawElementsInstanced) gl.drawElementsInstanced = origDrawElementsInstanced;
        if (origDrawArraysInstanced) gl.drawArraysInstanced = origDrawArraysInstanced;
    };

    return state;
}

function percentile(sorted, p) {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
}

function round2(n) {
    return Math.round(n * 100) / 100;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run200Frames(cameraName) {
    const TOTAL_FRAMES = 200;

    if (cameraName && window.__NHU_THAT__ && typeof window.__NHU_THAT__.setCameraPreset === 'function') {
        window.__NHU_THAT__.setCameraPreset(cameraName);
    }

    await sleep(500);

    const canvas = getActiveCanvas();
    const gl = getWebGLContext(canvas);
    const app = getPlayCanvasApp(canvas);
    const pixelBuf = new Uint8Array(4);

    let syncMethod = 'raf-only';
    let canReadPixels = false;
    if (gl && typeof gl.readPixels === 'function') {
        try {
            gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixelBuf);
            canReadPixels = true;
            syncMethod = 'readPixels';
        } catch {
            canReadPixels = false;
            syncMethod = 'raf-only';
        }
    }

    const glCounter = attachTemporaryGlCounters(gl);
    const frameTimes = [];
    const drawCallSamples = [];
    const triangleSamples = [];

    try {
        await new Promise((resolve) => {
            let count = 0;
            let lastTs = 0;

            function step(now) {
                if (canReadPixels && gl) {
                    try {
                        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixelBuf);
                    } catch {
                        canReadPixels = false;
                        syncMethod = 'raf-only';
                    }
                }

                const frameDoneTs = performance.now();
                if (lastTs > 0) {
                    frameTimes.push(frameDoneTs - lastTs);

                    let dc = null;
                    let tris = null;
                    if (app && app.stats) {
                        dc = app.stats.drawCalls?.total ?? null;
                        tris = app.stats.frame?.triangles ?? null;
                    }
                    if ((dc === null || dc === 0) && glCounter && glCounter.drawCalls > 0) {
                        dc = glCounter.drawCalls;
                    }
                    if ((tris === null || tris === 0) && glCounter && glCounter.triangles > 0) {
                        tris = glCounter.triangles;
                    }
                    if (dc !== null) drawCallSamples.push(dc);
                    if (tris !== null) triangleSamples.push(tris);
                }

                if (glCounter) {
                    glCounter.drawCalls = 0;
                    glCounter.triangles = 0;
                }

                lastTs = frameDoneTs;
                count += 1;

                if (count <= TOTAL_FRAMES) {
                    requestAnimationFrame(step);
                } else {
                    resolve();
                }
            }

            requestAnimationFrame(step);
        });
    } finally {
        if (glCounter) {
            glCounter.restore();
        }
    }

    const sorted = [...frameTimes].sort((a, b) => a - b);
    const medianMs = round2(percentile(sorted, 50));
    const p95Ms = round2(percentile(sorted, 95));
    const minMs = round2(sorted[0] || 0);
    const maxMs = round2(sorted[sorted.length - 1] || 0);
    const avgMs = round2(frameTimes.reduce((s, v) => s + v, 0) / (frameTimes.length || 1));
    const fps = medianMs > 0 ? round2(1000 / medianMs) : 0;

    const sortedDc = [...drawCallSamples].sort((a, b) => a - b);
    const sortedTris = [...triangleSamples].sort((a, b) => a - b);

    const drawCalls = sortedDc.length ? Math.round(percentile(sortedDc, 50)) : null;
    const triangles = sortedTris.length ? Math.round(percentile(sortedTris, 50)) : null;

    return {
        camera: cameraName || null,
        frames: frameTimes.length,
        syncMethod,
        medianMs,
        p95Ms,
        avgMs,
        minMs,
        maxMs,
        fps,
        drawCalls,
        triangles,
        consoleErrorCount: consoleErrors.length,
        failedRequestCount: failedRequests.length,
        timestamp: new Date().toISOString(),
    };
}

const bench = {
    consoleErrors,
    failedRequests,
    run200Frames,
    resetErrors() {
        consoleErrors.length = 0;
        failedRequests.length = 0;
    },
};

window.__NHU_THAT_BENCH__ = bench;

export default bench;

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import { showToast, Toasts } from "@webpack/common";

interface DesktopInput {
    id: string;
    stream: MediaStream;
    destroy(): void;
}

interface DesktopSource {
    desktopDescription?: { id: string; soundboardStudioAudio?: boolean; };
    quality?: { resolution?: number; frameRate?: number; };
}

interface DesktopEngine {
    connections: Set<StreamConnection>;
    desktopInputPool: {
        pool: Record<string, DesktopInput>;
        acquire(constraints: Record<string, unknown>, audio: boolean): Promise<DesktopInput>;
        get(id: string): DesktopInput | undefined;
    };
    setGoLiveSource(source: DesktopSource | null, context: string): void;
    handleDesktopSourceEnd(): void;
}

interface DesktopCaptureBridge {
    getDesktopCaptureSources(options: { types: string[]; thumbnailSize: { width: number; height: number; }; }): Promise<{ id: string; }[]>;
}

interface CaptureState {
    sourceId: string;
    source: DesktopSource;
    audio: boolean;
    revision: number;
    engine: DesktopEngine;
    connection: StreamConnection;
    input?: DesktopInput;
    pending?: Promise<void>;
}

interface StreamConnection { context: string; userId: string; streamUserId?: string; }

const logger = new Logger("SoundboardStudioVideo");
const captures = new WeakMap<DesktopEngine, CaptureState>();
const activeCaptures = new Set<CaptureState>();
const forwarded = new WeakSet<DesktopSource>();
const selectionKey = "soundboardStudioDesktopSource";
const audioKey = "soundboardStudioDesktopAudio";
const currentKey = "soundboardStudioCaptureCurrent";

function bridge(): DesktopCaptureBridge | undefined {
    const native: unknown = typeof window === "undefined" ? undefined : Reflect.get(window, "DiscordNative");
    if (typeof native !== "object" || native === null) return;
    const capture = Reflect.get(native, "desktopCapture");
    if (typeof capture?.getDesktopCaptureSources === "function") return capture;
}

function ownStream(engine: DesktopEngine, context: string): StreamConnection | undefined {
    if (context !== "stream") return;
    return Array.from(engine.connections).find(connection => connection.context === context && connection.streamUserId === connection.userId);
}

function qualityConstraints(source: DesktopSource): MediaTrackConstraints {
    const height = source.quality?.resolution ?? 720;
    const frameRate = source.quality?.frameRate ?? 30;
    if (!Number.isFinite(height) || height < 144 || height > 4320
        || !Number.isFinite(frameRate) || frameRate < 1 || frameRate > 60)
        throw new Error("Choose a supported screen sharing resolution and frame rate.");
    return { width: { ideal: Math.round(height * 16 / 9) }, height: { ideal: height }, frameRate: { ideal: frameRate } };
}

function release(engine: DesktopEngine, input: DesktopInput): void {
    if (engine.desktopInputPool.pool[input.id] === input) engine.desktopInputPool.get(input.id);
    input.destroy();
}

export function routeDesktopSource(engine: DesktopEngine, source: DesktopSource | null, context: string): boolean {
    if (!bridge() || context !== "stream") return false;
    if (source !== null && forwarded.has(source)) return false;
    const previous = captures.get(engine);
    if (source === null) {
        if (previous) previous.revision++;
        captures.delete(engine);
        if (previous) activeCaptures.delete(previous);
        return false;
    }
    const id = source.desktopDescription?.id;
    const connection = ownStream(engine, context);
    if (!id || !connection) return false;
    const audio = source.desktopDescription?.soundboardStudioAudio === true && id.startsWith("screen:");
    if (previous?.sourceId === id && previous.audio === audio && previous.connection === connection && previous.pending) {
        previous.source = source;
        return true;
    }
    if (previous?.sourceId === id && previous.audio === audio && previous.connection === connection && previous.input?.stream.getVideoTracks().some(track => track.readyState === "live")) {
        const { input } = previous;
        void (async () => Promise.all(input.stream.getVideoTracks().map(track => track.applyConstraints(qualityConstraints(source)))))()
            .catch(error => logger.warn("Screen sharing quality could not be updated.", error));
        return true;
    }
    if (previous) {
        previous.revision++;
    }
    const state: CaptureState = { sourceId: id, source, audio, revision: 0, engine, connection };
    captures.set(engine, state);
    activeCaptures.add(state);
    state.pending = (async () => {
        let input: DesktopInput | undefined;
        try {
            const constraints = qualityConstraints(source);
            if (!/^(?:screen|window):\d+(?::\d+)?$/.test(id))
                throw new Error("Choose a screen or window in Discord's Screens or Applications tab.");
            input = await engine.desktopInputPool.acquire({
                ...constraints, [selectionKey]: id, [audioKey]: audio,
                [currentKey]: () => captures.get(engine) === state && state.revision === 0 && ownStream(engine, context) === connection
            }, false);
            if (captures.get(engine) !== state || state.revision !== 0 || ownStream(engine, context) !== connection) {
                release(engine, input);
                activeCaptures.delete(state);
                return;
            }
            await Promise.all(input.stream.getVideoTracks().map(track => track.applyConstraints(qualityConstraints(state.source))));
            if (captures.get(engine) !== state || state.revision !== 0 || ownStream(engine, context) !== connection) {
                release(engine, input);
                activeCaptures.delete(state);
                return;
            }
            const translated: DesktopSource = { ...state.source, desktopDescription: { ...state.source.desktopDescription, id: input.id } };
            forwarded.add(translated);
            engine.setGoLiveSource(translated, context);
            state.input = input;
            if (previous) activeCaptures.delete(previous);
            if (source.desktopDescription?.soundboardStudioAudio === true && id.startsWith("window:"))
                showToast("Window sharing is video only. Share a full screen to include system audio.", Toasts.Type.MESSAGE);
        } catch (error) {
            if (input) release(engine, input);
            if (captures.get(engine) !== state || state.revision !== 0) return;
            captures.delete(engine);
            activeCaptures.delete(state);
            logger.warn("The selected screen sharing source could not be opened.", error);
            showToast(error instanceof Error ? error.message : "The selected screen sharing source could not be opened.", Toasts.Type.FAILURE);
            engine.handleDesktopSourceEnd();
        } finally {
            state.pending = undefined;
            if (state.revision !== 0 || captures.get(engine) !== state) activeCaptures.delete(state);
        }
    })();
    return true;
}

export function stopDesktopCaptures(): void {
    for (const state of activeCaptures) {
        state.revision++;
        captures.delete(state.engine);
        if (state.input) release(state.engine, state.input);
    }
    activeCaptures.clear();
}

export async function desktopMedia(constraints: Record<string, unknown>, displayOptions: DisplayMediaStreamOptions): Promise<MediaStream> {
    const id = constraints[selectionKey];
    if (typeof id !== "string") return navigator.mediaDevices.getDisplayMedia(displayOptions);
    const capture = bridge();
    const current = constraints[currentKey];
    const checkCurrent = () => {
        if (typeof current !== "function" || current() !== true) throw new Error("Screen sharing was cancelled.");
    };
    if (!capture || !/^(?:screen|window):\d+(?::\d+)?$/.test(id))
        throw new Error("Choose a screen or window in Discord's screen sharing dialog.");
    checkCurrent();
    const sources = await capture.getDesktopCaptureSources({ types: [id.startsWith("screen:") ? "screen" : "window"], thumbnailSize: { width: 0, height: 0 } });
    if (!sources.some(source => source.id === id)) throw new Error("That screen or window is no longer available. Choose it again.");
    checkCurrent();
    const { width, height, frameRate } = constraints;
    const numeric = (value: unknown) => typeof value === "object" && value !== null ? Reflect.get(value, "ideal") : value;
    const audio = constraints[audioKey] === true && id.startsWith("screen:");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: audio ? {
        mandatory: { chromeMediaSource: "desktop" }, echoCancellation: false, noiseSuppression: false, autoGainControl: false
    } as MediaTrackConstraints : false, video: {
        mandatory: {
            chromeMediaSource: "desktop", chromeMediaSourceId: id,
            maxWidth: numeric(width), maxHeight: numeric(height), maxFrameRate: numeric(frameRate)
        }
    } as MediaTrackConstraints });
    try {
        checkCurrent();
        if (!stream.getVideoTracks().some(track => track.readyState === "live"))
            throw new Error("Discord did not receive video from the selected screen or window.");
        if (audio && !stream.getAudioTracks().some(track => track.readyState === "live"))
            throw new Error("System audio was not captured. Turn off Share audio or choose the screen again.");
        await Promise.all(stream.getVideoTracks().map(track => track.applyConstraints({ width, height, frameRate } as MediaTrackConstraints)));
    } catch (error) {
        stream.getTracks().forEach(track => track.stop());
        throw error;
    }
    return stream;
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";

import processorSource from "./vendor/signalsmith-stretch/processor-source";

export interface PitchEffect {
    input: GainNode;
    output: GainNode;
    readonly latencySeconds: number;
    setPitch(semitones: number): Promise<void>;
    dispose(): void;
}

interface PitchProcessor {
    node: AudioWorkletNode;
    request(method: string, ...args: unknown[]): Promise<unknown>;
    close(): void;
}

const logger = new Logger("SoundboardStudioPitch");
const PROCESSOR_NAME = "signalsmith-stretch";
const FADE_SECONDS = 0.035;
const REQUEST_TIMEOUT_MS = 10_000;
const SHUTDOWN_TIMEOUT_MS = 500;
const SHUTDOWN_TOKEN = "SoundboardStudioPitchShutdown";
const registrations = new WeakMap<BaseAudioContext, Promise<void>>();
const managedProcessorSource = `const registerProcessor = (name, Processor) => globalThis.registerProcessor(name, class extends Processor {
    #soundboardStopped = false;
    constructor(options) {
        super(options);
        this.port.addEventListener("message", event => {
            if (!Array.isArray(event.data) || !event.data.some(value => value?.[${JSON.stringify(SHUTDOWN_TOKEN)}] === true)) return;
            this.#soundboardStopped = true;
            this.port.postMessage([${JSON.stringify(SHUTDOWN_TOKEN)}]);
        });
        this.port.start();
    }
    process(inputs, outputs, parameters) {
        if (!this.#soundboardStopped) return super.process(inputs, outputs, parameters);
        for (const output of outputs) for (const channel of output) channel.fill(0);
        return false;
    }
});
${processorSource}`;

function register(context: BaseAudioContext): Promise<void> {
    const previous = registrations.get(context);
    if (previous) return previous;
    const url = URL.createObjectURL(new Blob([managedProcessorSource], { type: "text/javascript" }));
    let pending: Promise<void>;
    try { pending = bounded(context.audioWorklet.addModule(url)).finally(() => URL.revokeObjectURL(url)); }
    catch (error) { URL.revokeObjectURL(url); throw error; }
    registrations.set(context, pending);
    void pending.catch(() => { if (registrations.get(context) === pending) registrations.delete(context); });
    return pending;
}

async function bounded<T>(promise: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([promise, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Pitch processing did not become ready in time.")), REQUEST_TIMEOUT_MS);
        })]);
    } finally { clearTimeout(timer); }
}

async function createProcessor(context: BaseAudioContext, onError: (error: Error) => void, signal: AbortSignal): Promise<PitchProcessor> {
    if (!context.audioWorklet || typeof AudioWorkletNode !== "function")
        throw new Error("This client does not support AudioWorklet pitch processing.");
    await register(context);
    if (signal.aborted) throw new Error("Pitch processing was closed.");
    const node = new AudioWorkletNode(context, PROCESSOR_NAME, {
        numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2,
        channelCountMode: "explicit", outputChannelCount: [2]
    });
    let nextId = 0;
    let closed = false;
    const requests = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; }>();
    let resolveReady: (() => void) | undefined;
    let rejectReady: ((error: Error) => void) | undefined;
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    const close = (shutdown = true) => {
        if (closed) return;
        closed = true;
        rejectReady?.(new Error("Pitch processing was closed."));
        for (const request of requests.values()) request.reject(new Error("Pitch processing was closed."));
        requests.clear();
        signal.removeEventListener("abort", onAbort);
        node.onprocessorerror = null;
        node.port.onmessageerror = null;
        node.disconnect();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = () => {
            clearTimeout(timer);
            node.port.onmessage = null;
            node.port.close();
        };
        if (!shutdown) { finish(); return; }
        node.port.onmessage = event => {
            if (Array.isArray(event.data) && event.data[0] === SHUTDOWN_TOKEN) finish();
        };
        try {
            timer = setTimeout(finish, SHUTDOWN_TIMEOUT_MS);
            node.port.postMessage([-1, "stop", { [SHUTDOWN_TOKEN]: true }]);
        } catch { finish(); }
    };
    const onAbort = () => close();
    signal.addEventListener("abort", onAbort, { once: true });
    const fail = (alreadyStopped = false) => {
        const error = new Error("Pitch processing stopped. Your original microphone is still active.");
        rejectReady?.(error);
        onError(error);
        close(!alreadyStopped);
    };
    node.onprocessorerror = () => fail(true);
    node.port.onmessageerror = () => fail();
    node.port.onmessage = event => {
        const { data }: { data: unknown; } = event;
        if (!Array.isArray(data)) return;
        if (data[0] === "ready") { resolveReady?.(); return; }
        if (typeof data[0] !== "number") return;
        requests.get(data[0])?.resolve(data[1]);
        requests.delete(data[0]);
    };
    try { await bounded(ready); }
    catch (error) { close(); throw error; }
    return {
        node, close,
        request(method, ...args) {
            if (closed) return Promise.reject(new Error("Pitch processing was closed."));
            const id = nextId++;
            const response = new Promise<unknown>((resolve, reject) => {
                requests.set(id, { resolve, reject });
                node.port.postMessage([id, method, ...args]);
            });
            return bounded(response).finally(() => requests.delete(id));
        }
    };
}

export function createPitchEffect(context: BaseAudioContext, onError?: (error: Error) => void): PitchEffect {
    const input = context.createGain();
    const output = context.createGain();
    const dry = context.createGain();
    const wet = context.createGain();
    dry.gain.value = 1;
    wet.gain.value = 0;
    input.connect(dry).connect(output);
    let wetConnected = false;
    let processor: PitchProcessor | undefined;
    let opening: Promise<PitchProcessor> | undefined;
    let pending: Promise<void> | undefined;
    let disposed = false;
    let desired = 0;
    let applied = 0;
    let latencySeconds = 0;
    let revision = 0;
    let processingFailure: Error | undefined;
    const lifetime = new AbortController();

    const immediateDry = () => {
        const now = context.currentTime;
        dry.gain.cancelScheduledValues(now);
        wet.gain.cancelScheduledValues(now);
        dry.gain.setValueAtTime(1, now);
        wet.gain.setValueAtTime(0, now);
        if (wetConnected) wet.disconnect(output);
        wetConnected = false;
    };
    const fail = (error: Error) => {
        if (disposed) return;
        processingFailure = error;
        desired = applied = 0;
        immediateDry();
        if (processor) input.disconnect(processor.node);
        processor = undefined;
        logger.error(error.message);
        try { onError?.(error); }
        catch { logger.warn("The pitch error notification could not be delivered."); }
    };
    const fade = (amount: number) => {
        const now = context.currentTime;
        for (const [parameter, target] of [[dry.gain, 1 - amount], [wet.gain, amount]] as const) {
            parameter.cancelAndHoldAtTime(now);
            parameter.linearRampToValueAtTime(target, now + FADE_SECONDS);
        }
    };
    const ensureProcessor = (): Promise<PitchProcessor> => {
        if (processor) return Promise.resolve(processor);
        opening ??= (async () => {
            processingFailure = undefined;
            const created = await createProcessor(context, fail, lifetime.signal);
            if (disposed) { created.close(); throw new Error("Pitch processing was closed."); }
            input.connect(created.node);
            created.node.connect(wet);
            try {
                await created.request("configure", { blockMs: 80, intervalMs: 20, splitComputation: true });
                const latency = await created.request("latency");
                if (typeof latency !== "number" || !Number.isFinite(latency) || latency < 0 || latency > 1)
                    throw new Error("The pitch processor reported an invalid latency.");
                if (disposed) throw new Error("Pitch processing was closed.");
                latencySeconds = latency;
                processor = created;
                return created;
            } catch (error) {
                input.disconnect(created.node);
                created.close();
                throw error;
            }
        })().finally(() => { opening = undefined; });
        return opening;
    };

    return {
        input, output,
        get latencySeconds() { return latencySeconds; },
        setPitch(value) {
            if (disposed) return Promise.reject(new Error("Pitch processing was closed."));
            if (!Number.isFinite(value)) return Promise.reject(new Error("Choose a finite microphone pitch."));
            const semitones = Math.round(Math.max(-12, Math.min(12, value)) * 10) / 10;
            if (semitones === desired && pending) return pending;
            if (semitones === applied && !pending) return Promise.resolve();
            const requestedRevision = ++revision;
            desired = semitones;
            const operation = (async () => {
                try {
                    if (!semitones) {
                        if (!applied) {
                            immediateDry();
                            if (processor) await processor.request("stop");
                            return;
                        }
                        fade(0);
                        await new Promise(resolve => setTimeout(resolve, FADE_SECONDS * 1000));
                        if (disposed || requestedRevision !== revision) return;
                        immediateDry();
                        applied = 0;
                        await processor?.request("stop");
                        return;
                    }
                    const active = await ensureProcessor();
                    if (disposed || requestedRevision !== revision) return;
                    await active.request("schedule", {
                        active: true, semitones, formantCompensation: false, formantBaseHz: 0,
                        output: context.currentTime + latencySeconds
                    });
                    if (processingFailure) throw processingFailure;
                    if (disposed || requestedRevision !== revision) return;
                    if (!wetConnected) { wet.connect(output); wetConnected = true; }
                    if (!applied) await new Promise(resolve => setTimeout(resolve, Math.ceil(latencySeconds * 1000)));
                    if (processingFailure) throw processingFailure;
                    if (disposed || requestedRevision !== revision) return;
                    fade(1);
                    await new Promise(resolve => setTimeout(resolve, FADE_SECONDS * 1000));
                    if (disposed || requestedRevision !== revision) return;
                    applied = semitones;
                } catch (cause) {
                    if (disposed || requestedRevision !== revision) return;
                    immediateDry();
                    if (processor) {
                        input.disconnect(processor.node);
                        processor.close();
                        processor = undefined;
                    }
                    desired = applied = 0;
                    const error = new Error("Pitch processing could not start. Your original microphone is still active.", { cause });
                    logger.error(error.message);
                    throw error;
                }
            })();
            const result = operation.finally(() => { if (pending === result) pending = undefined; });
            pending = result;
            return result;
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            ++revision;
            immediateDry();
            lifetime.abort();
            processor?.close();
            processor = undefined;
            input.disconnect();
            dry.disconnect();
            wet.disconnect();
            output.disconnect();
        }
    };
}

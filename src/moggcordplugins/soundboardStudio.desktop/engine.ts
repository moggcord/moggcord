/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { clamp, configureCompressor, configureEqualizer, configureLimiter, createEqualizer, createLimiter, decibelGain, EQ_FREQUENCIES, type Equalizer, GATE_THRESHOLD, type Limiter, MAX_EQ_GAIN, MAX_INPUT_GAIN, MAX_MICROPHONE_OUTPUT_BOOST, MAX_MUSIC_VOLUME, MAX_PITCH_SEMITONES, microphoneOutputGain, musicVolumeGain, PARAMETER_RAMP, samplePeak, sampleRms, volumeGain } from "./dsp";
import { createPitchEffect, type PitchEffect } from "./pitch";
import { applySpatial, createSpatial, MAX_SPATIAL_SPEED, MAX_SPATIAL_TILT, MAX_SPATIAL_WIDTH, MIN_SPATIAL_SPEED, type SpatialEffect } from "./spatial";
import type { AudioAsset, AudioDevice, EngineAdapters, SavedSoundboard, SoundboardController, SoundboardSettings, SoundboardSnapshot } from "./types";

const SLOT_COUNT = 12;
const MAX_ASSETS = 128;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_MUSIC_FILE_BYTES = 128 * 1024 * 1024;
const MAX_LIBRARY_BYTES = 256 * 1024 * 1024;
const MAX_DECODED_BYTES = 96 * 1024 * 1024;
const MAX_SOUND_SOURCES = 12;
const METER_INTERVAL = 80;
const METADATA_TIMEOUT = 15000;
const STREAM_SAMPLE_RATE = 48000;
const AUDIO_EXTENSIONS = /\.(mp3|wav|ogg|flac|m4a|aac|opus|webm|mp4)$/i;

export const defaultSettings: SoundboardSettings = {
    microphoneId: "", outputDeviceId: "", monitorDeviceId: "",
    microphoneVolume: 80, soundsVolume: 65, musicVolume: 35, masterVolume: 75,
    inputGain: 0, microphoneOutputBoost: 0, loud: false, monitor: false, noiseFilter: true, gate: false,
    compressor: true, limiter: true, repeatMusic: false, shuffleMusic: false, sendToVoice: true,
    microphoneEqEnabled: false, musicEqEnabled: false,
    microphoneEq: Array.from(EQ_FREQUENCIES, () => 0), musicEq: Array.from(EQ_FREQUENCIES, () => 0),
    microphonePan: 0, microphoneStereo: false,
    microphonePitchEnabled: false, microphonePitchSemitones: 0,
    microphoneSpatialEnabled: false, microphoneSpatialMode: "orbit", microphoneSpatialSpeed: 0.5,
    microphoneSpatialWidth: 100, microphoneSpatialTilt: 0
};

export function isCablePlayback(label: string): boolean {
    return /^CABLE Input\s*\(/i.test(label.trim());
}

export function isFeedbackDevice(label: string): boolean {
    return /\bCABLE\b|\bVoicemeeter\b|\bVB[- ]?Audio\b/i.test(label);
}

export function cleanSettings(value: Partial<SoundboardSettings> | undefined): SoundboardSettings {
    const settings = { ...defaultSettings, microphoneEq: defaultSettings.microphoneEq.slice(), musicEq: defaultSettings.musicEq.slice() };
    if (!value || typeof value !== "object") return settings;
    for (const key of ["microphoneId", "outputDeviceId", "monitorDeviceId"] as const)
        if (typeof value[key] === "string" && value[key].length <= 512) settings[key] = value[key];
    for (const key of ["microphoneVolume", "soundsVolume", "masterVolume"] as const)
        if (typeof value[key] === "number") settings[key] = clamp(value[key], 0, 100);
    if (typeof value.musicVolume === "number") settings.musicVolume = clamp(value.musicVolume, 0, MAX_MUSIC_VOLUME);
    if (typeof value.inputGain === "number") settings.inputGain = clamp(value.inputGain, 0, MAX_INPUT_GAIN);
    if (typeof value.microphoneOutputBoost === "number") settings.microphoneOutputBoost = clamp(value.microphoneOutputBoost, 0, MAX_MICROPHONE_OUTPUT_BOOST);
    if (typeof value.microphonePan === "number") settings.microphonePan = clamp(value.microphonePan, -100, 100);
    if (typeof value.microphonePitchSemitones === "number" && Number.isFinite(value.microphonePitchSemitones))
        settings.microphonePitchSemitones = Math.round(clamp(value.microphonePitchSemitones, -MAX_PITCH_SEMITONES, MAX_PITCH_SEMITONES) * 10) / 10;
    if (typeof value.microphoneSpatialSpeed === "number" && Number.isFinite(value.microphoneSpatialSpeed))
        settings.microphoneSpatialSpeed = clamp(value.microphoneSpatialSpeed, MIN_SPATIAL_SPEED, MAX_SPATIAL_SPEED);
    if (typeof value.microphoneSpatialWidth === "number" && Number.isFinite(value.microphoneSpatialWidth))
        settings.microphoneSpatialWidth = clamp(value.microphoneSpatialWidth, 0, MAX_SPATIAL_WIDTH);
    if (typeof value.microphoneSpatialTilt === "number" && Number.isFinite(value.microphoneSpatialTilt))
        settings.microphoneSpatialTilt = clamp(value.microphoneSpatialTilt, -MAX_SPATIAL_TILT, MAX_SPATIAL_TILT);
    if (value.microphoneSpatialMode === "orbit" || value.microphoneSpatialMode === "sweep" || value.microphoneSpatialMode === "ping-pong")
        settings.microphoneSpatialMode = value.microphoneSpatialMode;
    for (const key of ["microphoneEq", "musicEq"] as const) {
        const values = value[key];
        if (Array.isArray(values) && values.length === EQ_FREQUENCIES.length)
            settings[key] = values.map(gain => typeof gain === "number" && Number.isFinite(gain) ? clamp(gain, -MAX_EQ_GAIN, MAX_EQ_GAIN) : 0);
    }
    for (const key of ["loud", "monitor", "noiseFilter", "gate", "compressor", "limiter", "repeatMusic", "shuffleMusic",
        "microphoneEqEnabled", "musicEqEnabled", "microphoneStereo", "microphonePitchEnabled", "microphoneSpatialEnabled", "sendToVoice"] as const)
        if (typeof value[key] === "boolean") settings[key] = value[key];
    return settings;
}

function audioDevice(device: MediaDeviceInfo): AudioDevice {
    return { id: device.deviceId, label: device.label || `${device.kind === "audioinput" ? "Microphone" : "Output"} ${device.deviceId.slice(0, 6)}` };
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : "The audio operation failed.";
}

function latencyText(seconds: unknown): string {
    return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0 && Number.isFinite(seconds * 1000)
        ? `${(seconds * 1000).toFixed(1)} ms` : "unavailable";
}

function captureProcessingText(value: unknown): string {
    return typeof value === "boolean" ? value ? "ON" : "OFF" : "unknown";
}

function contextSink(context: AudioContext): "none" | "default" | "unknown" {
    try {
        const sink: unknown = Reflect.get(context, "sinkId");
        if (typeof sink === "object" && sink !== null && Reflect.get(sink, "type") === "none") return "none";
        return sink === "" || sink === "default" ? "default" : "unknown";
    } catch { return "unknown"; }
}

function createMixerContext(stream: boolean): AudioContext {
    if (!stream) return new AudioContext({ latencyHint: "interactive" });
    try { return new AudioContext({ latencyHint: "interactive", sampleRate: STREAM_SAMPLE_RATE }); }
    catch { return new AudioContext({ latencyHint: "interactive" }); }
}

interface Graph {
    context: AudioContext;
    input: AnalyserNode;
    output: AnalyserNode;
    inputGain: GainNode;
    filter: BiquadFilterNode;
    pitch: PitchEffect;
    compressor: DynamicsCompressorNode;
    microphoneEq: Equalizer;
    musicEq: Equalizer;
    microphonePan: StereoPannerNode;
    spatial: SpatialEffect;
    gate: GainNode;
    microphone: GainNode;
    microphoneMonitor: GainNode;
    sounds: GainNode;
    previews: GainNode;
    music: GainNode;
    master: GainNode;
    monitorMaster: GainNode;
    voiceLimiter: Limiter;
    monitorLimiter: Limiter;
    voiceDestination: MediaStreamAudioDestinationNode;
    monitorDestination: MediaStreamAudioDestinationNode;
    voicePlayer: HTMLAudioElement;
    monitorPlayer: HTMLAudioElement;
}

interface PreparedAudio {
    player: HTMLAudioElement;
    url: string;
    duration: number;
}

interface MusicPlayback extends PreparedAudio {
    id: string;
    source: MediaElementAudioSourceNode;
}

export class SoundboardEngine implements SoundboardController {
    private state: SoundboardSnapshot = {
        settings: cleanSettings(undefined), devices: [], outputDevices: [], sounds: [], tracks: [],
        slots: Array.from({ length: SLOT_COUNT }, () => null), currentTrackId: null,
        musicPlaying: false, musicTime: 0, activeSoundIds: [], inputLevel: 0, outputLevel: 0,
        microphoneReady: false, sending: false, microphoneMuted: false, busy: false,
        voiceTransport: "cable",
        status: "Import audio or enable your microphone to begin."
    };
    private readonly listeners = new Set<() => void>();
    private readonly assets = new Map<string, AudioAsset>();
    private readonly tracks = new Map<string, AudioAsset>();
    private readonly buffers = new Map<string, AudioBuffer>();
    private readonly soundSources = new Map<AudioBufferSourceNode, string>();
    private readonly pendingSoundIds = new Set<string>();
    private graph?: Graph;
    private microphoneStream?: MediaStream;
    private microphoneSource?: MediaStreamAudioSourceNode;
    private musicPlayback?: MusicPlayback;
    private musicOffset = 0;
    private readonly metadataTasks = new Set<() => void>();
    private readonly musicLoads = new Set<() => void>();
    private meter?: ReturnType<typeof setInterval>;
    private readonly inputSamples = new Float32Array(512);
    private readonly outputSamples = new Float32Array(512);
    private microphoneRequest = 0;
    private sendRequest = 0;
    private playbackRequest = 0;
    private musicRequest = 0;
    private settingsRequest = 0;
    private pitchRequest = 0;
    private busyCount = 0;
    private disposed = false;
    private sendTail: Promise<void> = Promise.resolve();
    private saveTail: Promise<void> = Promise.resolve();
    private readonly deviceChange = () => { void this.refreshDevices().catch(error => this.report(error)); };

    constructor(private readonly adapters: EngineAdapters) {
        this.state.voiceTransport = adapters.voiceTransport ?? "cable";
    }

    async initialize(): Promise<void> {
        try {
            const saved = await this.adapters.load();
            if (this.disposed) return;
            if (saved && typeof saved === "object") {
                const settings = cleanSettings(saved.settings);
                settings.monitor = false;
                this.state.settings = settings;
                this.restoreAssets(saved.assets, this.assets);
                this.restoreAssets(saved.tracks, this.tracks);
                this.state.slots = Array.from({ length: SLOT_COUNT }, (_, index) => {
                    const id = saved.slots?.[index];
                    return typeof id === "string" && this.assets.has(id) ? id : null;
                });
                this.syncLibrary();
            }
            await this.refreshDevices();
            navigator.mediaDevices.addEventListener("devicechange", this.deviceChange);
        } catch (error) {
            this.report(error);
        }
    }

    getSnapshot(): SoundboardSnapshot { return this.state; }

    getVoiceLatencyDiagnostics(): string[] {
        const { settings } = this.state;
        const details = [`Mixer route: ${this.state.voiceTransport}; Send to voice ${this.state.sending ? "ON" : "OFF"}.`];
        const { graph } = this;
        if (!graph) {
            details.push(`Mixer audio graph: ${this.disposed ? "disabled" : "not started"}. This diagnostic does not open audio.`);
            return details;
        }
        const trackSettings = (track: MediaStreamTrack | undefined) => {
            try { return track?.getSettings(); }
            catch { return undefined; }
        };
        const raw = trackSettings(this.microphoneStream?.getAudioTracks()[0]);
        const generated = trackSettings(graph.voiceDestination.stream.getAudioTracks()[0]);
        const { context } = graph;
        details.push(`Raw microphone capture latency setting: ${latencyText(raw && "latency" in raw ? raw.latency : undefined)}.`);
        const rate = typeof raw?.sampleRate === "number" && Number.isFinite(raw.sampleRate) && raw.sampleRate > 0 ? `${raw.sampleRate} Hz` : "sample rate unavailable";
        const channels = typeof raw?.channelCount === "number" && Number.isInteger(raw.channelCount) && raw.channelCount > 0 ? `${raw.channelCount} channels` : "channel count unavailable";
        details.push(`Raw microphone capture format: ${rate}, ${channels}.`);
        details.push(`Raw microphone actual capture processing: noise suppression ${captureProcessingText(raw?.noiseSuppression)}; automatic gain control ${captureProcessingText(raw?.autoGainControl)}; echo cancellation ${captureProcessingText(raw?.echoCancellation)}.`);
        details.push(`Generated mix track latency setting: ${latencyText(generated && "latency" in generated ? generated.latency : undefined)}; this is not a measurement of graph or network delay.`);
        details.push(`AudioContext: ${context.state}, ${context.sampleRate} Hz; sink ${contextSink(context)}.`);
        details.push(`AudioContext physical-output hints: base ${latencyText(context.baseLatency)}, output ${latencyText(context.outputLatency)}. These are not outgoing voice latency measurements.`);
        const pitchActive = settings.microphonePitchEnabled && settings.microphonePitchSemitones !== 0;
        details.push(`Active pitch processing: ${pitchActive ? `${settings.microphonePitchSemitones.toFixed(1)} semitones, reported ${latencyText(graph.pitch.latencySeconds)}` : "OFF, 0.0 ms added pitch latency"}.`);
        details.push(`Microphone compressor ${settings.compressor ? "ON" : "OFF"}; gate ${settings.gate ? "ON" : "OFF"}; master limiter ${settings.limiter ? "ON" : "OFF"}; spatial ${settings.microphoneSpatialEnabled ? settings.microphoneSpatialMode : "OFF"}.`);
        details.push("Capture settings and device hints do not establish end-to-end delay. Sender and receiver measurements are needed.");
        return details;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    private emit(patch: Partial<SoundboardSnapshot> = {}): void {
        if (this.disposed) return;
        this.state = { ...this.state, ...patch };
        for (const listener of Array.from(this.listeners)) listener();
    }

    private report(error: unknown): void { this.emit({ error: errorText(error) }); }

    private pitchFailed(error: unknown): void {
        if (this.disposed) return;
        this.settingsRequest++;
        this.pitchRequest++;
        this.emit({ settings: { ...this.state.settings, microphonePitchEnabled: false }, error: errorText(error) });
        void this.persist().catch(failure => this.report(failure));
    }

    private async busy<T>(action: () => Promise<T>): Promise<T> {
        this.assertActive();
        this.busyCount++;
        this.emit({ busy: true, error: undefined });
        try { return await action(); }
        catch (error) { this.report(error); throw error; }
        finally { this.emit({ busy: --this.busyCount > 0 }); }
    }

    private assertActive(): void {
        if (this.disposed) throw new Error("The soundboard is disabled.");
    }

    private restoreAssets(values: AudioAsset[], destination: Map<string, AudioAsset>): void {
        if (!Array.isArray(values)) return;
        let totalBytes = [...this.assets.values(), ...this.tracks.values()].reduce((sum, asset) => sum + asset.blob.size, 0);
        for (const value of values.slice(0, MAX_ASSETS)) {
            if (this.assets.size + this.tracks.size >= MAX_ASSETS) break;
            if (!value || typeof value.id !== "string" || !value.id || value.id.length > 128
                || this.assets.has(value.id) || this.tracks.has(value.id)
                || typeof value.name !== "string" || !(value.blob instanceof Blob)
                || !value.blob.size || value.blob.size > (destination === this.tracks ? MAX_MUSIC_FILE_BYTES : MAX_FILE_BYTES)
                || !Number.isFinite(value.duration) || value.duration <= 0) continue;
            totalBytes += value.blob.size;
            if (totalBytes > MAX_LIBRARY_BYTES) break;
            destination.set(value.id, { ...value, name: value.name.slice(0, 200), favorite: value.favorite === true });
        }
    }

    private syncLibrary(): void {
        this.emit({
            sounds: Array.from(this.assets.values(), ({ id, name, duration, favorite }) => ({ id, name, duration, favorite })),
            tracks: Array.from(this.tracks.values(), ({ id, name, duration }) => ({ id, name, duration }))
        });
    }

    private persist(): Promise<void> {
        const value: SavedSoundboard = {
            settings: cleanSettings(this.state.settings), assets: Array.from(this.assets.values()),
            tracks: Array.from(this.tracks.values()), slots: this.state.slots.slice()
        };
        const save = () => this.adapters.save(value);
        this.saveTail = this.saveTail.then(save, save);
        return this.saveTail;
    }

    async refreshDevices(): Promise<void> {
        this.assertActive();
        if (!navigator.mediaDevices?.enumerateDevices) throw new Error("Audio device discovery is unavailable in this client.");
        const devices = await navigator.mediaDevices.enumerateDevices();
        this.assertActive();
        const inputs = devices.filter(device => device.kind === "audioinput" && !isFeedbackDevice(device.label));
        const outputs = devices.filter(device => device.kind === "audiooutput");
        const settings = { ...this.state.settings };
        const cable = outputs.find(device => device.deviceId !== "default" && isCablePlayback(device.label));
        const physical = outputs.find(device => device.deviceId !== "default" && device.deviceId !== "communications" && device.label && !isFeedbackDevice(device.label));
        if (this.adapters.voiceTransport !== "stream" && !settings.outputDeviceId && cable) settings.outputDeviceId = cable.deviceId;
        if (!settings.monitorDeviceId && physical) settings.monitorDeviceId = physical.deviceId;
        this.emit({ devices: inputs.map(audioDevice), outputDevices: outputs.map(audioDevice), settings });
        if (this.adapters.voiceTransport !== "stream" && this.state.sending
            && !outputs.some(device => device.deviceId === settings.outputDeviceId && isCablePlayback(device.label))) {
            void this.setSending(false).catch(error => this.report(error));
            throw new Error("The virtual audio output disconnected. Voice output was stopped.");
        }
    }

    private async ensureGraph(): Promise<Graph> {
        this.assertActive();
        if (!this.graph) {
            const context = createMixerContext(this.adapters.voiceTransport === "stream");
            const input = context.createAnalyser();
            const output = context.createAnalyser();
            input.fftSize = output.fftSize = this.inputSamples.length;
            const inputGain = context.createGain();
            const filter = context.createBiquadFilter();
            filter.type = "highpass";
            const pitch = createPitchEffect(context, error => this.pitchFailed(error));
            const compressor = context.createDynamicsCompressor();
            const microphoneEq = createEqualizer(context);
            const musicEq = createEqualizer(context);
            const microphonePan = context.createStereoPanner();
            const spatial = createSpatial(context, microphonePan);
            const gate = context.createGain();
            const microphone = context.createGain();
            const microphoneMonitor = context.createGain();
            const sounds = context.createGain();
            const previews = context.createGain();
            const music = context.createGain();
            const master = context.createGain();
            const monitorMaster = context.createGain();
            const voiceDestination = context.createMediaStreamDestination();
            const monitorDestination = context.createMediaStreamDestination();
            const voicePlayer = new Audio();
            const monitorPlayer = new Audio();
            if (this.adapters.voiceTransport !== "stream") voicePlayer.srcObject = voiceDestination.stream;
            monitorPlayer.srcObject = monitorDestination.stream;
            input.connect(inputGain).connect(filter).connect(pitch.input);
            pitch.output.connect(microphoneEq.input);
            microphoneEq.output.connect(compressor).connect(gate).connect(spatial.input);
            spatial.output.connect(microphone);
            microphone.connect(master);
            microphone.connect(microphoneMonitor).connect(monitorMaster);
            sounds.connect(master); sounds.connect(monitorMaster);
            previews.connect(monitorMaster);
            music.connect(musicEq.input);
            musicEq.output.connect(master); musicEq.output.connect(monitorMaster);
            const voiceLimiter = createLimiter(context);
            const monitorLimiter = createLimiter(context);
            master.connect(voiceLimiter.input);
            voiceLimiter.output.connect(output).connect(voiceDestination);
            monitorMaster.connect(monitorLimiter.input);
            monitorLimiter.output.connect(monitorDestination);
            this.graph = { context, input, output, inputGain, filter, pitch, compressor, microphoneEq, musicEq, microphonePan, spatial, gate, microphone,
                microphoneMonitor, sounds, previews, music, master, monitorMaster,
                voiceLimiter, monitorLimiter,
                voiceDestination, monitorDestination, voicePlayer, monitorPlayer };
            this.applySettings();
            this.meter = setInterval(() => this.updateMeters(), METER_INTERVAL);
        }
        await this.graph.context.resume();
        this.assertActive();
        return this.graph;
    }

    private applySettings(): void {
        if (!this.graph) return;
        const { graph } = this;
        const { settings } = this.state;
        const now = graph.context.currentTime;
        graph.inputGain.gain.setTargetAtTime(decibelGain(settings.inputGain), now, PARAMETER_RAMP);
        graph.inputGain.channelCount = settings.microphoneStereo ? 2 : 1;
        graph.inputGain.channelCountMode = "explicit";
        graph.filter.frequency.setTargetAtTime(settings.noiseFilter ? 70 : 0, now, PARAMETER_RAMP);
        configureCompressor(graph.compressor, settings, now);
        configureEqualizer(graph.microphoneEq, settings.microphoneEqEnabled, settings.microphoneEq, now);
        configureEqualizer(graph.musicEq, settings.musicEqEnabled, settings.musicEq, now);
        applySpatial(graph.spatial, settings, now);
        configureLimiter(graph.voiceLimiter, settings.limiter, now);
        configureLimiter(graph.monitorLimiter, settings.limiter, now);
        graph.microphone.gain.setTargetAtTime(this.state.microphoneMuted ? 0 : microphoneOutputGain(settings.microphoneVolume, settings.microphoneOutputBoost), now, PARAMETER_RAMP);
        graph.microphoneMonitor.gain.setTargetAtTime(settings.monitor ? 1 : 0, now, PARAMETER_RAMP);
        graph.sounds.gain.setTargetAtTime(volumeGain(settings.soundsVolume), now, PARAMETER_RAMP);
        graph.previews.gain.setTargetAtTime(volumeGain(settings.soundsVolume), now, PARAMETER_RAMP);
        graph.music.gain.setTargetAtTime(musicVolumeGain(settings.musicVolume), now, PARAMETER_RAMP);
        graph.master.gain.setTargetAtTime(volumeGain(settings.masterVolume), now, PARAMETER_RAMP);
        graph.monitorMaster.gain.setTargetAtTime(volumeGain(settings.masterVolume), now, PARAMETER_RAMP);
    }

    private updateMeters(): void {
        if (!this.graph || this.disposed) return;
        this.graph.input.getFloatTimeDomainData(this.inputSamples);
        this.graph.output.getFloatTimeDomainData(this.outputSamples);
        const gateOpen = !this.state.settings.gate || sampleRms(this.inputSamples) >= GATE_THRESHOLD;
        this.graph.gate.gain.setTargetAtTime(gateOpen ? 1 : 0, this.graph.context.currentTime, PARAMETER_RAMP);
        this.emit({ inputLevel: this.state.microphoneReady ? samplePeak(this.inputSamples) : 0,
            outputLevel: samplePeak(this.outputSamples), musicTime: this.currentMusicTime() });
    }

    private async routeMonitor(graph: Graph): Promise<void> {
        await this.refreshDevices();
        const device = this.state.outputDevices.find(output => output.id === this.state.settings.monitorDeviceId);
        if (!device || !device.label || device.id === "default" || device.id === "communications" || isFeedbackDevice(device.label))
            throw new Error("Select physical headphones or speakers for monitoring. Virtual cable monitoring would create feedback.");
        if (typeof graph.monitorPlayer.setSinkId !== "function") throw new Error("This client does not support selecting an audio output.");
        await graph.monitorPlayer.setSinkId(device.id);
        this.assertActive();
        await graph.monitorPlayer.play();
        if (this.disposed) {
            graph.monitorPlayer.pause();
            this.assertActive();
        }
    }

    async startMicrophone(): Promise<void> { await this.busy(() => this.ensureMicrophone()); }

    private async ensureMicrophone(): Promise<void> {
        const graph = await this.ensureGraph();
        const { pitchRequest } = this;
        const { settings } = this.state;
        try { await graph.pitch.setPitch(settings.microphonePitchEnabled ? settings.microphonePitchSemitones : 0); }
        catch (error) {
            if (pitchRequest === this.pitchRequest) this.pitchFailed(error);
            throw error;
        }
        this.assertActive();
        if (pitchRequest !== this.pitchRequest) { await this.ensureMicrophone(); return; }
        if (this.microphoneStream?.getAudioTracks().some(track => track.readyState === "live")
            && this.state.microphoneReady) return;
        const request = ++this.microphoneRequest;
        const requestedId = this.state.settings.microphoneId;
        const knownDevice = this.state.devices.find(device => device.id === requestedId);
        if (knownDevice && isFeedbackDevice(knownDevice.label)) throw new Error("Choose a physical microphone, not the virtual cable recording input.");
        const constraints: MediaTrackConstraints = {
            echoCancellation: false, autoGainControl: false, noiseSuppression: this.state.settings.noiseFilter,
            channelCount: { ideal: this.state.settings.microphoneStereo ? 2 : 1 },
            ...(requestedId ? { deviceId: { exact: requestedId } } : {})
        };
        let stream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
        try {
            await this.refreshDevices();
            const rawDevices = await navigator.mediaDevices.enumerateDevices();
            let track = stream.getAudioTracks()[0];
            const captured = rawDevices.find(device => device.deviceId === track?.getSettings().deviceId);
            if (!track || (captured && isFeedbackDevice(captured.label)) || isFeedbackDevice(track.label)) {
                stream.getTracks().forEach(item => item.stop());
                const physical = rawDevices.find(device => device.kind === "audioinput" && device.deviceId !== "default"
                    && device.deviceId !== "communications" && device.label && !isFeedbackDevice(device.label));
                if (!physical || requestedId) throw new Error("The selected input is a virtual cable. Choose a physical microphone to avoid feedback.");
                stream = await navigator.mediaDevices.getUserMedia({ audio: { ...constraints, deviceId: { exact: physical.deviceId } }, video: false });
                track = stream.getAudioTracks()[0];
            }
            this.assertActive();
            if (request !== this.microphoneRequest || !track) throw new Error("The microphone request was cancelled.");
            const previousStream = this.microphoneStream;
            const previousSource = this.microphoneSource;
            const source = graph.context.createMediaStreamSource(stream);
            source.connect(graph.input);
            this.microphoneStream = stream;
            this.microphoneSource = source;
            const actualId = track.getSettings().deviceId;
            this.emit({ microphoneReady: true, settings: { ...this.state.settings, microphoneId: actualId || requestedId },
                status: this.state.settings.sendToVoice ? "Microphone ready. Your mix is sent when you are in a voice channel." : "Microphone ready. Send to voice is off." });
            previousSource?.disconnect();
            previousStream?.getTracks().forEach(item => item.stop());
            track.addEventListener("ended", () => {
                if (this.microphoneStream !== stream || this.disposed) return;
                this.microphoneSource?.disconnect();
                this.microphoneSource = undefined;
                this.microphoneStream = undefined;
                this.emit({ microphoneReady: false, inputLevel: 0, error: "The microphone disconnected. Voice output was stopped." });
                void this.setSending(false).catch(error => this.report(error));
            }, { once: true });
            this.applySettings();
            if (this.state.settings.monitor) await this.routeMonitor(graph);
            await this.persist();
        } catch (error) {
            if (this.microphoneStream !== stream) stream.getTracks().forEach(item => item.stop());
            throw error;
        }
    }

    async selectMicrophone(id: string): Promise<void> {
        this.assertActive();
        if (!this.state.devices.some(device => device.id === id && !isFeedbackDevice(device.label)))
            throw new Error("The selected microphone is not available.");
        const wasReady = this.state.microphoneReady;
        const previousId = this.state.settings.microphoneId;
        const previousStream = this.microphoneStream;
        this.emit({ settings: { ...this.state.settings, microphoneId: id }, microphoneReady: false });
        try {
            if (wasReady) await this.startMicrophone();
            else await this.persist();
        } catch (error) {
            if (this.microphoneStream === previousStream)
                this.emit({ settings: { ...this.state.settings, microphoneId: previousId }, microphoneReady: Boolean(this.microphoneStream) });
            this.report(error);
            throw error;
        }
    }

    async updateSettings(patch: Partial<SoundboardSettings>): Promise<void> {
        this.assertActive();
        const previous = this.state.settings;
        const settings = cleanSettings({ ...previous, ...patch });
        const request = ++this.settingsRequest;
        const pitchChanged = settings.microphonePitchEnabled !== previous.microphonePitchEnabled
            || settings.microphonePitchSemitones !== previous.microphonePitchSemitones;
        const pitchRequest = pitchChanged ? ++this.pitchRequest : this.pitchRequest;
        if (patch.loud === true && !previous.loud && patch.inputGain == null) settings.inputGain = 18;
        const monitor = this.state.outputDevices.find(device => device.id === settings.monitorDeviceId);
        if (patch.monitorDeviceId != null && (!monitor || monitor.id === "default" || monitor.id === "communications" || isFeedbackDevice(monitor.label)))
            throw new Error("Choose physical headphones or speakers for monitoring.");
        const wasSending = this.state.sending;
        const reroute = wasSending && previous.outputDeviceId !== settings.outputDeviceId;
        if (reroute) await this.setSending(false);
        this.emit({ settings, error: undefined });
        this.applySettings();
        if (settings.sendToVoice !== previous.sendToVoice)
            void this.syncVoice(this.adapters.voiceConnected?.() ?? false).catch(() => undefined);
        const track = this.microphoneStream?.getAudioTracks()[0];
        const noiseChanged = settings.noiseFilter !== previous.noiseFilter;
        const stereoChanged = settings.microphoneStereo !== previous.microphoneStereo;
        let previousConstraints: MediaTrackConstraints | undefined;
        const constraints = (source: SoundboardSettings): MediaTrackConstraints => ({
            ...previousConstraints,
            echoCancellation: false, autoGainControl: false, noiseSuppression: source.noiseFilter,
            channelCount: { ideal: source.microphoneStereo ? 2 : 1 }
        });
        let constraintsApplied = false;
        let monitorAttempted = false;
        let pitchAttempted = false;
        let pitchApplied = false;
        try {
            if (this.graph && pitchChanged) {
                pitchAttempted = true;
                await this.graph.context.resume();
                await this.graph.pitch.setPitch(settings.microphonePitchEnabled ? settings.microphonePitchSemitones : 0);
                this.assertActive();
                pitchApplied = true;
            }
            if (track && (noiseChanged || stereoChanged)) {
                try { previousConstraints = track.getConstraints(); }
                catch (cause) { throw new Error("The current microphone capture constraints could not be read.", { cause }); }
                await track.applyConstraints(constraints(settings));
                constraintsApplied = true;
            }
            if (this.graph && (settings.monitor || !this.graph.monitorPlayer.paused)
                && (patch.monitorDeviceId != null || patch.monitor != null)) {
                monitorAttempted = true;
                await this.routeMonitor(this.graph);
            }
            if (reroute) await this.setSending(true);
        } catch (error) {
            if (request !== this.settingsRequest) {
                if (pitchAttempted && !pitchApplied && pitchRequest === this.pitchRequest) this.pitchFailed(error);
                return;
            }
            const restored = { ...previous };
            let failure = error;
            if (pitchAttempted && this.graph) {
                try { await this.graph.pitch.setPitch(previous.microphonePitchEnabled ? previous.microphonePitchSemitones : 0); }
                catch (restoreError) {
                    restored.microphonePitchEnabled = false;
                    failure = new Error(`${errorText(error)} The previous microphone pitch could not be restored: ${errorText(restoreError)}`);
                }
            }
            if (constraintsApplied && track) {
                try { await track.applyConstraints(constraints(previous)); }
                catch (restoreError) {
                    restored.noiseFilter = settings.noiseFilter;
                    restored.microphoneStereo = settings.microphoneStereo;
                    failure = new Error(`${errorText(error)} The previous microphone processing could not be restored: ${errorText(restoreError)}`);
                }
            }
            if (monitorAttempted) { this.graph?.monitorPlayer.pause(); restored.monitor = false; }
            if (request !== this.settingsRequest) return;
            this.emit({ settings: restored });
            this.applySettings();
            this.report(failure);
            throw failure;
        }
        try { await this.persist(); }
        catch (error) { this.report(error); throw error; }
    }

    setMicrophoneMuted(value: boolean): void {
        this.assertActive();
        this.emit({ microphoneMuted: value });
        this.applySettings();
    }

    setSending(value: boolean): Promise<void> {
        this.assertActive();
        const request = ++this.sendRequest;
        if (!value) {
            this.graph?.voicePlayer.pause();
            this.emit({ sending: false, status: "Voice output off." });
        }
        const operation = this.sendTail.then(() => this.busy(() => this.changeSending(value, request)));
        this.sendTail = operation.then(() => undefined, () => undefined);
        return operation;
    }

    async syncVoice(connected: boolean): Promise<void> {
        this.assertActive();
        if (connected && this.state.settings.sendToVoice) {
            if (!this.state.sending) await this.setSending(true);
            return;
        }
        if (this.state.sending) await this.setSending(false);
        if (!connected && !this.state.settings.monitor && this.microphoneStream) {
            this.microphoneRequest++;
            this.microphoneSource?.disconnect();
            this.microphoneStream.getTracks().forEach(track => track.stop());
            this.microphoneSource = undefined;
            this.microphoneStream = undefined;
            this.emit({ microphoneReady: false, inputLevel: 0, status: "Join a voice channel to send your mix." });
        }
    }

    private async changeSending(value: boolean, request: number): Promise<void> {
        if (request !== this.sendRequest) return;
        if (!value) { await this.adapters.setDiscordMixedInput(false); return; }
        await this.ensureMicrophone();
        await this.refreshDevices();
        if (request !== this.sendRequest || this.disposed) return;
        const graph = await this.ensureGraph();
        const cable = this.adapters.voiceTransport !== "stream";
        if (cable) {
            const output = this.state.outputDevices.find(device => device.id === this.state.settings.outputDeviceId);
            if (!output || !isCablePlayback(output.label) || output.id === "default")
                throw new Error("Choose CABLE Input (VB-Audio Virtual Cable) as the voice output device.");
            if (typeof graph.voicePlayer.setSinkId !== "function") throw new Error("This client cannot route audio to the virtual cable.");
            await graph.voicePlayer.setSinkId(output.id);
        }
        if (request !== this.sendRequest || this.disposed) return;
        try {
            await this.adapters.setDiscordMixedInput(true, graph.voiceDestination.stream);
            if (request !== this.sendRequest || this.disposed) {
                await this.adapters.setDiscordMixedInput(false);
                return;
            }
            if (cable) await graph.voicePlayer.play();
            if (request !== this.sendRequest || this.disposed) {
                graph.voicePlayer.pause();
                await this.adapters.setDiscordMixedInput(false);
                return;
            }
            this.emit({ sending: true, status: cable
                ? "Microphone, soundboard and music are routed through the virtual cable."
                : "Microphone, soundboard and music are connected to the client voice input." });
        } catch (error) {
            graph.voicePlayer.pause();
            this.emit({ sending: false });
            try { await this.adapters.setDiscordMixedInput(false); }
            catch (restoreError) { throw new Error(`${errorText(error)} The previous Discord input could not be restored: ${errorText(restoreError)}`); }
            throw error;
        }
    }

    private async buffer(asset: AudioAsset): Promise<AudioBuffer> {
        const cached = this.buffers.get(asset.id);
        if (cached) return cached;
        const graph = await this.ensureGraph();
        const buffer = await graph.context.decodeAudioData(await asset.blob.arrayBuffer());
        this.assertActive();
        const bytes = buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
        if (!Number.isFinite(buffer.duration) || buffer.duration <= 0 || bytes > MAX_DECODED_BYTES)
            throw new Error("This audio file is too large to decode safely. Use a shorter or smaller file.");
        let retained = bytes;
        for (const value of this.buffers.values()) retained += value.length * value.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
        for (const [id, value] of this.buffers) {
            if (retained <= MAX_DECODED_BYTES) break;
            if (id === this.state.currentTrackId || this.pendingSoundIds.has(id) || Array.from(this.soundSources.values()).includes(id)) continue;
            this.buffers.delete(id);
            retained -= value.length * value.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
        }
        if (retained > MAX_DECODED_BYTES) throw new Error("Stop the current audio before loading another large file.");
        this.buffers.set(asset.id, buffer);
        return buffer;
    }

    async importSounds(): Promise<void> { await this.importAssets(false); }
    async importMusic(): Promise<void> { await this.importAssets(true); }

    private onlineSound(name: string, blob: Blob): AudioAsset {
        if (typeof name !== "string" || !name.trim()) throw new Error("Choose a sound with a name.");
        if (!(blob instanceof Blob) || !blob.size || blob.size > MAX_FILE_BYTES
            || (blob.type && !blob.type.startsWith("audio/") && blob.type !== "application/octet-stream"))
            throw new Error("Choose an audio sound smaller than 32 MB.");
        return { id: crypto.randomUUID(), name: name.trim().slice(0, 200), duration: 0, favorite: false, blob };
    }

    private assertLibraryCapacity(blob: Blob): void {
        const totalBytes = [...this.assets.values(), ...this.tracks.values()].reduce((sum, item) => sum + item.blob.size, 0);
        if (this.assets.size + this.tracks.size >= MAX_ASSETS || totalBytes + blob.size > MAX_LIBRARY_BYTES)
            throw new Error("The local audio library is full. The limit is 128 files and 256 MB.");
    }

    private async storeAsset(asset: AudioAsset, music: boolean): Promise<void> {
        this.assertActive();
        this.assertLibraryCapacity(asset.blob);
        (music ? this.tracks : this.assets).set(asset.id, asset);
        if (!music) {
            const slot = this.state.slots.indexOf(null);
            if (slot !== -1) {
                const slots = this.state.slots.slice();
                slots[slot] = asset.id;
                this.emit({ slots });
            }
        } else if (!this.state.currentTrackId) this.emit({ currentTrackId: asset.id, musicTime: 0 });
        this.syncLibrary();
        await this.persist();
    }

    async importOnlineSound(name: string, blob: Blob): Promise<string> {
        return this.busy(async () => {
            const asset = this.onlineSound(name, blob);
            this.assertLibraryCapacity(blob);
            try {
                asset.duration = (await this.buffer(asset)).duration;
                await this.storeAsset(asset, false);
                return asset.id;
            } finally {
                if (!this.assets.has(asset.id)) this.buffers.delete(asset.id);
            }
        });
    }

    async previewOnlineSound(name: string, blob: Blob): Promise<void> {
        const request = this.playbackRequest;
        await this.busy(async () => { await this.startSound(this.onlineSound(name, blob), true, request); });
    }

    private releaseAudio(audio: PreparedAudio): void {
        audio.player.onended = null;
        audio.player.onerror = null;
        audio.player.pause();
        audio.player.removeAttribute("src");
        audio.player.load();
        URL.revokeObjectURL(audio.url);
    }

    private musicMetadata(blob: Blob, playback: boolean): Promise<PreparedAudio> {
        this.assertActive();
        const player = new Audio();
        player.preload = "metadata";
        const url = URL.createObjectURL(blob);
        return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (error?: Error) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                player.removeEventListener("loadedmetadata", loaded);
                player.removeEventListener("error", failed);
                this.metadataTasks.delete(cancel);
                this.musicLoads.delete(cancel);
                const audio = { player, url, duration: player.duration };
                if (error) { this.releaseAudio(audio); reject(error); }
                else resolve(audio);
            };
            const loaded = () => {
                if (!Number.isFinite(player.duration) || player.duration <= 0) {
                    finish(new Error("Choose a music file with a valid finite duration."));
                    return;
                }
                finish();
            };
            const failed = () => finish(new Error("This music file could not be read. Choose a supported audio format."));
            const cancel = () => finish(new Error("Music loading was cancelled."));
            const timeout = setTimeout(() => finish(new Error("Reading music metadata took too long. Try another local audio file.")), METADATA_TIMEOUT);
            this.metadataTasks.add(cancel);
            if (playback) this.musicLoads.add(cancel);
            player.addEventListener("loadedmetadata", loaded);
            player.addEventListener("error", failed);
            try {
                player.src = url;
                player.load();
            } catch (error) { finish(new Error(errorText(error))); }
        });
    }

    private async importAssets(music: boolean): Promise<void> {
        await this.busy(async () => {
            const files = await this.adapters.chooseAudioFiles();
            this.assertActive();
            for (const file of files) {
                if (!(file instanceof Blob) || !file.size || file.size > (music ? MAX_MUSIC_FILE_BYTES : MAX_FILE_BYTES)
                    || !(file.type.startsWith("audio/") || AUDIO_EXTENSIONS.test(file.name)))
                    throw new Error(music ? "Choose a music file smaller than 128 MB." : "Choose a sound file smaller than 32 MB.");
                this.assertLibraryCapacity(file);
                const asset: AudioAsset = {
                    id: crypto.randomUUID(), name: file.name.replace(/\.[^.]+$/, "").slice(0, 200),
                    duration: 0, favorite: false, blob: file
                };
                if (music) {
                    const audio = await this.musicMetadata(asset.blob, false);
                    asset.duration = audio.duration;
                    this.releaseAudio(audio);
                } else asset.duration = (await this.buffer(asset)).duration;
                try { await this.storeAsset(asset, music); }
                finally { if (!music && !this.assets.has(asset.id)) this.buffers.delete(asset.id); }
            }
        });
    }

    assignSlot(index: number, soundId: string | null): void {
        this.assertActive();
        if (!Number.isInteger(index) || index < 0 || index >= SLOT_COUNT || (soundId != null && !this.assets.has(soundId)))
            throw new Error("Choose an available sound and slot.");
        const slots = this.state.slots.slice();
        slots[index] = soundId;
        this.emit({ slots });
        void this.persist().catch(error => this.report(error));
    }

    toggleFavorite(soundId: string): void {
        this.assertActive();
        const sound = this.assets.get(soundId);
        if (!sound) return;
        this.assets.set(soundId, { ...sound, favorite: !sound.favorite });
        this.syncLibrary();
        void this.persist().catch(error => this.report(error));
    }

    async playSound(soundId: string, preview = false): Promise<void> {
        const request = this.playbackRequest;
        await this.busy(async () => {
            const asset = this.assets.get(soundId);
            if (!asset) throw new Error("This sound is no longer in the library.");
            await this.startSound(asset, preview, request);
        });
    }

    private async startSound(asset: AudioAsset, preview: boolean, request: number): Promise<void> {
        if (this.soundSources.size + this.pendingSoundIds.size >= MAX_SOUND_SOURCES)
            throw new Error("Stop a playing sound before starting another.");
        this.pendingSoundIds.add(asset.id);
        let started = false;
        try {
            const buffer = await this.buffer(asset);
            if (request !== this.playbackRequest) return;
            const graph = await this.ensureGraph();
            if (request !== this.playbackRequest) return;
            await this.routeMonitor(graph);
            this.assertActive();
            if (request !== this.playbackRequest) return;
            if (this.soundSources.size >= MAX_SOUND_SOURCES) throw new Error("Stop a playing sound before starting another.");
            const source = graph.context.createBufferSource();
            source.buffer = buffer;
            source.connect(preview ? graph.previews : graph.sounds);
            this.soundSources.set(source, asset.id);
            source.onended = () => {
                this.releaseSoundSource(source);
                this.emit({ activeSoundIds: Array.from(new Set(this.soundSources.values())) });
            };
            try { source.start(); }
            catch (error) { this.releaseSoundSource(source); throw error; }
            started = true;
            this.emit({ activeSoundIds: Array.from(new Set(this.soundSources.values())) });
        } finally {
            this.pendingSoundIds.delete(asset.id);
            if (!started && !this.assets.has(asset.id)) this.buffers.delete(asset.id);
        }
    }

    private releaseSoundSource(source: AudioBufferSourceNode): void {
        const id = this.soundSources.get(source);
        source.onended = null;
        source.disconnect();
        this.soundSources.delete(source);
        if (id && !this.assets.has(id)) this.buffers.delete(id);
    }

    private currentMusicTime(): number {
        const duration = this.tracks.get(this.state.currentTrackId ?? "")?.duration ?? 0;
        const playback = this.musicPlayback;
        return clamp(playback?.id === this.state.currentTrackId ? playback.player.currentTime : this.musicOffset, 0, duration);
    }

    private stopMusic(reset: boolean): void {
        this.musicRequest++;
        this.musicOffset = reset ? 0 : this.currentMusicTime();
        for (const cancel of Array.from(this.musicLoads)) cancel();
        const playback = this.musicPlayback;
        if (playback) {
            playback.player.pause();
            if (reset && Number.isFinite(playback.player.duration)) playback.player.currentTime = 0;
        }
        this.emit({ musicPlaying: false, musicTime: this.musicOffset });
    }

    private releaseMusic(): void {
        if (!this.musicPlayback) return;
        const playback = this.musicPlayback;
        this.musicPlayback = undefined;
        playback.source.disconnect();
        this.releaseAudio(playback);
    }

    private async playMusic(): Promise<void> {
        const request = ++this.musicRequest;
        const asset = this.tracks.get(this.state.currentTrackId ?? "");
        if (!asset) throw new Error("Import a music file first.");
        const graph = await this.ensureGraph();
        if (request !== this.musicRequest || this.disposed) return;
        let playback = this.musicPlayback;
        if (playback?.id !== asset.id) {
            let audio: PreparedAudio;
            try { audio = await this.musicMetadata(asset.blob, true); }
            catch (error) {
                if (request !== this.musicRequest || this.disposed) return;
                throw error;
            }
            if (request !== this.musicRequest || this.disposed) { this.releaseAudio(audio); return; }
            let source: MediaElementAudioSourceNode;
            try {
                source = graph.context.createMediaElementSource(audio.player);
                source.connect(graph.music);
            } catch (error) { this.releaseAudio(audio); throw error; }
            this.releaseMusic();
            playback = { ...audio, id: asset.id, source };
            this.musicPlayback = playback;
            const current = playback;
            playback.player.onended = () => {
                if (this.musicPlayback !== current || this.disposed) return;
                this.musicOffset = 0;
                this.emit({ musicPlaying: false, musicTime: 0 });
                void this.advanceMusic().catch(error => this.report(error));
            };
            playback.player.onerror = () => {
                if (this.musicPlayback !== current || this.disposed) return;
                this.stopMusic(false);
                this.releaseMusic();
                this.report(new Error("The music file could not be played. Try another local audio file."));
            };
        }
        await this.routeMonitor(graph);
        this.assertActive();
        if (request !== this.musicRequest || this.musicPlayback !== playback) return;
        if (this.musicOffset >= playback.duration) this.musicOffset = 0;
        playback.player.currentTime = this.musicOffset;
        try { await playback.player.play(); }
        catch (error) {
            if (request !== this.musicRequest || this.disposed) return;
            throw error;
        }
        if (request !== this.musicRequest || this.disposed || this.musicPlayback !== playback) return;
        this.emit({ musicPlaying: true, musicTime: this.musicOffset });
    }

    async selectTrack(trackId: string): Promise<void> {
        await this.busy(async () => {
            if (!this.tracks.has(trackId)) throw new Error("The selected track is unavailable.");
            const playing = this.state.musicPlaying;
            this.stopMusic(true);
            this.emit({ currentTrackId: trackId, musicTime: 0 });
            if (playing) await this.playMusic();
        });
    }

    async toggleMusic(): Promise<void> {
        await this.busy(async () => {
            if (this.state.musicPlaying) { this.stopMusic(false); return; }
            if (!this.state.currentTrackId) this.emit({ currentTrackId: this.tracks.keys().next().value ?? null });
            await this.playMusic();
        });
    }

    private async advanceMusic(): Promise<void> {
        const ids = Array.from(this.tracks.keys());
        const index = ids.indexOf(this.state.currentTrackId ?? "");
        if (this.state.settings.repeatMusic) { await this.playMusic(); return; }
        if (!this.state.settings.shuffleMusic && index === ids.length - 1) return;
        await this.moveTrack(1, true);
    }

    private async moveTrack(direction: number, play: boolean): Promise<void> {
        const ids = Array.from(this.tracks.keys());
        if (!ids.length) return;
        const current = ids.indexOf(this.state.currentTrackId ?? "");
        let index = (Math.max(0, current) + direction + ids.length) % ids.length;
        if (this.state.settings.shuffleMusic && ids.length > 1) {
            const candidates = ids.filter(id => id !== this.state.currentTrackId);
            const random = new Uint32Array(1);
            crypto.getRandomValues(random);
            index = ids.indexOf(candidates[random[0] % candidates.length]);
        }
        this.stopMusic(true);
        this.emit({ currentTrackId: ids[index], musicTime: 0 });
        if (play) await this.playMusic();
    }

    async nextTrack(): Promise<void> { await this.busy(() => this.moveTrack(1, this.state.musicPlaying)); }
    async previousTrack(): Promise<void> {
        await this.busy(async () => {
            if (this.currentMusicTime() > 3) { this.seekMusic(0); return; }
            await this.moveTrack(-1, this.state.musicPlaying);
        });
    }

    seekMusic(seconds: number): void {
        this.assertActive();
        const asset = this.tracks.get(this.state.currentTrackId ?? "");
        if (!asset) return;
        this.musicOffset = clamp(seconds, 0, asset.duration);
        if (this.musicPlayback?.id === asset.id) this.musicPlayback.player.currentTime = this.musicOffset;
        this.emit({ musicTime: this.musicOffset });
    }

    stopAll(): void {
        this.playbackRequest++;
        this.stopMusic(true);
        for (const source of this.soundSources.keys()) { source.onended = null; source.stop(); this.releaseSoundSource(source); }
        this.emit({ activeSoundIds: [] });
    }

    async dispose(): Promise<void> {
        if (this.disposed) return;
        this.disposed = true;
        this.microphoneRequest++;
        this.sendRequest++;
        for (const cancel of Array.from(this.metadataTasks)) cancel();
        navigator.mediaDevices?.removeEventListener("devicechange", this.deviceChange);
        if (this.meter) clearInterval(this.meter);
        this.stopAll();
        this.releaseMusic();
        this.microphoneSource?.disconnect();
        this.microphoneStream?.getTracks().forEach(track => track.stop());
        this.microphoneSource = undefined;
        this.microphoneStream = undefined;
        const { graph } = this;
        if (graph) {
            graph.pitch.dispose();
            graph.spatial.dispose();
            graph.voicePlayer.pause(); graph.monitorPlayer.pause();
            graph.voicePlayer.srcObject = graph.monitorPlayer.srcObject = null;
            graph.voiceDestination.stream.getTracks().forEach(track => track.stop());
            graph.monitorDestination.stream.getTracks().forEach(track => track.stop());
        }
        try {
            await this.sendTail;
            await this.adapters.setDiscordMixedInput(false);
            await this.saveTail;
        } finally {
            await graph?.context.close();
            this.graph = undefined;
            this.buffers.clear();
            this.listeners.clear();
        }
    }
}

export async function createSoundboardEngine(adapters: EngineAdapters): Promise<SoundboardEngine> {
    const engine = new SoundboardEngine(adapters);
    await engine.initialize();
    return engine;
}

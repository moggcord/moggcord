/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Logger } from "@utils/Logger";
import type { Patch } from "@utils/types";
import { MediaEngineStore, UserStore } from "@webpack/common";

interface VoiceInput {
    stream: MediaStream | null;
    enable(): Promise<unknown>;
    mute?: boolean;
    _mute?: boolean;
    _audioFilter?: { dispose(): void; };
}

interface VoiceConnection {
    context: string;
    userId: string;
    input: { audio: VoiceInput; };
    audioTransceiver?: {
        sender: {
            track: MediaStreamTrack | null;
            getParameters?(): RTCRtpSendParameters;
            getStats?(): Promise<RTCStatsReport>;
        };
        mid?: string | null;
    };
    pc?: {
        getTransceivers(): unknown[];
        localDescription?: RTCSessionDescriptionInit | null;
        remoteDescription?: RTCSessionDescriptionInit | null;
        getStats?(): Promise<RTCStatsReport>;
    };
    daveSessionManager?: { currentEncryptorProtocolVersion?: number; };
}

interface ResourceEngine {
    fetchAsyncResources(options: unknown): Promise<unknown>;
    getSupportedSecureFramesProtocolVersion(): number;
    dave?: { MaxSupportedProtocolVersion(): number; };
}

export interface VoiceStereoDiagnostics {
    checkedAt: string;
    summary: string;
    details: string[];
    status: "no-voice" | "mix-off" | "unverified" | "stereo-requested" | "mono";
}

interface OpusPreferences {
    stereo?: number;
    spropStereo?: number;
}

interface VoiceStatsSnapshot {
    packets: number;
    bytes: number;
    packetSendDelay?: number;
    peerRoundTripTime?: number;
    peerJitter?: number;
    peerPacketsLost?: number;
    peerFractionLost?: number;
    iceRoundTripTime?: number;
}

const logger = new Logger("SoundboardStudioVoice");
const compatibilityMarker = "soundboardStudioDriverlessReady";
const owners = new WeakMap<VoiceInput, VoiceConnection>();
const replacements = new WeakMap<VoiceInput, MediaStream>();
const exportedStreams = new Set<MediaStream>();
const readyEngines = new WeakSet<object>();
const failedEngines = new WeakSet<object>();
const preparations = new WeakMap<object, Promise<unknown>>();
const RESOURCE_TIMEOUT_MS = 15_000;
const SENDER_TIMEOUT_MS = 1_500;
let daveStoreReady = false;
let stereoEnabled = true;
let enabled = false;
let mixedStream: MediaStream | undefined;
let revision = 0;
let pending = Promise.resolve();

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function isVoiceInput(value: unknown): value is VoiceInput {
    return isRecord(value) && typeof value.enable === "function";
}

function markedConstructor(value: unknown): boolean {
    return typeof value === "function" && Reflect.get(value, compatibilityMarker) === true;
}

function markedEngine(value: unknown): value is Record<string, unknown> {
    return isRecord(value) && markedConstructor(value.constructor);
}

function isResourceEngine(value: unknown): value is ResourceEngine {
    return isRecord(value) && typeof value.fetchAsyncResources === "function"
        && typeof value.getSupportedSecureFramesProtocolVersion === "function";
}

function capabilities() {
    const sender = typeof RTCRtpSender === "function" ? RTCRtpSender.prototype : undefined;
    return {
        audioContext: typeof AudioContext === "function",
        mediaStream: typeof MediaStream === "function",
        wasm: typeof WebAssembly === "object",
        crypto: typeof globalThis.crypto?.subtle === "object",
        worker: typeof Worker === "function",
        addTransceiver: typeof RTCPeerConnection === "function" && typeof RTCPeerConnection.prototype.addTransceiver === "function",
        transform: Boolean(sender && "transform" in sender && typeof RTCRtpScriptTransform === "function"),
        createEncodedStreams: Boolean(sender && "createEncodedStreams" in sender),
        isolation: globalThis.crossOriginIsolated === true
    };
}

function canUseEncryptedBrowserVoice(value: ReturnType<typeof capabilities>): boolean {
    return value.audioContext && value.mediaStream && value.wasm && value.crypto && value.worker
        && value.addTransceiver && (value.transform || value.createEncodedStreams);
}

function isElectronRuntime(): boolean {
    return typeof window === "object" && Reflect.get(window, "DiscordNative") != null
        || typeof navigator === "object" && /\bElectron\//i.test(navigator.userAgent);
}

function desktopBrowserVideoReady(): boolean {
    if (!canUseEncryptedBrowserVoice(capabilities()) || typeof RTCRtpSender !== "function" || typeof RTCRtpReceiver !== "function"
        || typeof RTCRtpSender.getCapabilities !== "function" || typeof RTCRtpReceiver.getCapabilities !== "function") return false;
    try {
        const sender = RTCRtpSender.getCapabilities("video");
        const receiver = RTCRtpReceiver.getCapabilities("video");
        const usable = (codec: RTCRtpCodec): boolean => codec.clockRate === 90000 && /^video\/(?:VP8|VP9|H264|AV1)$/i.test(codec.mimeType);
        return sender?.codecs.some(codec => usable(codec)
            && receiver?.codecs.some(other => usable(other) && other.mimeType.toLowerCase() === codec.mimeType.toLowerCase())) === true;
    } catch { return false; }
}

export function browserVideoSupported(original: boolean): boolean {
    return isElectronRuntime() ? desktopBrowserVideoReady() : original;
}

function actualDaveProtocol(engine: ResourceEngine): number {
    const version = engine.getSupportedSecureFramesProtocolVersion();
    if (!engine.dave || typeof engine.dave.MaxSupportedProtocolVersion !== "function"
        || !Number.isInteger(version) || version <= 0 || version !== engine.dave.MaxSupportedProtocolVersion())
        throw new Error("Encrypted browser voice did not initialize a supported DAVE protocol.");
    return version;
}

function encryptedEngineReady(): boolean {
    const engine: unknown = MediaEngineStore?.getMediaEngine();
    if (!markedEngine(engine) || !isResourceEngine(engine) || !readyEngines.has(engine) || failedEngines.has(engine)) return false;
    try { return actualDaveProtocol(engine) > 0; }
    catch { return false; }
}

function encryptedConnectionReady(input: VoiceInput): boolean {
    const connection = owners.get(input);
    const version = connection?.daveSessionManager?.currentEncryptorProtocolVersion;
    return encryptedEngineReady() && typeof version === "number" && version > 0;
}

function requestNativeFallback(engine: object, fallback: (reason: string) => void): void {
    if (failedEngines.has(engine)) return;
    failedEngines.add(engine);
    readyEngines.delete(engine);
    logger.warn("Encrypted browser voice is unavailable. Restoring Discord's native voice backend.");
    try { fallback("DAVE initialization failed. Native Discord voice will be restored; Soundboard Studio is disabled."); }
    catch { logger.warn("Native voice recovery could not be requested. Restart Discord with Soundboard Studio disabled."); }
}

async function beforeTimeout<T>(promise: Promise<T>, timeout: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([promise, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Encrypted browser voice initialization timed out.")), timeout);
        })]);
    } finally { clearTimeout(timer); }
}

function engineConnections(): Set<unknown> | undefined {
    const engine: unknown = MediaEngineStore?.getMediaEngine();
    if (!isRecord(engine) || !markedConstructor(engine.constructor) || !(engine.connections instanceof Set)) return;
    return engine.connections;
}

function ownVoiceConnection(value: unknown): value is VoiceConnection {
    const userId = UserStore?.getCurrentUser()?.id;
    return typeof userId === "string" && Boolean(userId) && isRecord(value)
        && value.context === "default" && value.userId === userId
        && isRecord(value.input) && isVoiceInput(value.input.audio);
}

function currentInput(): VoiceInput | undefined {
    const connections = engineConnections();
    if (!connections) return;
    for (const connection of connections) {
        if (ownVoiceConnection(connection) && owners.get(connection.input.audio) === connection)
            return connection.input.audio;
    }
}

function isCurrentInput(input: VoiceInput): boolean {
    const connection = owners.get(input);
    return ownVoiceConnection(connection) && connection.input.audio === input
        && engineConnections()?.has(connection) === true;
}

function stopExports(): void {
    for (const stream of exportedStreams) stream.getTracks().forEach(track => track.stop());
    exportedStreams.clear();
}

function disposeInputFilter(input: VoiceInput): void {
    const filter = input._audioFilter;
    input._audioFilter = undefined;
    try { filter?.dispose(); }
    catch { logger.warn("Discord's replaced microphone filter did not close cleanly."); }
}

async function waitForSender(input: VoiceInput, stream: MediaStream, requestedRevision: number): Promise<void> {
    const track = stream.getAudioTracks()[0];
    const deadline = Date.now() + SENDER_TIMEOUT_MS;
    while (requestedRevision === revision && isCurrentInput(input) && track?.readyState === "live") {
        if (owners.get(input)?.audioTransceiver?.sender.track === track) return;
        if (Date.now() >= deadline) break;
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    if (requestedRevision !== revision) throw new Error("The voice output request was cancelled.");
    throw new Error("Discord did not adopt the soundboard audio track. Voice output remains off.");
}

async function restoreInput(input: VoiceInput, requestedRevision: number): Promise<void> {
    if (!isCurrentInput(input) || !replacements.has(input) || replacements.get(input) !== input.stream) return;
    disposeInputFilter(input);
    await input.enable();
    if (input.stream instanceof MediaStream && requestedRevision === revision && isCurrentInput(input))
        await waitForSender(input, input.stream, requestedRevision);
}

export const driverlessPatches: Omit<Patch, "plugin">[] = [
    {
        find: 'CAMERA_BACKGROUND_LIVE="cameraBackgroundLive"',
        replacement: {
            match: /\[(\i\.\i\.NATIVE),(\i\.\i\.WEBRTC)\](?=\.find\(\i=>(\i)\(\i\)\.supported\(\)\))/,
            replace: " $self.browserFirst($1,$2,()=>$3($2))"
        }
    },
    {
        find: '"MediaEngineWebRTC"',
        group: true,
        replacement: [
            {
                match: /(\i=new \i\.\i\("MediaEngineWebRTC"\);class \i extends \i\.\i\{)/,
                replace: "$1static soundboardStudioDriverlessReady=true;"
            },
            {
                match: /this\.input=new \i\(\i\.audioContext\),/,
                replace: "$&$self.registerVoiceInput(this.input.audio,this),"
            },
            {
                match: /return this\.updateMode\(\),this\.updateAudioTracks\(\),/,
                replace: "return $self.replaceVoiceInputStream(this),this.updateMode(),this.updateAudioTracks(),"
            },
            {
                match: /(\i\.onerror=\i=>\{)(this\.logger\.error\("Encryption worker error",\i\))/,
                replace: "$1$self.reportDaveWorkerFailure($self.fallbackToNativeVoice),$2"
            },
            {
                match: /(\i\.onmessageerror=\i=>\{)(this\.logger\.error\("Encryption worker message error",\i\))/,
                replace: "$1$self.reportDaveWorkerFailure($self.fallbackToNativeVoice),$2"
            },
            {
                match: /try\{await (\i)\.setLocalDescription\((\i)\)\}catch\((\i)\)\{this\.logger\.warn\(`Failed to set local offer:/,
                replace: "$2.sdp=$self.stereoOffer(this,$2.sdp);$&"
            },
            {
                match: /try\{await (\i)\.setRemoteDescription\((\i)\)\}catch\((\i)\)\{this\.logger\.warn\(`Failed to set remote answer:/,
                replace: "$2=$self.stereoAnswer(this,$2);$&"
            },
            {
                match: /this\.mute\|\|this\.setSpeaking\((\i)\),(?=this\.emit\("voiceactivity",)/,
                replace: "this.mute||this.setSpeaking($self.mixedVoiceActivity(this,$1)),"
            },
            {
                match: /case (\i)\.O5\.VIDEO:return (\i)\.g7;/,
                replace: "case $1.O5.VIDEO:return $self.browserVideoSupported($2.g7);"
            },
            {
                match: /this\.videoSupported=(\i)\.g7;/,
                replace: "this.videoSupported=$self.browserVideoSupported($1.g7);"
            },
            {
                match: /setGoLiveSource\((\i),(\i)\)\{/,
                replace: "$&if($self.routeDesktopSource(this,$1,$2))return;"
            },
            {
                match: /(static async get\((\i),\i,\i\)\{[^;]+;if\(navigator\.mediaDevices\?\.getDisplayMedia!=null\)return new \i\()await navigator\.mediaDevices\.getDisplayMedia\((\i)\)/,
                replace: "$1await $self.desktopMedia($2,$3)"
            }
        ]
    },
    {
        find: '"DAVE preload failed:"',
        group: true,
        replacement: [
            {
                match: /(\i=)(\(0,\i\.hB\)\(\(0,\i\.WI\)\(\)\))/,
                replace: "$1($self.markDaveStoreReady(),$2)"
            },
            {
                match: /fetchAsyncResources\(\)\{let (\i)=\{fetchDave:([^}]+)\};return (\i)\.fetchAsyncResources\(\1\)\}/,
                replace: "fetchAsyncResources(){let $1={fetchDave:$2};return $self.prepareVoiceResources($3,$1,$self.fallbackToNativeVoice)}"
            },
            {
                match: /getSupportedSecureFramesProtocolVersion\(\)\{return (\i)\.getSupportedSecureFramesProtocolVersion\(\)\}/,
                replace: "getSupportedSecureFramesProtocolVersion(){return $self.getDaveProtocolVersion($1,$self.fallbackToNativeVoice)}"
            },
            {
                match: /(\{sourceId:(\i),sound:(\i)\}=\i\.desktopSettings,[\s\S]{0,700}?desktopSource:\{id:\2,)(?=sourcePid:)/,
                replace: "$1soundboardStudioAudio:$3,"
            },
            {
                match: /(setGoLiveSource\(\{desktopDescription:\{id:(\i)\.desktopSource\.id,)(?=soundshareId:)/,
                replace: "$1soundboardStudioAudio:$2.desktopSource.soundboardStudioAudio,"
            }
        ]
    }
];

export function markDaveStoreReady(): void {
    daveStoreReady = true;
}

export function browserFirst<T>(nativeType: T, webRTCType: T, loadWebRTC?: () => unknown): T[] {
    const available = capabilities();
    try {
        if (daveStoreReady && canUseEncryptedBrowserVoice(available) && (!isElectronRuntime() || desktopBrowserVideoReady())
            && markedConstructor(loadWebRTC?.())) {
            logger.info("Selecting encrypted browser voice", available);
            return [webRTCType, nativeType];
        }
    } catch {
        logger.warn("The browser voice backend could not be prepared. Discord's original backend was kept.");
    }
    logger.info("Keeping native voice", available);
    return [nativeType, webRTCType];
}

export function prepareVoiceResources(value: unknown, options: unknown, fallback: (reason: string) => void): Promise<unknown> {
    if (!isResourceEngine(value)) return Promise.reject(new Error("Discord's voice resource loader is unavailable."));
    if (!markedEngine(value)) return value.fetchAsyncResources(options);
    const existing = preparations.get(value);
    if (existing) return existing;
    const preparation = (async () => {
        try {
            if (!daveStoreReady || !canUseEncryptedBrowserVoice(capabilities()))
                throw new Error("This client does not support encrypted browser voice.");
            await beforeTimeout(value.fetchAsyncResources({ ...(isRecord(options) ? options : {}), fetchDave: true }), RESOURCE_TIMEOUT_MS);
            if (failedEngines.has(value)) throw new Error("Encrypted browser voice initialization was cancelled.");
            const protocolVersion = actualDaveProtocol(value);
            readyEngines.add(value);
            logger.info("Encrypted browser voice resources initialized", { protocolVersion });
        } catch (error) {
            requestNativeFallback(value, fallback);
            throw error;
        }
    })();
    preparations.set(value, preparation);
    return preparation;
}

export function getDaveProtocolVersion(value: unknown, fallback: (reason: string) => void): number {
    if (!isResourceEngine(value)) throw new Error("Discord's voice protocol is unavailable.");
    if (!markedEngine(value)) return value.getSupportedSecureFramesProtocolVersion();
    try {
        if (!readyEngines.has(value) || failedEngines.has(value)) throw new Error("Encrypted browser voice is not ready.");
        return actualDaveProtocol(value);
    } catch (error) {
        requestNativeFallback(value, fallback);
        throw error;
    }
}

export function reportDaveWorkerFailure(fallback: (reason: string) => void): void {
    const engine: unknown = MediaEngineStore?.getMediaEngine();
    if (markedEngine(engine)) requestNativeFallback(engine, fallback);
}

export function shouldUseStereo(connection: unknown): connection is VoiceConnection {
    return stereoEnabled && ownVoiceConnection(connection) && owners.get(connection.input.audio) === connection
        && engineConnections()?.has(connection) === true && encryptedEngineReady();
}

export function stereoOffer(connection: unknown, sdp: string | undefined): string | undefined {
    if (typeof sdp !== "string" || !shouldUseStereo(connection) || !connection.audioTransceiver) return sdp;
    try {
        const separator = sdp.includes("\r\n") ? "\r\n" : "\n";
        const lines = sdp.split(separator);
        const sections = lines.flatMap((line, index) => line.startsWith("m=") ? [index] : []);
        const { mid } = connection.audioTransceiver;
        let start = -1;
        let end = lines.length;
        for (let index = 0; index < sections.length; index++) {
            const first = sections[index];
            const last = sections[index + 1] ?? lines.length;
            if (!lines[first].startsWith("m=audio ")) continue;
            if (typeof mid === "string" && mid.length > 0) {
                if (!lines.slice(first + 1, last).includes(`a=mid:${mid}`)) continue;
            } else if (index !== 0 || connection.pc?.getTransceivers()[0] !== connection.audioTransceiver) continue;
            start = first;
            end = last;
            break;
        }
        if (start < 0) return sdp;
        const audio = lines.slice(start, end);
        const offered = new Set(audio[0].trim().split(/\s+/).slice(3));
        const opus = new Set(audio.flatMap(line => {
            const match = /^a=rtpmap:(\d+)\s+opus\/48000\/2\s*$/i.exec(line);
            return match && offered.has(match[1]) ? [match[1]] : [];
        }));
        if (!opus.size) return sdp;
        const configured = new Set<string>();
        const updated = audio.map(line => {
            const match = /^(a=fmtp:(\d+)[ \t]+)(.*)$/i.exec(line);
            if (!match || !opus.has(match[2])) return line;
            configured.add(match[2]);
            const parameters = match[3].split(";").filter(value => !/^\s*(?:stereo|sprop-stereo)\s*=/i.test(value));
            return `${match[1]}${parameters.filter(Boolean).join(";")}${parameters.some(Boolean) ? ";" : ""}stereo=1;sprop-stereo=1`;
        }).flatMap(line => {
            const match = /^a=rtpmap:(\d+)\s+opus\/48000\/2\s*$/i.exec(line);
            return match && opus.has(match[1]) && !configured.has(match[1])
                ? [line, `a=fmtp:${match[1]} stereo=1;sprop-stereo=1`] : [line];
        });
        return [...lines.slice(0, start), ...updated, ...lines.slice(end)].join(separator);
    } catch {
        logger.warn("The owned audio section could not be verified. Discord's original stereo negotiation was kept.");
        return sdp;
    }
}

export function stereoAnswer(connection: unknown, description: RTCSessionDescriptionInit): RTCSessionDescriptionInit {
    if (description.type !== "answer" || typeof description.sdp !== "string") return description;
    const sdp = stereoOffer(connection, description.sdp);
    return sdp === description.sdp ? description : { type: description.type, sdp };
}

function ownedOpusPreferences(description: RTCSessionDescriptionInit | null | undefined, mid: string | null | undefined,
    payloadType: number | undefined): OpusPreferences | undefined {
    if (typeof description?.sdp !== "string" || typeof mid !== "string" || !mid) return;
    const lines = description.sdp.split(/\r?\n/);
    const sections = lines.flatMap((line, index) => line.startsWith("m=") ? [index] : []);
    for (let index = 0; index < sections.length; index++) {
        const audio = lines.slice(sections[index], sections[index + 1] ?? lines.length);
        if (!audio[0].startsWith("m=audio ") || !audio.includes(`a=mid:${mid}`)) continue;
        const offered = new Set(audio[0].trim().split(/\s+/).slice(3));
        const payloads = audio.flatMap(line => {
            const match = /^a=rtpmap:(\d+)\s+opus\/48000\/2\s*$/i.exec(line);
            return match && offered.has(match[1]) ? [Number(match[1])] : [];
        });
        const selected = payloadType !== undefined && payloads.includes(payloadType) ? payloadType
            : payloads.length === 1 ? payloads[0] : undefined;
        if (selected === undefined) return;
        const config = audio.find(line => new RegExp(`^a=fmtp:${selected}\\s`, "i").test(line));
        const parameters = config?.replace(/^a=fmtp:\d+\s+/i, "").split(";") ?? [];
        const read = (name: string) => {
            const value = parameters.find(parameter => parameter.trim().toLowerCase().startsWith(`${name}=`));
            const number = value?.trim().split("=")[1];
            return number === "0" || number === "1" ? Number(number) : undefined;
        };
        return { stereo: read("stereo"), spropStereo: read("sprop-stereo") };
    }
}

function preferenceText(preferences: OpusPreferences | undefined): string {
    if (!preferences) return "unavailable or own audio section not verified";
    return `Opus stereo=${preferences.stereo ?? "unset (default mono)"}, sprop-stereo=${preferences.spropStereo ?? "unset"}`;
}

async function statsWithin(promise: Promise<RTCStatsReport>): Promise<RTCStatsReport> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([promise, new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Voice statistics did not respond.")), 1_000);
        })]);
    } finally { clearTimeout(timer); }
}

async function ownedStats(connection: VoiceConnection, track: MediaStreamTrack): Promise<VoiceStatsSnapshot | undefined> {
    const sender = connection.audioTransceiver?.sender;
    const scoped = typeof sender?.getStats === "function";
    const request = scoped ? sender.getStats!() : connection.pc?.getStats?.();
    if (!request) return;
    const report = await statsWithin(request);
    const candidates = Array.from(report.values()).filter((value: unknown): value is Record<string, unknown> =>
        isRecord(value) && value.type === "outbound-rtp" && (value.kind === "audio" || value.mediaType === "audio"));
    const matches = candidates.filter(value => {
        if (typeof connection.audioTransceiver?.mid === "string" && value.mid === connection.audioTransceiver.mid) return true;
        const source: unknown = typeof value.mediaSourceId === "string" ? report.get(value.mediaSourceId) : undefined;
        return isRecord(source) && source.trackIdentifier === track.id;
    });
    const selected = matches.length === 1 ? matches[0] : scoped && candidates.length === 1 ? candidates[0] : undefined;
    if (!selected || typeof selected.packetsSent !== "number" || typeof selected.bytesSent !== "number"
        || !Number.isFinite(selected.packetsSent) || !Number.isFinite(selected.bytesSent)) return;
    const finite = (value: unknown, minimum = 0, maximum = Infinity) => typeof value === "number" && Number.isFinite(value)
        && value >= minimum && value <= maximum ? value : undefined;
    let remote: unknown = typeof selected.remoteId === "string" ? report.get(selected.remoteId) : undefined;
    if (!isRecord(remote) || remote.type !== "remote-inbound-rtp" || typeof remote.localId === "string" && remote.localId !== selected.id) {
        const matches = Array.from(report.values()).filter((value: unknown): value is Record<string, unknown> =>
            isRecord(value) && value.type === "remote-inbound-rtp" && typeof selected.id === "string" && value.localId === selected.id);
        remote = matches.length === 1 ? matches[0] : undefined;
    }
    const transport: unknown = typeof selected.transportId === "string" ? report.get(selected.transportId) : undefined;
    const candidate: unknown = isRecord(transport) && transport.type === "transport" && typeof transport.selectedCandidatePairId === "string"
        ? report.get(transport.selectedCandidatePairId) : undefined;
    const peer = isRecord(remote) ? remote : {};
    return {
        packets: selected.packetsSent, bytes: selected.bytesSent,
        packetSendDelay: finite(selected.totalPacketSendDelay, 0, Number.MAX_VALUE / 1000),
        peerRoundTripTime: finite(peer.roundTripTime, 0, Number.MAX_VALUE / 1000), peerJitter: finite(peer.jitter, 0, Number.MAX_VALUE / 1000),
        peerPacketsLost: finite(peer.packetsLost, -Infinity), peerFractionLost: finite(peer.fractionLost, 0, 1),
        iceRoundTripTime: isRecord(candidate) && candidate.type === "candidate-pair" ? finite(candidate.currentRoundTripTime, 0, Number.MAX_VALUE / 1000) : undefined
    };
}

function latencyStatsText(first: VoiceStatsSnapshot, second: VoiceStatsSnapshot): string[] {
    const details: string[] = [];
    const sent = second.packets - first.packets;
    if (sent > 0 && first.packetSendDelay !== undefined && second.packetSendDelay !== undefined && second.packetSendDelay >= first.packetSendDelay) {
        const average = (second.packetSendDelay - first.packetSendDelay) / sent * 1000;
        details.push(Number.isFinite(average)
            ? `Own RTP packet queue over the sample: ${average.toFixed(2)} ms average before the OS socket. This excludes capture and pre-RTP processing.`
            : "Own RTP packet queue: unavailable.");
    } else details.push(`Own RTP packet queue: ${sent === 0 ? "no packets in the sample" : "unavailable"}.`);
    const peer: string[] = [];
    if (second.peerRoundTripTime !== undefined) peer.push(`RTCP RTT ${(second.peerRoundTripTime * 1000).toFixed(1)} ms`);
    if (second.peerJitter !== undefined) peer.push(`RTP jitter ${(second.peerJitter * 1000).toFixed(1)} ms`);
    if (second.peerPacketsLost !== undefined) peer.push(`packets lost ${second.peerPacketsLost}`);
    if (second.peerFractionLost !== undefined) peer.push(`reported loss ${(second.peerFractionLost * 100).toFixed(2)}%`);
    details.push(`Immediate RTC peer report: ${peer.length ? peer.join(", ") : "unavailable"}.`);
    if (second.iceRoundTripTime !== undefined) details.push(`Selected ICE path RTT: ${(second.iceRoundTripTime * 1000).toFixed(1)} ms.`);
    details.push("RTC peer and local queue statistics do not measure the listener's jitter buffer or playback delay.");
    return details;
}

export async function getVoiceStereoDiagnostics(): Promise<VoiceStereoDiagnostics> {
    const checkedAt = new Date().toISOString();
    const details: string[] = [];
    const input = currentInput();
    const connection = input ? owners.get(input) : undefined;
    if (!input || !connection || !isCurrentInput(input)) return {
        checkedAt, details, status: "no-voice", summary: "No registered soundboard voice connection is available."
    };
    const checkedRevision = revision;
    const sender = connection.audioTransceiver?.sender;
    const track = sender?.track;
    const replacement = replacements.get(input);
    const mixAdopted = Boolean(enabled && replacement && replacement === input.stream
        && track === replacement.getAudioTracks()[0] && track?.readyState === "live");
    details.push(`Send to voice: ${enabled ? "ON" : "OFF"}; soundboard mix ${mixAdopted ? "adopted by the sender" : "not attached to the sender"}.`);
    let channels: number | undefined;
    if (track) {
        try { channels = track.getSettings().channelCount; }
        catch { channels = undefined; }
        details.push(`Outgoing track: ${track.readyState}, ${track.enabled ? "enabled" : "disabled"}, ${channels ?? "unknown"} channels.`);
    } else details.push("Outgoing track: unavailable.");
    const protocol = connection.daveSessionManager?.currentEncryptorProtocolVersion;
    const daveActive = encryptedEngineReady() && typeof protocol === "number" && protocol > 0;
    details.push(`DAVE: ${daveActive ? `active (protocol ${protocol})` : "not verified as active"}.`);
    let codec: RTCRtpCodecParameters | undefined;
    try { codec = sender?.getParameters?.().codecs.find(value => value.mimeType.toLowerCase() === "audio/opus"); }
    catch { codec = undefined; }
    const local = ownedOpusPreferences(connection.pc?.localDescription, connection.audioTransceiver?.mid, codec?.payloadType);
    const remote = ownedOpusPreferences(connection.pc?.remoteDescription, connection.audioTransceiver?.mid, codec?.payloadType);
    details.push(`Actual local SDP, own audio: ${preferenceText(local)}.`);
    details.push(`Actual remote SDP, own audio: ${preferenceText(remote)}.`);
    details.push(codec ? `Sender codec: audio/opus, ${codec.channels ?? "unknown"} supported channels (capability, not encoded-frame proof).`
        : "Sender codec parameters: unavailable.");
    if (track) {
        try {
            const first = await ownedStats(connection, track);
            if (first) {
                await new Promise(resolve => setTimeout(resolve, 500));
                const second = isCurrentInput(input) && sender?.track === track ? await ownedStats(connection, track) : undefined;
                if (second && second.packets >= first.packets && second.bytes >= first.bytes) {
                    details.push(`Own outbound audio over 500 ms: +${second.packets - first.packets} packets, +${second.bytes - first.bytes} bytes.`);
                    details.push(...latencyStatsText(first, second));
                } else details.push("Own outbound audio counters changed or became unavailable while checking.");
            } else details.push("Own outbound audio counters: unavailable or not uniquely associated with this sender.");
        } catch { details.push("Own outbound audio counters: unavailable."); }
    }
    details.push("Encoded Opus frame mode: not inspected. Remote left/right playback: not verified.");
    if (!isCurrentInput(input) || checkedRevision !== revision || sender?.track !== track) return {
        checkedAt, details, status: "unverified", summary: "Voice changed while checking. Run the diagnostic again."
    };
    if (!mixAdopted) return {
        checkedAt, details, status: "mix-off", summary: enabled
            ? "Send to voice is ON, but Discord has not adopted the soundboard mix."
            : "The soundboard mix is not being sent. Enable Send to voice to transmit pan and effects."
    };
    if (!daveActive) return { checkedAt, details, status: "unverified", summary: "The mix is attached, but encrypted voice readiness could not be verified." };
    if (channels === 1 || remote && remote.stereo !== 1) return {
        checkedAt, details, status: "mono", summary: "The current track or negotiated voice preferences are mono; stereo transmission is not established."
    };
    if (channels === 2 && local?.stereo === 1 && local.spropStereo === 1 && remote?.stereo === 1 && remote.spropStereo === 1)
        return { checkedAt, details, status: "stereo-requested", summary: track?.enabled
            ? "A two-channel mix is attached and stereo is requested. Actual encoded stereo and remote playback are not verified."
            : "Stereo is requested, but the outgoing track is disabled. Actual encoded stereo and remote playback are not verified." };
    return { checkedAt, details, status: "unverified", summary: "The mix is attached, but stereo negotiation could not be fully verified." };
}

export function registerVoiceInput(input: unknown, connection: unknown): void {
    try {
        if (isVoiceInput(input) && ownVoiceConnection(connection) && connection.input.audio === input)
            owners.set(input, connection);
    } catch {
        logger.warn("The driverless voice input could not be registered.");
    }
}

export function mixedVoiceActivity(value: unknown, detected: boolean): boolean {
    try {
        if (!enabled || !mixedStream || !isVoiceInput(value) || !isCurrentInput(value) || !encryptedConnectionReady(value)
            || value.mute === true || value._mute === true || replacements.get(value) !== value.stream) return detected;
        const track = value.stream?.getAudioTracks()[0];
        if (track?.readyState === "live" && track.enabled && owners.get(value)?.audioTransceiver?.sender.track === track) return true;
    } catch { /* Keep Discord's detector result if the voice connection changed. */ }
    return detected;
}

export function replaceVoiceInputStream(value: unknown): void {
    if (!enabled || !mixedStream || !isVoiceInput(value) || !isCurrentInput(value) || !encryptedEngineReady()) return;
    let replacement: MediaStream | undefined;
    try {
        const source = mixedStream;
        const tracks = source.getAudioTracks();
        const original = value.stream;
        if (!tracks.length || tracks.some(track => track.readyState !== "live")
            || !(original instanceof MediaStream) || original.getVideoTracks().length) return;
        replacement = new MediaStream(tracks.map(track => track.clone()));
        if (!enabled || source !== mixedStream || !isCurrentInput(value)) {
            replacement.getTracks().forEach(track => track.stop());
            return;
        }
        const previous = replacements.get(value);
        if (previous) exportedStreams.delete(previous);
        value.stream = replacement;
        if (value.stream !== replacement) throw new Error("The microphone stream could not be replaced.");
        disposeInputFilter(value);
        original.getTracks().filter(track => !tracks.includes(track)).forEach(track => track.stop());
        replacements.set(value, replacement);
        exportedStreams.add(replacement);
    } catch {
        replacement?.getTracks().forEach(track => track.stop());
        logger.warn("The driverless microphone mix could not be applied.");
    }
}

export function voiceConnected(): boolean {
    return currentInput() != null;
}

export function setDiscordMixedInput(value: boolean, stream?: MediaStream): Promise<void> {
    if (value && (typeof MediaStream !== "function" || !(stream instanceof MediaStream) || !stream.getAudioTracks().length
        || stream.getAudioTracks().some(track => track.readyState !== "live")))
        return Promise.reject(new Error("The limited soundboard mix is not ready."));
    const requestedRevision = ++revision;
    enabled = value;
    mixedStream = value ? stream : undefined;
    let selectedInput: VoiceInput | undefined;
    const operation = pending.then(async () => {
        if (requestedRevision !== revision) {
            if (value) throw new Error("The voice output request was cancelled.");
            return;
        }
        const connections = engineConnections();
        if (value && !connections)
            throw new Error("DAVE browser voice is unavailable. Native Discord voice remains active; Soundboard Studio cannot send audio.");
        const input = currentInput();
        selectedInput = input;
        if (value && !input)
            throw new Error("Join a voice channel in this Discord client before enabling Send to voice.");
        if (value && input && !encryptedConnectionReady(input))
            throw new Error("Wait until Discord's encrypted voice connection is ready before enabling Send to voice.");
        if (input && (value || (replacements.has(input) && replacements.get(input) === input.stream))) {
            disposeInputFilter(input);
            if (isCurrentInput(input)) await input.enable();
        }
        if (requestedRevision !== revision) {
            if (value) throw new Error("The voice output request was cancelled.");
            return;
        }
        if (value && (!input || !isCurrentInput(input) || replacements.get(input) !== input.stream
            || !input.stream?.getAudioTracks().some(track => track.readyState === "live")))
            throw new Error("Discord did not accept the driverless microphone mix. Voice output remains off.");
        if (input?.stream instanceof MediaStream && isCurrentInput(input)) await waitForSender(input, input.stream, requestedRevision);
    }).catch(async error => {
        if (requestedRevision === revision) {
            enabled = false;
            mixedStream = undefined;
            try { if (selectedInput) await restoreInput(selectedInput, requestedRevision); }
            catch { logger.warn("The ordinary microphone track could not be restored. Reconnect Discord voice before continuing."); }
            finally { stopExports(); }
        }
        throw error;
    }).finally(() => {
        if (!value && requestedRevision === revision) stopExports();
    });
    pending = operation.then(() => undefined, () => undefined);
    return operation;
}

export async function stopDriverless(): Promise<void> {
    stereoEnabled = false;
    await setDiscordMixedInput(false);
}

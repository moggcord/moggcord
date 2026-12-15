/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface AudioDevice { id: string; label: string; }
export interface Sound { id: string; name: string; duration: number; favorite: boolean; }
export interface MusicTrack { id: string; name: string; duration: number; }

export interface SoundboardSettings {
    microphoneId: string;
    outputDeviceId: string;
    monitorDeviceId: string;
    microphoneVolume: number;
    soundsVolume: number;
    musicVolume: number;
    masterVolume: number;
    inputGain: number;
    microphoneOutputBoost: number;
    loud: boolean;
    limiter: boolean;
    microphoneEqEnabled: boolean;
    microphoneEq: number[];
    musicEqEnabled: boolean;
    musicEq: number[];
    microphonePan: number;
    microphoneStereo: boolean;
    microphonePitchEnabled: boolean;
    microphonePitchSemitones: number;
    microphoneSpatialEnabled: boolean;
    microphoneSpatialMode: "orbit" | "sweep" | "ping-pong";
    microphoneSpatialSpeed: number;
    microphoneSpatialWidth: number;
    microphoneSpatialTilt: number;
    monitor: boolean;
    noiseFilter: boolean;
    gate: boolean;
    compressor: boolean;
    repeatMusic: boolean;
    shuffleMusic: boolean;
    sendToVoice: boolean;
}

export interface SoundboardSnapshot {
    voiceTransport: "stream" | "cable";
    settings: SoundboardSettings;
    devices: AudioDevice[];
    outputDevices: AudioDevice[];
    sounds: Sound[];
    slots: (string | null)[];
    tracks: MusicTrack[];
    currentTrackId: string | null;
    musicPlaying: boolean;
    musicTime: number;
    activeSoundIds: string[];
    inputLevel: number;
    outputLevel: number;
    microphoneReady: boolean;
    sending: boolean;
    microphoneMuted: boolean;
    busy: boolean;
    status: string;
    error?: string;
}

export interface SoundboardController {
    getSnapshot(): SoundboardSnapshot;
    subscribe(listener: () => void): () => void;
    updateSettings(patch: Partial<SoundboardSettings>): void | Promise<void>;
    refreshDevices(): void | Promise<void>;
    startMicrophone(): Promise<void>;
    selectMicrophone(id: string): Promise<void>;
    setSending(value: boolean): Promise<void>;
    syncVoice(connected: boolean): Promise<void>;
    setMicrophoneMuted(value: boolean): void;
    importSounds(): Promise<void>;
    importMusic(): Promise<void>;
    importOnlineSound(name: string, blob: Blob): Promise<string>;
    previewOnlineSound(name: string, blob: Blob): Promise<void>;
    assignSlot(index: number, soundId: string | null): void;
    toggleFavorite(soundId: string): void;
    playSound(soundId: string, preview?: boolean): Promise<void>;
    stopAll(): void;
    selectTrack(trackId: string): Promise<void>;
    toggleMusic(): Promise<void>;
    nextTrack(): Promise<void>;
    previousTrack(): Promise<void>;
    seekMusic(seconds: number): void;
    dispose(): Promise<void>;
}

export interface AudioAsset { id: string; name: string; duration: number; blob: Blob; favorite: boolean; }
export interface SavedSoundboard {
    settings: SoundboardSettings;
    assets: AudioAsset[];
    tracks: AudioAsset[];
    slots: (string | null)[];
}

export interface EngineAdapters {
    voiceTransport?: "stream" | "cable";
    load(): Promise<SavedSoundboard | undefined>;
    save(value: SavedSoundboard): Promise<void>;
    chooseAudioFiles(): Promise<File[]>;
    setDiscordMixedInput(enabled: boolean, mixedStream?: MediaStream): Promise<void>;
    voiceConnected?(): boolean;
}

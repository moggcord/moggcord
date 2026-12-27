/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { definePluginSettings, Settings, SettingsStore } from "@api/Settings";
import { UserAreaButton, type UserAreaButtonFactory, type UserAreaRenderProps } from "@api/UserArea";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Paragraph } from "@components/Paragraph";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import { closeModal, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { React, SelectedChannelStore, showToast, Toasts } from "@webpack/common";

import { desktopMedia, routeDesktopSource, stopDesktopCaptures } from "./capture";
import { browserFirst, browserVideoSupported, driverlessPatches, getDaveProtocolVersion, getVoiceStereoDiagnostics, markDaveStoreReady, mixedVoiceActivity, prepareVoiceResources, registerVoiceInput, replaceVoiceInputStream, reportDaveWorkerFailure, setDiscordMixedInput, shouldUseStereo, stereoAnswer, stereoOffer, stopDriverless, voiceConnected,type VoiceStereoDiagnostics } from "./driverless";
import { createSoundboardEngine, type SoundboardEngine } from "./engine";
import { SoundboardIcon } from "./icons";
import { fetchOnlineSound, searchOnlineSounds } from "./online";
import { Panel } from "./Panel";
import type { SavedSoundboard } from "./types";

const cl = classNameFactory("sbst-");
const logger = new Logger("SoundboardStudio");
const STORAGE_KEY = "SoundboardStudio.local.v1";
const PAD_CODES = ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9", "Digit0", "Minus", "Equal"];
let active = false;
let engine: SoundboardEngine | undefined;
let opening: Promise<SoundboardEngine> | undefined;
let modalKey: string | undefined;
let recoveringVoice = false;
let voiceSync: ReturnType<typeof setTimeout> | undefined;

const settings = definePluginSettings({
    directVoice: {
        type: OptionType.BOOLEAN,
        description: "Send the mix straight into voice without a virtual cable. This replaces Discord's voice engine with the browser one, which breaks screen sharing.",
        default: false,
        restartNeeded: true
    }
});

function inVoice(): boolean {
    return settings.store.directVoice ? voiceConnected() : SelectedChannelStore.getVoiceChannelId() != null;
}

function syncVoice(connected: boolean, attempt = 0): void {
    clearTimeout(voiceSync);
    voiceSync = undefined;
    if (!active || !connected && !engine) return;
    void ensureEngine()
        .then(controller => {
            if (connected && !inVoice()) throw new Error("Discord's voice input is not ready yet.");
            return controller.syncVoice(connected);
        })
        .catch(error => {
            // Discord adopts the mix only after its encrypted voice connection is ready.
            if (connected && active && settings.store.directVoice && attempt < 15) voiceSync = setTimeout(() => syncVoice(true, attempt + 1), 1000);
            else logger.error("Could not send the soundboard mix to voice", error);
        });
}

function fallbackToNativeVoice(reason: string): void {
    if (recoveringVoice) return;
    recoveringVoice = true;
    logger.warn("Direct voice initialization failed. Restoring Discord's native voice backend.", reason);
    const restore = async () => {
        try {
            Settings.plugins.SoundboardStudio.enabled = false;
            await VencordNative.settings.set(SettingsStore.plain, "plugins.SoundboardStudio.enabled");
            // The main process now holds the disabled setting. A renderer reload
            // rebuilds the media engine with Discord's original backend.
            location.reload();
        } catch (error) {
            logger.error("Automatic voice recovery could not be saved. Disable Soundboard Studio in Plugins and restart Discord.", error);
        }
    };
    void restore();
}

function chooseAudioFiles(): Promise<File[]> {
    return new Promise(resolve => {
        let finished = false;
        const finish = (files: File[]) => {
            if (finished) return;
            finished = true;
            resolve(files);
            if (pickerKey) closeModal(pickerKey);
        };
        const pickerKey = openModal(props => <ModalRoot transitionState={props.transitionState} size={ModalSize.SMALL} aria-label="Import audio files">
            <ModalHeader><h2>Import audio</h2><ModalCloseButton onClick={props.onClose} /></ModalHeader>
            <ModalContent>
                <Paragraph>Choose local audio files. Your library stays on this device.</Paragraph>
                <input type="file" multiple accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.aac,.opus,.webm" aria-label="Choose audio files"
                    onChange={event => finish(Array.from(event.currentTarget.files ?? []))} />
            </ModalContent>
            <ModalFooter><Button variant="secondary" onClick={() => finish([])}>Cancel</Button></ModalFooter>
        </ModalRoot>, { onCloseCallback: () => finish([]) });
    });
}

async function ensureEngine(): Promise<SoundboardEngine> {
    if (!active) throw new Error("Enable Soundboard Studio first.");
    if (engine) return engine;
    opening ??= createSoundboardEngine({
        voiceTransport: settings.store.directVoice ? "stream" : "cable",
        load: () => DataStore.get<SavedSoundboard>(STORAGE_KEY),
        save: value => DataStore.set(STORAGE_KEY, value),
        chooseAudioFiles,
        setDiscordMixedInput: settings.store.directVoice ? setDiscordMixedInput : async () => { },
        voiceConnected: inVoice
    });
    try {
        const created = await opening;
        if (!active) {
            await created.dispose();
            throw new Error("Soundboard Studio was disabled.");
        }
        engine = created;
        if (inVoice()) syncVoice(true);
        return created;
    } finally { opening = undefined; }
}

async function openSoundboard(): Promise<void> {
    try {
        if (modalKey) return;
        const controller = await ensureEngine();
        modalKey = openModal(props => <ModalRoot transitionState={props.transitionState} size={ModalSize.DYNAMIC} className={cl("modal")} aria-label="Soundboard Studio">
            <Panel engine={controller} onClose={props.onClose} searchOnline={searchOnlineSounds} fetchOnline={fetchOnlineSound} diagnoseVoice={async () => {
                const state = controller.getSnapshot();
                const result: VoiceStereoDiagnostics = state.voiceTransport === "stream" ? await getVoiceStereoDiagnostics() : {
                    checkedAt: new Date().toISOString(),
                    status: state.sending ? "unverified" : "mix-off",
                    summary: state.sending
                        ? "Local cable output is active. Discord's microphone selection and remote playback are not verified."
                        : state.settings.sendToVoice
                            ? "Send to voice is on, but virtual cable output is not active."
                            : "Send to voice is off. Virtual cable output is not active.",
                    details: [
                        `Selected cable output: ${state.outputDevices.find(device => device.id === state.settings.outputDeviceId)?.label ?? "None selected"}.`,
                        "In Discord's Voice & Video settings, select CABLE Output (VB-Audio Virtual Cable) as the input device.",
                        "This local check does not verify encoded stereo or what other participants hear.",
                        ...(state.error ? [`Mixer error: ${state.error}`] : [])
                    ]
                };
                result.details.unshift(...controller.getVoiceLatencyDiagnostics());
                result.details.unshift(`Mixer settings: input +${state.settings.inputGain} dB; microphone output boost +${state.settings.microphoneOutputBoost} dB; master ${state.settings.masterVolume}%.`);
                logger.info("Local voice stereo diagnostics", JSON.stringify(result));
                return result;
            }} />
        </ModalRoot>, { modalKey: "SoundboardStudio", onCloseCallback: () => { modalKey = undefined; } });
    } catch (error) {
        logger.error("Could not open the soundboard", error);
        showToast(error instanceof Error ? error.message : "Could not open the soundboard.", Toasts.Type.FAILURE);
    }
}

function padShortcut(event: KeyboardEvent): void {
    if (!active || !engine || !event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    const { target } = event;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    const index = PAD_CODES.indexOf(event.code);
    const sound = engine.getSnapshot().slots[index];
    if (index < 0 || !sound) return;
    event.preventDefault();
    void engine.playSound(sound).catch(error => showToast(error instanceof Error ? error.message : "Could not play the sound.", Toasts.Type.FAILURE));
}

function SoundboardButton({ iconForeground, hideTooltips, nameplate }: UserAreaRenderProps) {
    return <UserAreaButton icon={<SoundboardIcon className={iconForeground} />} tooltipText={hideTooltips ? undefined : "Soundboard Studio"}
        aria-label="Open Soundboard Studio" plated={nameplate != null} onClick={() => { void openSoundboard(); }} />;
}

export default definePlugin({
    name: "SoundboardStudio",
    description: "Mix your microphone, sounds and music with independent controls, effects and a sound library.",
    authors: [{ name: "Moggcord contributors", id: 0n }],
    enabledByDefault: false,
    settings,
    patches: driverlessPatches.map(patch => ({ ...patch, predicate: () => settings.store.directVoice })),
    browserFirst,
    browserVideoSupported,
    desktopMedia,
    routeDesktopSource,
    markDaveStoreReady,
    prepareVoiceResources,
    getDaveProtocolVersion,
    reportDaveWorkerFailure,
    shouldUseStereo,
    stereoOffer,
    stereoAnswer,
    fallbackToNativeVoice,
    registerVoiceInput,
    replaceVoiceInputStream,
    mixedVoiceActivity,
    settingsAboutComponent: () => <>
        <Paragraph>Import local audio, assign twelve sound pads, and mix music with your microphone. Alt+1 through Alt+0, Alt+- and Alt+= play assigned pads.</Paragraph>
        <Paragraph>Pitch and 8D affect your microphone. Music and sound pads keep their own controls. Pitch adds processing delay; stereo playback also depends on the voice connection and the listener's setup. The limiter controls peaks and does not remove pitch artifacts.</Paragraph>
        <Paragraph>By default the mix plays into VB-Audio Virtual Cable: pick CABLE Output as your microphone in Discord's voice settings. Direct voice skips the cable but swaps Discord's voice engine, so screen sharing stops working while it is on.</Paragraph>
        <Paragraph>Use Check voice audio to inspect the current connection. Restart Discord after enabling or disabling this plugin.</Paragraph>
        <Button onClick={() => { void openSoundboard(); }}>Open soundboard</Button>
    </>,
    userAreaButton: { icon: SoundboardIcon, render: ErrorBoundary.wrap(SoundboardButton, { noop: true }) as UserAreaButtonFactory },
    flux: {
        RTC_CONNECTION_STATE({ state, context }: { state: string; context?: string; }) {
            if (context && context !== "default") return;
            if (state === "RTC_CONNECTED") syncVoice(true);
            else if (state === "RTC_DISCONNECTED") syncVoice(false);
        }
    },
    start() {
        active = true;
        window.addEventListener("keydown", padShortcut);
    },
    async stop() {
        active = false;
        clearTimeout(voiceSync);
        window.removeEventListener("keydown", padShortcut);
        if (modalKey) closeModal(modalKey);
        modalKey = undefined;
        try { await engine?.dispose(); }
        finally {
            engine = undefined;
            stopDesktopCaptures();
            await stopDriverless();
        }
    }
});

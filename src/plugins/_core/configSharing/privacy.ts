/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { OptionType, type Plugin, type PluginOptionsItem } from "@utils/types";

export type SharedValue = boolean | number | string;

export const HARMLESS_TEXTS: Record<string, string[]> = {
    BetterAudioPlayer: ["oscilloscopeColor", "spectrographColor"],
    ChannelBadges: [
        "textBadgeColor",
        "voiceBadgeColor",
        "categoryBadgeColor",
        "announcementBadgeColor",
        "announcementThreadBadgeColor",
        "publicThreadBadgeColor",
        "privateThreadBadgeColor",
        "stageBadgeColor",
        "directoryBadgeColor",
        "forumBadgeColor",
        "mediaBadgeColor",
        "nsfwBadgeColor",
        "lockedBadgeColor",
        "rulesBadgeColor",
        "unknownBadgeColor"
    ],
    ChannelTabs: ["closeTabKeybind", "newTabKeybind", "cycleTabForwardKeybind", "cycleTabBackwardKeybind"],
    CursorBuddy: ["furColor", "outlineColor"],
    CustomStatusTimeouts: ["extraSeconds", "extraMinutes", "extraHours", "extraDays"],
    FastDeleteChannels: ["keyBind"],
    FontLoader: ["selectedFont"],
    MentionColors: ["directColor"],
    MessageFetchTimer: ["iconColor"],
    ShowMeYourName: ["nameSeparator", "includedNames", "customNameColor", "friendNameColor", "nicknameColor", "displayNameColor", "usernameColor"],
    SilentDelete: ["accentColor"],
    SilentEdit: ["accentColor"],
    SpotifyLyricsStatus: ["emoji"],
    Streaks: ["eliteColor", "diamondColor", "platinumColor", "goldColor", "silverColor", "bronzeColor", "defaultColor"],
    ToggleVideoBind: ["keyBind"],
    ToneIndicators: ["prefix"],
    XSOverlay: ["pingColor", "channelPingColor"]
};

export const PERSONAL_CHOICES: Record<string, string[]> = {
    AIDS: ["apiPort"],
    AutoCorrect: ["language"],
    GpuBinder: ["gpuPreference"],
    HypeSquadSwitcher: ["currentHouse"],
    MusicControls: ["translateTo"],
    OrbolayBridge: ["port"],
    UnitConverter: ["myUnits"],
    VcNarratorCustom: ["customVoice"],
    VoiceDictation: ["language"],
    WSKUploader: ["sendIntervalSeconds", "maxFileSizeMB", "trashAfterSend", "deleteVideosAfterSend"],
    XSOverlay: ["webSocketPort"]
};

const PLUGIN_SWITCH = "enabled";
const MAX_TEXT_LENGTH = 64;
const RISKY_TEXT = /[:;\\<>"'`]|\/\/|\d{15,}|\p{Cc}/u;

const clamp = (value: number, min = -Infinity, max = Infinity) => Math.min(Math.max(value, min), max);

function readValue(option: PluginOptionsItem, value: unknown): SharedValue | undefined {
    switch (option.type) {
        case OptionType.STRING:
            return typeof value === "string" && value.length <= MAX_TEXT_LENGTH && !RISKY_TEXT.test(value) ? value : undefined;
        case OptionType.BOOLEAN:
            return typeof value === "boolean" ? value : undefined;
        case OptionType.NUMBER:
            return typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? clamp(value, option.min, option.max) : undefined;
        case OptionType.SLIDER:
            return typeof value === "number" && !isNaN(value) ? clamp(value, option.markers[0], option.markers.at(-1)) : undefined;
        case OptionType.SELECT:
            return option.options.find(choice => choice.value === value)?.value;
    }
}

function isShareable(plugin: string, key: string, option: PluginOptionsItem) {
    if (key === PLUGIN_SWITCH) return false;
    if (option.type === OptionType.STRING) return HARMLESS_TEXTS[plugin]?.includes(key);
    return !("hidden" in option && option.hidden === true) && !PERSONAL_CHOICES[plugin]?.includes(key);
}

export function publicSettings({ name, options = {}, settings }: Plugin, read: (key: string) => unknown) {
    const shared: Record<string, SharedValue> = {};

    for (const [key, option] of Object.entries(options)) {
        if (!isShareable(name, key, option)) continue;

        const value = readValue(option, read(key));
        if (value === undefined) continue;

        const isValid = "isValid" in option ? option.isValid as ((value: SharedValue) => boolean | string) | undefined : undefined;
        if ((isValid?.call(settings, value) ?? true) === true) shared[key] = value;
    }

    return shared;
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { isPluginEnabled, pluginRequiresRestart, plugins, startPlugin, stopPlugin } from "@api/PluginManager";
import { definePluginSettings } from "@api/Settings";
import definePlugin, { OptionType } from "@utils/types";
import { findByPropsLazy, findLazy, findStoreLazy } from "@webpack";
import { AccessibilityStore, ChannelStore, FluxDispatcher, IconUtils, MediaEngineStore, SelectedChannelStore } from "@webpack/common";

interface Override { value: boolean | number; reasonKey: string; }

const OverridesStore: { getOverride(key: string): Override | undefined; } = findStoreLazy("UserSettingsOverridesStore");

const SpellcheckStore: { isEnabled(): boolean; emitChange(): void; } = findStoreLazy("SpellcheckStore");

const UserRecord: { prototype: object; } = findLazy(m => typeof m === "function" && Object.hasOwn(m.prototype ?? {}, "nameplate") && Object.hasOwn(m.prototype, "avatarDecoration") && "hasUniqueUsername" in m.prototype);

const ChannelMessages: { _channelMessages: Record<string, unknown>; clearCache(channelId: string): void; } = findByPropsLazy("_channelMessages", "clearCache");

const ChannelSectionStore: { getSection(channelId: string | undefined, profile: boolean): string; } = findStoreLazy("ChannelSectionStore");

const MediaEngineActions: { setNoiseCancellation?(enabled: boolean): void; } = findByPropsLazy("setNoiseCancellation");

const STILL: Record<string, Override> = {
    gifAutoPlay: { value: false, reasonKey: "REDUCED_MOTION" },
    animateEmoji: { value: false, reasonKey: "REDUCED_MOTION" },
    animateStickers: { value: 1, reasonKey: "REDUCED_MOTION_STICKERS" },
};

const DECORATIONS = ["avatarDecoration", "nameplate"];

const PANELS = [
    { section: "FRIENDS", profile: false, close: { type: "FRIENDS_SIDEBAR_SET_COLLAPSED", collapsed: true }, open: { type: "FRIENDS_SIDEBAR_SET_COLLAPSED", collapsed: false }, closed: "closedFriends" },
    { section: "MEMBERS", profile: false, close: { type: "CHANNEL_TOGGLE_MEMBERS_SECTION" }, open: { type: "CHANNEL_TOGGLE_MEMBERS_SECTION" }, closed: "closedMembers" },
    { section: "PROFILE", profile: true, close: { type: "USER_PROFILE_SIDEBAR_TOGGLE_SECTION" }, open: { type: "USER_PROFILE_SIDEBAR_TOGGLE_SECTION" }, closed: "closedProfile" },
] as const;

const EFFECTS = [
    "oneko", "ClickSparkles", "CursorBuddy", "NeonGlow", "MotionBlur", "LiveWallpaper", "ChannelWallpaper", "SmoothType",
    "KeyboardSounds", "Animalese", "Jumpscare",
];

const FREE_AFTER = 60_000;

const KEEP_CHANNELS = 3;
const TRIM_AFTER = 10_000;

let running = false;
let listening = false;
let intercepting = false;
let panelsClosed = false;
let connected = false;
let effectsPaused: string[] | null = null;
let freeTimer: ReturnType<typeof setTimeout> | undefined;
let trimTimer: ReturnType<typeof setTimeout> | undefined;
let recentChannels: string[] = [];
const originalGetters: Record<string, PropertyDescriptor> = {};
const originalIconFns: Record<string, (...args: unknown[]) => unknown> = {};

const settings = definePluginSettings({
    reduceMotion: {
        type: OptionType.BOOLEAN,
        description: "Avatar decorations, nameplates, profile effects and animated names stand still, and menus open without sliding",
        default: true,
        onChange: () => apply(),
    },
    pauseAnimatedMedia: {
        type: OptionType.BOOLEAN,
        description: "Animated emoji, stickers and GIFs play only while you hover them",
        default: true,
        onChange: () => apply(),
    },
    hideDecorations: {
        type: OptionType.BOOLEAN,
        description: "Avatar decorations and nameplates are left out, yours too. Lists already on screen change once you scroll",
        default: true,
        onChange: () => apply(),
    },
    plainNames: {
        type: OptionType.BOOLEAN,
        description: "Names show without the fonts and effects people pick for them",
        default: true,
        onChange: () => apply(),
    },
    closeSidePanels: {
        type: OptionType.BOOLEAN,
        description: "The member list, Active Now and the profile panel in DMs start closed, so Discord stops drawing and updating them. Their buttons still open them",
        default: true,
        onChange: () => apply(),
    },
    stopAnimations: {
        type: OptionType.BOOLEAN,
        description: "Everything else that moves stands still too: loading spinners, shimmering placeholders, typing dots, hover fades and animated themes",
        default: true,
        onChange: () => apply(),
    },
    noBlur: {
        type: OptionType.BOOLEAN,
        description: "Blur, shadows and extra GPU compositor layers (will-change) are left out to take load off weak graphics cards",
        default: true,
        onChange: () => apply(),
    },
    staticImages: {
        type: OptionType.BOOLEAN,
        description: "Animated avatars, server icons and banners load as static images instead of decoding GIFs",
        default: true,
        onChange: () => apply(),
    },
    noTyping: {
        type: OptionType.BOOLEAN,
        description: "Ignores typing indicators so busy channels stop re-rendering the chat bar every second",
        default: true,
        onChange: () => apply(),
    },
    noKrisp: {
        type: OptionType.BOOLEAN,
        description: "Turns off Krisp noise suppression while Performance Mode is on to save CPU during voice calls, and restores it when turned off",
        default: true,
        onChange: () => apply(),
    },
    noSpellcheck: {
        type: OptionType.BOOLEAN,
        description: "Spelling isn't checked while you type, so long messages type without delay",
        default: true,
        onChange: () => apply(),
    },
    pauseEffects: {
        type: OptionType.BOOLEAN,
        description: "Moggcord's effects take a break: pets and sprites that follow your mouse, click sparkles, glow, motion blur, wallpapers, the smooth caret, typing and message sounds and jumpscares",
        default: true,
        onChange: () => apply(),
    },
    freeMemory: {
        type: OptionType.BOOLEAN,
        description: "A minute after you leave Discord's window it lets go of cached pictures and of older messages, and while you use it only the last 3 channels you opened keep theirs. They load again when you go back",
        default: true,
        onChange: () => apply(),
    },
    closedFriends: {
        type: OptionType.BOOLEAN,
        description: "Active Now was closed by Performance Mode",
        default: false,
        hidden: true,
    },
    closedMembers: {
        type: OptionType.BOOLEAN,
        description: "The member list was closed by Performance Mode",
        default: false,
        hidden: true,
    },
    closedProfile: {
        type: OptionType.BOOLEAN,
        description: "The DM profile panel was closed by Performance Mode",
        default: false,
        hidden: true,
    },
    disabledKrisp: {
        type: OptionType.BOOLEAN,
        description: "Krisp noise suppression was disabled by Performance Mode",
        default: false,
        hidden: true,
    },
});

function dispatch(action: { type: string; [key: string]: unknown; }) {
    const send = () => FluxDispatcher.dispatch(action);
    if (FluxDispatcher.isDispatching()) setTimeout(send);
    else send();
}

function shadow(store: object, key: string, on: boolean, member: PropertyDescriptor) {
    if (on === Object.hasOwn(store, key)) return false;
    if (on) Object.defineProperty(store, key, { configurable: true, ...member });
    else delete (store as Record<string, unknown>)[key];
    return true;
}

function hideDecorations(hide: boolean) {
    const proto = UserRecord?.prototype;
    if (!proto) return;
    for (const key of DECORATIONS) {
        if (hide === (key in originalGetters)) continue;
        if (hide) {
            const getter = Object.getOwnPropertyDescriptor(proto, key);
            if (!getter) continue;
            originalGetters[key] = getter;
            Object.defineProperty(proto, key, { ...getter, get: () => null });
        } else {
            Object.defineProperty(proto, key, originalGetters[key]);
            delete originalGetters[key];
        }
    }
}

function forceStaticImages(on: boolean) {
    const utils = IconUtils as unknown as Record<string, ((...args: unknown[]) => unknown) | undefined>;
    if (!utils) return;
    const targets: Array<{ name: string; wrap: (orig: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown; }> = [
        {
            name: "getUserAvatarURL",
            wrap: orig => (user: unknown, _canAnimate?: unknown, size?: unknown, format?: unknown) =>
                orig.call(utils, user, false, size, format),
        },
        {
            name: "getGuildIconURL",
            wrap: orig => (opts: unknown) =>
                orig.call(utils, opts && typeof opts === "object" ? { ...(opts as Record<string, unknown>), canAnimate: false } : opts),
        },
        {
            name: "getGuildBannerURL",
            wrap: orig => (guild: unknown, _canAnimate?: unknown) =>
                orig.call(utils, guild, false),
        },
    ];
    for (const { name, wrap } of targets) {
        if (on === (name in originalIconFns)) continue;
        if (on) {
            const orig = utils[name];
            if (typeof orig !== "function") continue;
            originalIconFns[name] = orig;
            utils[name] = wrap(orig);
        } else {
            utils[name] = originalIconFns[name];
            delete originalIconFns[name];
        }
    }
}

function typingInterceptor(action: { type?: string; }) {
    if (running && settings.store.noTyping && action?.type === "TYPING_START") return true;
    return false;
}

function setTypingInterceptor(on: boolean) {
    if (on === intercepting) return;
    intercepting = on;
    if (on) {
        FluxDispatcher.addInterceptor(typingInterceptor);
    } else {
        const list = (FluxDispatcher as unknown as { _interceptors?: unknown[]; })._interceptors;
        const idx = list?.indexOf(typingInterceptor) ?? -1;
        if (idx !== -1) list!.splice(idx, 1);
    }
}

function toggleKrisp(disable: boolean) {
    if (!MediaEngineActions?.setNoiseCancellation) return;
    if (disable) {
        if (MediaEngineStore.getNoiseCancellation?.()) {
            settings.store.disabledKrisp = true;
            MediaEngineActions.setNoiseCancellation(false);
        }
    } else if (settings.store.disabledKrisp) {
        settings.store.disabledKrisp = false;
        MediaEngineActions.setNoiseCancellation(true);
    }
}

function closePanels(close: boolean) {
    const channelId = SelectedChannelStore.getChannelId();
    for (const panel of PANELS) {
        const showing = ChannelSectionStore.getSection(channelId, panel.profile);
        if (close && showing === panel.section) {
            settings.store[panel.closed] = true;
            dispatch({ ...panel.close });
        } else if (!close && settings.store[panel.closed]) {
            settings.store[panel.closed] = false;
            if (showing === "NONE") dispatch({ ...panel.open });
        }
    }
}

function pauseEffects(pause: boolean) {
    if (pause === (effectsPaused != null)) return;
    if (pause) {
        effectsPaused = EFFECTS.filter(name => plugins[name]?.started && !pluginRequiresRestart(plugins[name]) && stopPlugin(plugins[name]));
    } else {
        for (const name of effectsPaused!) if (isPluginEnabled(name)) startPlugin(plugins[name]);
        effectsPaused = null;
    }
}

function trimMessages(keep: string[]) {
    if (isPluginEnabled("MessageLogger") || isPluginEnabled("MessageLoggerEnhanced")) return;
    const open = SelectedChannelStore.getChannelId();
    for (const channelId in ChannelMessages._channelMessages) {
        if (channelId === open || keep.includes(channelId) || ChannelStore.getChannel(channelId)?.parent_id === open) continue;
        ChannelMessages.clearCache(channelId);
    }
}

function freeMemory() {
    if (document.hasFocus()) return;
    window.DiscordNative?.processUtils?.purgeMemory?.();
    trimMessages([]);
}

function onChannelSelect(channelId: string | undefined) {
    if (!running || !settings.store.freeMemory || !channelId) return;
    recentChannels = [channelId, ...recentChannels.filter(id => id !== channelId)].slice(0, KEEP_CHANNELS);
    clearTimeout(trimTimer);
    trimTimer = setTimeout(() => trimMessages(recentChannels), TRIM_AFTER);
}

function onBlur() {
    clearTimeout(freeTimer);
    freeTimer = setTimeout(freeMemory, FREE_AFTER);
}

function onFocus() {
    clearTimeout(freeTimer);
}

function onVisibilityChange() {
    if (!document.hidden) return;
    for (const video of document.querySelectorAll("video")) {
        if (!video.srcObject && !video.paused) video.pause();
    }
}

function watchFocus(on: boolean) {
    if (on === listening) return;
    listening = on;
    clearTimeout(freeTimer);
    clearTimeout(trimTimer);
    recentChannels = [];
    if (on) {
        window.addEventListener("blur", onBlur);
        window.addEventListener("focus", onFocus);
        document.addEventListener("visibilitychange", onVisibilityChange);
        if (!document.hasFocus()) onBlur();
    } else {
        window.removeEventListener("blur", onBlur);
        window.removeEventListener("focus", onFocus);
        document.removeEventListener("visibilitychange", onVisibilityChange);
    }
}

function apply() {
    const { store } = settings;
    const motionChanged = shadow(AccessibilityStore, "useReducedMotion", running && store.reduceMotion, { get: () => true });
    const namesChanged = shadow(AccessibilityStore, "displayNameStylesEnabled", running && store.plainNames, { get: () => false });
    if (motionChanged || namesChanged) AccessibilityStore.emitChange();
    if (shadow(SpellcheckStore, "isEnabled", running && store.noSpellcheck, { value: () => false })) SpellcheckStore.emitChange();

    const root = document.documentElement;
    root.toggleAttribute("data-vc-perf-still", running && store.stopAnimations);
    root.toggleAttribute("data-vc-perf-flat", running && store.noBlur);

    const keys = Object.keys(STILL);
    if (running && store.pauseAnimatedMedia) {
        const missing = keys.filter(key => !OverridesStore.getOverride(key));
        if (missing.length) dispatch({ type: "USER_SETTINGS_OVERRIDE_APPLY", settings: Object.fromEntries(missing.map(key => [key, STILL[key]])) });
    } else if (!AccessibilityStore.prefersReducedMotion) {
        const ours = keys.filter(key => OverridesStore.getOverride(key)?.reasonKey.startsWith("REDUCED_MOTION"));
        if (ours.length) dispatch({ type: "USER_SETTINGS_OVERRIDE_CLEAR", settings: ours });
    }

    const panels = running && store.closeSidePanels;
    if (panels !== panelsClosed) {
        panelsClosed = panels;
        closePanels(panels);
    }

    watchFocus(running && store.freeMemory);
    hideDecorations(running && store.hideDecorations);
    forceStaticImages(running && store.staticImages);
    setTypingInterceptor(running && store.noTyping);
    toggleKrisp(running && store.noKrisp);
    setTimeout(() => pauseEffects(running && settings.store.pauseEffects));
}

function applySoon() {
    setTimeout(apply);
}

export default definePlugin({
    name: "PerformanceMode",
    description: "Makes Discord as light as it gets, for the slowest computers: animations, moving pictures, blur, decorations, side panels, spellcheck and Moggcord's effects are turned off and memory is freed as you go. Your Discord settings stay as they are.",
    authors: [{ name: "rootpoi", id: 0n }],
    tags: ["Accessibility", "Appearance", "Utility"],
    settings,

    flux: {
        POST_CONNECTION_OPEN() {
            if (!connected && panelsClosed) closePanels(true);
            connected = true;
            applySoon();
        },
        USER_SETTINGS_PROTO_UPDATE: applySoon,
        USER_SETTINGS_OVERRIDE_CLEAR: applySoon,
        CHANNEL_SELECT({ channelId }: { channelId?: string; }) {
            onChannelSelect(channelId);
        },
    },

    start() {
        running = true;
        apply();
    },

    stop() {
        running = false;
        apply();
    },
});

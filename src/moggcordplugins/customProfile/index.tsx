/*
 * Equicord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { ProfileBadge } from "@api/Badges";
import { addContextMenuPatch, NavContextMenuPatchCallback, removeContextMenuPatch } from "@api/ContextMenu";
import { addHeaderBarButton, HeaderBarButton, removeHeaderBarButton } from "@api/HeaderBar";
import { DataStore } from "@api/index";
import { definePluginSettings } from "@api/Settings";
import { classNameFactory } from "@utils/css";
import { openInviteModal } from "@utils/discord";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import type { Message, User } from "@vencord/discord-types";
import { Alerts, AuthenticationStore, Button, ChannelStore, FluxDispatcher, IconUtils, Menu, React, Select, showToast, SnowflakeUtils, TabBar, Toasts, UserProfileStore, UserStore } from "@webpack/common";
import virtualMerge from "virtual-merge";

import { BADGES, BOOST_ICONS, BOOST_MONTHS, boostLabels, buildBadges, GIFT_IDS, giftTierNames, NITRO_LEVEL_MONTHS, NITRO_LEVELS, nitroSinceDate, OLD_NAME_BADGE_ICON, SPECIAL_BADGES, TIERED_BADGES } from "./badgeData";
import { profileBadgeId, reloadBadgeLayout, setManagedBadges, startBadgeManagement, stopBadgeManagement } from "./badgeManagement";
import { avatarDecoration, CloseIcon, DisplayNameStylePicker } from "./collectibles";
import { type CustomProfileData, hasAnyCustomData } from "./data";
import { hideProfileMessage, ProfileCard, readSharedProfileMessage } from "./profileCard";
import { getSharedProfile, PROFILES_INVITE, publishProfile, sharingRetryAt, startSharing, stopSharing } from "./sharing";
import { ShopShelves } from "./shelves";

const cl = classNameFactory("cp-");
const logger = new Logger("CustomProfile");

const settings = definePluginSettings({
    showOthers: {
        type: OptionType.BOOLEAN,
        description: "Show the profiles other Moggcord users made with CustomProfile",
        default: true,
        onChange: restartSharing
    }
});

const getOthersProfile = (userId: string) => settings.store.showOthers ? getSharedProfile(userId) : null;

function restartSharing() {
    stopSharing();
    startSharing(onSharedProfilesChanged, { read: settings.store.showOthers, mine: currentSharable, adopt: adoptOwnProfile }).catch(err => logger.error("Couldn't start profile sharing", err));
    onSharedProfilesChanged([]);
}

const sharable = (data: CustomProfileData | null | undefined) => data && !data.copiedUserId && hasAnyCustomData(data) ? data : null;

function currentSharable() {
    const id = AuthenticationStore.getId();
    return id ? { id, data: isEnabled ? sharable(storedData) : null } : null;
}

function onSharedProfilesChanged(userIds: string[]) {
    if (!userIds.length) _sharedUserCache.clear();
    for (const id of userIds) _sharedUserCache.delete(id);
    _dataVersion++;
    UserStore.emitChange();
    UserProfileStore.emitChange();
}

const NOT_MEMBER_WARNED = "customProfile_notMemberWarned";

async function shareMyProfile(myId: string, data: CustomProfileData | null) {
    const result = await publishProfile(myId, sharable(data));
    if (result === "not-member" && data && PROFILES_INVITE) {
        if (await DataStore.get(NOT_MEMBER_WARNED)) return;
        DataStore.set(NOT_MEMBER_WARNED, true).catch(err => logger.error("Couldn't remember the sharing notice", err));
        Alerts.show({
            title: t("Only you can see this profile for now"),
            body: t("Moggcord users see each other's profiles through the Moggcord Discord server. Join it and save your profile again, and everyone using Moggcord sees it too."),
            confirmText: t("Join the server"),
            cancelText: t("Not now"),
            onConfirm: () => openInviteModal(PROFILES_INVITE).catch(err => logger.error("Couldn't open the invite", err))
        });
    } else if (result === "too-long") {
        showToast(t("Your profile is too long to share. Shorten it a little and save again."), Toasts.Type.FAILURE);
    } else if (result === "later") {
        const minutes = Math.max(1, Math.ceil((sharingRetryAt() - Date.now()) / 60_000));
        showToast(t("Saved. Other Moggcord users see this change in {minutes} min.", { minutes }), Toasts.Type.MESSAGE);
    } else if (result === "failed") {
        showToast(t("Couldn't share your profile with other Moggcord users. It's saved, and it's shared the next time you save."), Toasts.Type.FAILURE);
    }
}

const PROFILE_TABS = [
    { id: "info", label: "User Info" },
    { id: "badges", label: "Badges" },
    { id: "appearance", label: "Appearance" },
    { id: "decorations", label: "Decoration" }
] as const;

const DS_KEY = "customProfile_data";
const DS_ENABLED = "customProfile_enabled";

const LS_KEY_DATA = "MoggcordCP_data";
const LS_KEY_ENABLED = "MoggcordCP_enabled";
const DS_ALL_DATA = "customProfile_allData";
const DS_ALL_ENABLED = "customProfile_allEnabled";
const LS_ALL_DATA = "MoggcordCP_allData";
const LS_ALL_ENABLED = "MoggcordCP_allEnabled";

let storedData: CustomProfileData = {};
let isEnabled = false;
let domObserver: MutationObserver | null = null;

let cachedOriginalUser: any = null;
let cachedFakeUser: any = null;
let cachedDataHash: number = 0;
let _trueOriginalUser: any = null;
let _dataVersion: number = 0;
let allAccountsData: Record<string, CustomProfileData> = {};
let allAccountsEnabled: Record<string, boolean> = {};
const MAX_CACHED_USERS = 250;
const _sharedUserCache = new Map<string, { v: number; src: User; fake: User; }>();
const _profileCache = new WeakMap<object, { v: number; pd: CustomProfileData; result: object; }>();

const profileDataFor = (userId: string | null | undefined) => isMe(userId) ? (isEnabled ? storedData : null) : userId ? getOthersProfile(userId) : null;

/** Whether your real account has Nitro, from your own user record rather than the one Custom Profile shows */
function hasRealNitro() {
    const real = _trueOriginalUser ?? (UserStore.getCurrentUser() as any);
    const premiumType = real?.__cp_isClone ? real._realPremiumType : real?.premiumType;
    return (premiumType ?? 0) > 0;
}

function boostSinceDate(pd: CustomProfileData) {
    const months = BOOST_MONTHS[pd.boostMonths ?? -1];
    if (months == null) return null;
    const since = new Date();
    since.setMonth(since.getMonth() - months);
    return since;
}

function fakeSharedUser(user: User, pd: CustomProfileData): User {
    const hit = _sharedUserCache.get(user.id);
    if (hit?.v === _dataVersion && hit.src === user) return hit.fake;

    const clone: User = Object.create(Object.getPrototypeOf(user), Object.getOwnPropertyDescriptors(user));
    const set = (key: string, value: unknown) => Object.defineProperty(clone, key, { value, writable: true, configurable: true, enumerable: true });
    if (pd.username) set("username", pd.username);
    if (pd.decorationAsset) set("avatarDecorationData", avatarDecoration(pd.decorationAsset));
    if (pd.nameplate) set("collectibles", { ...user.collectibles, nameplate: { ...pd.nameplate, expiresAt: null } });
    if (pd.displayNameStyles) set("displayNameStyles", pd.displayNameStyles);
    if ((pd.badgeFlags ?? 0) > 0) {
        set("publicFlags", pd.badgeFlags);
        set("flags", pd.badgeFlags);
    }
    if (pd.nitro) {
        set("premiumSince", nitroSinceDate(pd));
        set("premiumGuildSince", boostSinceDate(pd));
    }

    if (_sharedUserCache.size > MAX_CACHED_USERS) _sharedUserCache.clear();
    _sharedUserCache.set(user.id, { v: _dataVersion, src: user, fake: clone });
    return clone;
}

function saveDataSync(data: CustomProfileData, enabled: boolean) {
    try {
        localStorage.setItem(LS_KEY_DATA, JSON.stringify(data));
        localStorage.setItem(LS_KEY_ENABLED, enabled ? "1" : "0");
    } catch { }
}

function saveAllDataSync() {
    try {
        localStorage.setItem(LS_ALL_DATA, JSON.stringify(allAccountsData));
        localStorage.setItem(LS_ALL_ENABLED, JSON.stringify(allAccountsEnabled));
    } catch { }
}

function syncCurrentUserData() {
    const myId = _cachedMyId || AuthenticationStore?.getId?.();
    if (myId) {
        _cachedMyId = myId;
        storedData = allAccountsData[myId] || {};
        isEnabled = allAccountsEnabled[myId] || false;
    }
}

function loadDataSync() {
    try {
        const rawAll = localStorage.getItem(LS_ALL_DATA);
        if (rawAll) {
            try { allAccountsData = JSON.parse(rawAll); } catch { allAccountsData = {}; }
            const rawEnabled = localStorage.getItem(LS_ALL_ENABLED);
            try { allAccountsEnabled = rawEnabled ? JSON.parse(rawEnabled) : {}; } catch { allAccountsEnabled = {}; }
            syncCurrentUserData();
            if (!storedData || Object.keys(storedData).length === 0) {
                const rawOld = localStorage.getItem(LS_KEY_DATA);
                const enOld = localStorage.getItem(LS_KEY_ENABLED);
                if (rawOld) {
                    try { storedData = JSON.parse(rawOld); } catch { storedData = {}; }
                    isEnabled = enOld === "1";
                }
            }
            return;
        }
        const raw = localStorage.getItem(LS_KEY_DATA);
        const en = localStorage.getItem(LS_KEY_ENABLED);
        if (raw) {
            try { storedData = JSON.parse(raw); } catch { storedData = {}; }
        } else { storedData = {}; }
        isEnabled = en === "1";
    } catch {
        storedData = {};
        isEnabled = false;
    }
}

function needsDomTextObserver() {
    return isEnabled && Boolean(storedData.username || storedData.globalName || storedData.createdAt);
}

function onAccountSwitch() {
    updateCachedRealData();
    syncCurrentUserData();
    cachedFakeUser = null;
    cachedOriginalUser = null;
    _trueOriginalUser = null;
    _dataVersion++;
    _realUsername = "";
    _realGlobalName = "";
    if (needsDomTextObserver()) startDomObserver();
    else stopDomObserver();
    reloadBadgeLayout();
    forceAccountPanelRerender();
}

loadDataSync();

const HIDE_STYLE_ID = "cp-hide-during-load";
function injectHideStyle() {
    if (!isEnabled) return;
    if (document.getElementById(HIDE_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = HIDE_STYLE_ID;
    style.textContent = `
        [class*='nameTag'] [class*='username'],
        [class*='nameTag'] [class*='discriminator'],
        [class*='nameTag'] [class*='panelSubtitle']
        { color: transparent !important; }
        [class*='accountProfilePopout'] [class*='avatarWrap'] img,
        [class*='accountProfilePopout'] [class*='avatarWrap'] svg
        { opacity: 0 !important; }
    `;
    const inject = () => {
        if (!document.head) { requestAnimationFrame(inject); return; }
        document.head.appendChild(style);
    };
    inject();
}
function removeHideStyle() {
    document.getElementById(HIDE_STYLE_ID)?.remove();
}
if (isEnabled) injectHideStyle();

let _avatarPatchApplied = false;
function applyAvatarPatchEarly() {
    if (_avatarPatchApplied || !isEnabled || !storedData.avatar) return;
    try {
        const IU = (window as any).Vencord?.Webpack?.findByProps?.("getUserAvatarURL");
        if (!IU?.getUserAvatarURL) return;
        const orig = IU.getUserAvatarURL;
        IU.getUserAvatarURL = function (user: any, ...args: any[]) {
            return profileDataFor(user?.id ?? user?.userId)?.avatar || orig(user, ...args);
        };
        _avatarPatchApplied = true;
    } catch { }
}

const serverAvatarOriginals = new Map<string, Function>();

/** The custom avatar of the user a server avatar belongs to, if they have one */
function customServerAvatar(key: string, args: any[]) {
    const first = args[0];
    return profileDataFor(key === "getGuildMemberAvatarURLSimple" ? first?.userId : first?.userId ?? first?.id)?.avatar || null;
}

function patchServerAvatars() {
    const icons = IconUtils as any;
    for (const key of ["getGuildMemberAvatarURLSimple", "getGuildMemberAvatarURL"]) {
        const original = icons?.[key];
        if (typeof original !== "function" || serverAvatarOriginals.has(key)) continue;
        serverAvatarOriginals.set(key, original);
        icons[key] = function (this: unknown, ...args: any[]) {
            return customServerAvatar(key, args) || original.apply(this, args);
        };
    }
}

function unpatchServerAvatars() {
    const icons = IconUtils as any;
    for (const [key, original] of serverAvatarOriginals) if (icons) icons[key] = original;
    serverAvatarOriginals.clear();
}

async function loadData() {
    try {
        const allData = await DataStore.get(DS_ALL_DATA) as Record<string, CustomProfileData> | null;
        const allEnabled = await DataStore.get(DS_ALL_ENABLED) as Record<string, boolean> | null;
        if (allData && typeof allData === "object" && Object.keys(allData).length > 0) {
            allAccountsData = allData;
            allAccountsEnabled = allEnabled || {};
            syncCurrentUserData();
            saveAllDataSync();
            saveDataSync(storedData, isEnabled);
            return;
        }
        const d = await DataStore.get(DS_KEY) as CustomProfileData | null;
        const e = await DataStore.get(DS_ENABLED) as boolean | null;
        if (d !== null) storedData = d;
        if (e !== null) isEnabled = e === true;
        const myId = AuthenticationStore?.getId?.();
        if (myId && storedData && Object.keys(storedData).length > 0) {
            allAccountsData[myId] = storedData;
            allAccountsEnabled[myId] = isEnabled;
            DataStore.set(DS_ALL_DATA, allAccountsData).catch(() => { });
            DataStore.set(DS_ALL_ENABLED, allAccountsEnabled).catch(() => { });
            saveAllDataSync();
        }
        saveDataSync(storedData, isEnabled);
    } catch (err) { }
}

async function copyUserProfile(userId: string) {
    try {
        const user = UserStore.getUser(userId) as any;
        if (!user) return;

        const { findByProps } = await import("@webpack") as any;
        const UserProfileStore = findByProps("getUserProfile", "getGuildMemberProfile") as any;
        const IU = IconUtils as any;
        const profile = UserProfileStore?.getUserProfile?.(userId) ?? {};

        const newData: CustomProfileData = {
            username: user.username || "",
            globalName: user.globalName || "",
            pronouns: "",
            bio: "",
            accentColor: undefined,
            accentColor2: undefined,
            banner: "",
            avatar: "",
            badgeFlags: 0,
            customBadgeIds: [],
            nitro: false,
            nitroLevel: -1,
            boostMonths: -1,
            decorationAsset: undefined,
            createdAt: undefined,
            copiedUserId: userId
        };

        if (user.bio !== undefined) newData.bio = user.bio || "";
        if (profile.bio !== undefined) newData.bio = profile.bio || "";

        try {
            const avatarUrl = IU?.getUserAvatarURL?.(user, false, 512)
                ?? (user.avatar ? `https://cdn.discordapp.com/avatars/${userId}/${user.avatar}.${user.avatar.startsWith("a_") ? "gif" : "png"}?size=512` : null);
            if (avatarUrl) newData.avatar = avatarUrl;
        } catch { }

        const hasNitro = (profile.premiumType ?? 0) > 0;
        newData.nitro = hasNitro;

        if (hasNitro) {
            const premiumSince = profile.premiumSince ?? user.premiumSince ?? null;
            if (premiumSince) {
                const months = Math.floor((Date.now() - new Date(premiumSince).getTime()) / (1000 * 60 * 60 * 24 * 30));
                newData.nitroLevel = Math.max(0, NITRO_LEVEL_MONTHS.findLastIndex(min => months >= min));
            } else {
                newData.nitroLevel = 0;
            }
        }

        const boostSince = profile.premiumGuildSince ?? null;
        if (boostSince) {
            const bMonths = Math.floor((Date.now() - new Date(boostSince).getTime()) / (1000 * 60 * 60 * 24 * 30));
            if (bMonths >= 24) newData.boostMonths = 8;
            else if (bMonths >= 18) newData.boostMonths = 7;
            else if (bMonths >= 15) newData.boostMonths = 6;
            else if (bMonths >= 12) newData.boostMonths = 5;
            else if (bMonths >= 9) newData.boostMonths = 4;
            else if (bMonths >= 6) newData.boostMonths = 3;
            else if (bMonths >= 3) newData.boostMonths = 2;
            else if (bMonths >= 2) newData.boostMonths = 1;
            else newData.boostMonths = 0;
        }

        const bannerId = profile.banner ?? user.banner ?? null;
        if (bannerId) newData.banner = `https://cdn.discordapp.com/banners/${userId}/${bannerId}.${bannerId.startsWith("a_") ? "gif" : "png"}?size=512`;

        if (profile.accentColor !== undefined) newData.accentColor = profile.accentColor;
        else if (user.accentColor !== undefined) newData.accentColor = user.accentColor;

        try {
            const ms = Number(BigInt(userId) >> 22n) + 1420070400000;
            newData.createdAt = new Date(ms).toISOString().slice(0, 10);
        } catch { }

        try {
            const flags = user.publicFlags ?? 0;
            let badgeFlags = 0;
            for (const { flag } of BADGES) { if (flags & flag) badgeFlags |= flag; }
            newData.badgeFlags = badgeFlags;
            const decoration = user.avatarDecorationData;
            if (decoration?.skuId || decoration?.asset) newData.decorationAsset = decoration.skuId ?? decoration.asset;
        } catch { }

        applyCopiedProfile(userId, newData);
    } catch (err) {
        console.error("[CustomProfile] copyUserProfile error:", err);
    }
}

function applyCopiedProfile(userId: string, newData: CustomProfileData) {
    const myId = AuthenticationStore.getId();
    if (!myId) return false;
    storeOwnProfile(myId, { ...newData, copiedUserId: userId }, true);
    return true;
}

/**
 * The same profile on every device: one saved on a phone or another computer is taken in here, and one taken back there
 * is turned off here and kept. A look copied from someone else stays
 */
function adoptOwnProfile(data: CustomProfileData | null) {
    const myId = AuthenticationStore.getId();
    if (!myId || storedData.copiedUserId) return false;
    storeOwnProfile(myId, data ?? storedData, !!data);
    return true;
}

function storeOwnProfile(myId: string, data: CustomProfileData, enabled: boolean) {
    allAccountsData[myId] = data;
    allAccountsEnabled[myId] = enabled;
    storedData = data;
    isEnabled = enabled;
    saveDataSync(data, enabled);
    saveAllDataSync();
    DataStore.set(DS_ALL_DATA, allAccountsData).catch(() => { });
    DataStore.set(DS_ALL_ENABLED, allAccountsEnabled).catch(() => { });

    cachedFakeUser = null;
    cachedOriginalUser = null;
    _trueOriginalUser = null;
    _dataVersion++;
    updateCachedRealData();
    forceAccountPanelRerender();
}

function copySharedProfile(message: Message) {
    const data = readSharedProfileMessage(message);
    if (!data) return;
    if (applyCopiedProfile(message.author.id, data)) showToast(t("Profile copied"), Toasts.Type.SUCCESS);
}

const messageContextMenuPatch: NavContextMenuPatchCallback = (children, { message }: { message?: Message; }) => {
    if (!message || !readSharedProfileMessage(message)) return;
    children.push(<Menu.MenuItem id="cp-copy-shared-profile" label={t("Copy profile")} action={() => copySharedProfile(message)} />);
};

const userContextMenuPatch: NavContextMenuPatchCallback = (children, { user }: any) => {
    if (!children || !Array.isArray(children) || !user || !user.id) return;
    try {
        const me = UserStore.getCurrentUser();
        if (!me || user.id === me.id) return;
        const isCopied = isEnabled && storedData.copiedUserId === user.id;

        const menuItem = isCopied ? (
            <Menu.MenuItem
                id="remove-copy-profile"
                label={t("Remove copy profile")}
                color="danger"
                action={() => {
                    try {
                        const myId = AuthenticationStore?.getId?.();
                        if (myId) {
                            delete allAccountsData[myId];
                            delete allAccountsEnabled[myId];
                        }
                        storedData = {};
                        isEnabled = false;
                        saveDataSync({}, false);
                        cachedFakeUser = null;
                        cachedOriginalUser = null;
                        _trueOriginalUser = null;
                        _dataVersion++;
                        saveAllDataSync();
                        DataStore.set(DS_ALL_DATA, allAccountsData).catch(() => { });
                        DataStore.set(DS_ALL_ENABLED, allAccountsEnabled).catch(() => { });
                        forceAccountPanelRerender();
                    } catch (e) {
                        console.error("[CustomProfile] Error removing copy:", e);
                    }
                }}
            />
        ) : (
            <Menu.MenuItem
                id="copy-user-profile"
                label={t("Copy this profile")}
                action={() => copyUserProfile(user.id)}
            />
        );

        require("../../utils/moggcordContextMenu").addCategorizedUserContextItem(
            children,
            "Customization",
            menuItem
        );
    } catch (err) {
        console.error("[CustomProfile] Context menu patch error:", err);
    }
};

function getRealNames(): { username: string | null; globalName: string | null; } {
    try {
        const u = UserStore.getCurrentUser();
        return { username: u?.username ?? null, globalName: u?.globalName ?? null };
    } catch { return { username: null, globalName: null }; }
}

function getRealDateVariants(): string[] {
    try {
        const u = UserStore.getCurrentUser();
        if (!u?.id) return [];
        const ms = Number(BigInt(u.id) >> 22n) + 1420070400000;
        const d = new Date(ms);
        const variants = new Set<string>();
        const locales = ["en-US", "en-GB", "fr-FR", "de-DE", "it-IT", navigator.language];
        const fmtSpecs: Intl.DateTimeFormatOptions[] = [
            { day: "numeric", month: "short", year: "numeric" },
            { day: "numeric", month: "long", year: "numeric" },
            { month: "short", day: "numeric", year: "numeric" },
            { month: "long", day: "numeric", year: "numeric" },
            { day: "2-digit", month: "2-digit", year: "numeric" },
        ];
        for (const loc of locales) {
            for (const fmt of fmtSpecs) {
                try {
                    const s = new Intl.DateTimeFormat(loc, fmt).format(d);
                    variants.add(s); variants.add(s.replace(/\s/g, " ")); variants.add(s.replace(/\s/g, "\u00a0"));
                } catch { }
            }
        }
        const day = d.getDate(); const year = d.getFullYear(); const monthsShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        const monthsLong = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        const mS = monthsShort[d.getMonth()]; const mL = monthsLong[d.getMonth()];
        const patterns = [`${day} ${mS} ${year}`, `${day} ${mL} ${year}`, `${mS} ${day}, ${year}`, `${mL} ${day}, ${year}`, d.toISOString().slice(0, 10)];
        for (const p of patterns) { variants.add(p); variants.add(p.replace(/ /g, "\u00a0")); variants.add(p.replace(/\u00a0/g, " ")); }
        variants.add(year.toString()); return [...variants].filter(v => v.length >= 4);
    } catch { return []; }
}

function getFakeDateVariants(isoDate: string): string[] {
    try {
        const d = new Date(isoDate + "T12:00:00Z");
        const variants = new Set<string>();
        const fmtSpecs: Intl.DateTimeFormatOptions[] = [
            { day: "numeric", month: "short", year: "numeric" },
            { day: "numeric", month: "long", year: "numeric" },
            { month: "short", day: "numeric", year: "numeric" },
            { month: "long", day: "numeric", year: "numeric" },
        ];
        for (const fmt of fmtSpecs) { try { variants.add(new Intl.DateTimeFormat(navigator.language, fmt).format(d)); } catch { } }
        return [...variants];
    } catch { return []; }
}

let _cachedMyId: string | null = null;
let _realUsername = "";
let _realGlobalName = "";
let _realDateCacheKey = "";
let _realDateCache: string[] = [];
let _fakeDateCacheKey = "";
let _fakeDateCache: string[] = [];

function updateCachedRealData() {
    try { const myId = AuthenticationStore?.getId?.(); if (myId) _cachedMyId = myId; } catch { }
}

let _domQueued = false;
let _domMutations: MutationRecord[] = [];
let _domPatchedText = false;
const DOM_TEXT_SCAN_LIMIT = 600;

function shouldSkipDomText(node: Node) {
    const element = node.nodeType === Node.TEXT_NODE
        ? (node as Text).parentElement
        : node instanceof Element ? node : null;
    return Boolean(element?.closest("[data-slate-editor], textarea, input, [contenteditable='true'], [role='textbox']"));
}

function shouldProcessDomMutation(mutation: MutationRecord) {
    if (!needsDomTextObserver()) return false;
    if (shouldSkipDomText(mutation.target)) return false;
    if (mutation.type === "characterData") return nodeHasReplacementText(mutation.target);
    return Array.from(mutation.addedNodes).some(nodeHasReplacementText);
}

function getCachedRealDateVariants() {
    let key = "";
    try { key = UserStore.getCurrentUser()?.id ?? ""; } catch { }
    if (key === _realDateCacheKey) return _realDateCache;
    _realDateCacheKey = key;
    _realDateCache = getRealDateVariants();
    return _realDateCache;
}

function getCachedFakeDateVariants(isoDate: string) {
    if (isoDate === _fakeDateCacheKey) return _fakeDateCache;
    _fakeDateCacheKey = isoDate;
    _fakeDateCache = getFakeDateVariants(isoDate);
    return _fakeDateCache;
}

function hasReplacementText(text: string | null) {
    if (!text) return false;
    if (_realUsername && storedData.username && text.includes(_realUsername)) return true;
    if (_realGlobalName && storedData.globalName && text.includes(_realGlobalName)) return true;
    if (!storedData.createdAt) return false;
    return getCachedRealDateVariants().some(realDate =>
        realDate.length >= 4 && (text.includes(realDate) || text.toLowerCase().includes(realDate.toLowerCase()))
    );
}

function nodeHasReplacementText(node: Node, limit = DOM_TEXT_SCAN_LIMIT) {
    if (shouldSkipDomText(node)) return false;
    if (node.nodeType === Node.TEXT_NODE) return hasReplacementText((node as Text).nodeValue);
    if (!(node instanceof Element)) return false;
    if (node.childElementCount === 0) return hasReplacementText(node.textContent);

    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    let checked = 0;
    while ((n = walker.nextNode())) {
        if (checked++ >= limit) return false;
        if (!shouldSkipDomText(n) && hasReplacementText((n as Text).nodeValue)) return true;
    }
    return false;
}

function scanTextNode(node: Text) {
    if (!needsDomTextObserver() || !node.nodeValue) return;
    if (shouldSkipDomText(node)) return;
    try { if (_trueOriginalUser) { _realUsername = _trueOriginalUser.username || _realUsername; _realGlobalName = _trueOriginalUser.globalName || _realGlobalName; } } catch { }
    const val = (node as any).__cp_orig || node.nodeValue;
    if (!hasReplacementText(val)) return;
    let result = val;
    let replaced = false;
    if (storedData.createdAt) {
        const realDates = getCachedRealDateVariants(); const fakeDates = getCachedFakeDateVariants(storedData.createdAt);
        if (realDates.length > 0 && fakeDates.length > 0) {
            for (let i = 0; i < realDates.length; i++) {
                const realDate = realDates[i];
                if (realDate.length >= 4 && (val.includes(realDate) || val.toLowerCase().includes(realDate.toLowerCase()))) {
                    result = result.split(realDate).join(fakeDates[0]); replaced = true;
                }
            }
        }
    }
    if (_realUsername && storedData.username && result.includes(_realUsername)) { result = result.split(_realUsername).join(storedData.username); replaced = true; }
    if (_realGlobalName && storedData.globalName && result.includes(_realGlobalName)) { result = result.split(_realGlobalName).join(storedData.globalName); replaced = true; }
    if (replaced && result !== node.nodeValue) { if ((node as any).__cp_orig === undefined) (node as any).__cp_orig = val; node.nodeValue = result; _domPatchedText = true; }
}

function scanNode(node: Node) {
    if (shouldSkipDomText(node)) return;
    if (node.nodeType === Node.TEXT_NODE) { scanTextNode(node as Text); return; }
    if (node instanceof Element && node.childElementCount === 0 && !hasReplacementText(node.textContent)) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    let scanned = 0;
    while ((n = walker.nextNode())) {
        if (scanned++ >= DOM_TEXT_SCAN_LIMIT) break;
        scanTextNode(n as Text);
    }
}

function processDomBatch() {
    _domQueued = false;
    if (!needsDomTextObserver()) { _domMutations = []; return; }
    const batch = _domMutations; _domMutations = [];
    for (const m of batch) {
        if (m.type === "characterData") scanTextNode(m.target as Text);
        else for (const n of m.addedNodes) {
            if (nodeHasReplacementText(n)) scanNode(n);
        }
    }
}

function startDomObserver() {
    stopDomObserver(); if (!needsDomTextObserver()) return;
    const runInitialScan = () => {
        if (typeof requestIdleCallback === "function") {
            requestIdleCallback(() => scanNode(document.body), { timeout: 3000 });
        } else {
            setTimeout(() => scanNode(document.body), 0);
        }
    };
    runInitialScan();
    domObserver = new MutationObserver(mutations => {
        if (!isEnabled || !mutations.length) return;
        const relevantMutations = mutations.filter(shouldProcessDomMutation);
        if (!relevantMutations.length) return;
        _domMutations.push(...relevantMutations);
        if (!_domQueued) { _domQueued = true; setTimeout(() => requestAnimationFrame(processDomBatch), 10); }
    });
    domObserver.observe(document.body, { childList: true, subtree: true });
}

function stopDomObserver() {
    domObserver?.disconnect(); domObserver = null;
    if (!_domPatchedText) return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n: Node | null;
    while ((n = walker.nextNode())) { if ((n as any).__cp_orig !== undefined) { n.nodeValue = (n as any).__cp_orig; delete (n as any).__cp_orig; } }
    _domPatchedText = false;
}

function isMe(userId: string | null | undefined): boolean {
    if (!userId) return false;
    if (_cachedMyId) return _cachedMyId === userId;
    try { const myId = AuthenticationStore?.getId?.(); if (myId) { _cachedMyId = myId; return myId === userId; } } catch { }
    return false;
}

function EditIcon({ size = 18 }: { size?: number; }) {
    return <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" /></svg>;
}
function FolderIcon() {
    return <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2Z" /></svg>;
}
function TrashIcon() {
    return <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v2h4a1 1 0 1 1 0 2h-1.1l-.9 12.1A3 3 0 0 1 17 23H7a3 3 0 0 1-3-2.9L3.1 8H2a1 1 0 0 1 0-2h4V4Zm2 0v2h6V4H9ZM5.1 8l.9 11.9a1 1 0 0 0 1 .1h6a1 1 0 0 0 1-.1L14.9 8H5.1Z" /></svg>;
}
function SaveIcon() {
    return <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M17 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7l-4-4Zm-5 16a3 3 0 1 1 0-6 3 3 0 0 1 0 6Zm3-10H5V5h10v4Z" /></svg>;
}

function SectionLabel({ children, style }: { children: React.ReactNode; style?: React.CSSProperties; }) {
    return <div className="cp-section-label" style={style}>{children}</div>;
}

function Field({ label, value, placeholder, onChange, type = "text" }: {
    label: string; value: string; placeholder?: string; onChange: (v: string) => void; type?: string;
}) {
    return (
        <div className="cp-field">
            <SectionLabel>{label}</SectionLabel>
            <input className="cp-input" type={type} value={value} placeholder={placeholder} onChange={e => onChange(e.target.value)} />
        </div>
    );
}

function ImageUpload({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void; }) {
    const fileRef = React.useRef<HTMLInputElement>(null);
    function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = ev => { if (ev.target?.result) onChange(ev.target.result as string); };
        reader.readAsDataURL(file);
    }
    return (
        <div className="cp-field">
            <SectionLabel>{label}</SectionLabel>
            <div className="cp-image-row">
                <input className="cp-input cp-url-input" placeholder={t("Image URL...")} value={value.startsWith("data:") ? "" : value} onChange={e => onChange(e.target.value)} />
                <button className="cp-file-btn" onClick={() => fileRef.current?.click()} title={t("Choose a file")}><FolderIcon /></button>
                <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={handleFile} />
                {value && <>
                    <img src={value} alt="" className="cp-preview-avatar" />
                    <button className="cp-clear-btn" onClick={() => onChange("")} title={t("Delete")}><CloseIcon /></button>
                </>}
            </div>
        </div>
    );
}

function Toggle({ label, checked, onChange, sublabel }: { label: string; checked: boolean; onChange: (v: boolean) => void; sublabel?: string; }) {
    return (
        <div className="cp-toggle-row" onClick={() => onChange(!checked)}>
            <div className="cp-toggle-text">
                <span className="cp-toggle-label">{label}</span>
                {sublabel && <span className="cp-toggle-sub">{sublabel}</span>}
            </div>
            <div className={`cp-toggle ${checked ? "cp-toggle--on" : ""}`}><div className="cp-toggle-thumb" /></div>
        </div>
    );
}

function BadgeBtn({ label, icon, active, onClick }: { label: string; icon?: string; active: boolean; onClick: () => void; }) {
    return (
        <button onClick={onClick} className={`cp-badge ${active ? "cp-badge--on" : ""}`}
            style={{ display: "flex", alignItems: "center", gap: 5 }}>
            {icon && <img src={icon} alt="" style={{ width: 16, height: 16, objectFit: "contain", flexShrink: 0 }} />}
            <span>{label}</span>
        </button>
    );
}

function BadgePicker({ selected, onChange, nitroType, onNitroType, boostLevel, onBoostLevel, customIds, onCustomIds, oldName, onOldName, tiered, onTiered }: {
    selected: number; onChange: (v: number) => void;
    nitroType: number; onNitroType: (v: number) => void;
    boostLevel: number; onBoostLevel: (v: number) => void;
    customIds: string[]; onCustomIds: (v: string[]) => void;
    oldName: string; onOldName: (v: string) => void;
    tiered: Record<string, number>; onTiered: (v: Record<string, number>) => void;
}) {
    const hasOldName = customIds.includes("oldname");
    const toggleSpecial = (id: string) => onCustomIds(customIds.includes(id) ? customIds.filter(x => x !== id) : [...customIds, id]);
    const giftId = customIds.find(x => GIFT_IDS.includes(x));
    const giftNames = giftTierNames();
    const pickTier = (key: string, tier: number) => {
        const { [key]: _, ...rest } = tiered;
        onTiered(tier < 0 ? rest : { ...rest, [key]: tier });
    };
    return (
        <div className="cp-field">
            <SectionLabel>{t("Badges")}</SectionLabel>
            <div className="cp-badges">
                {BADGES.map(b => (
                    <BadgeBtn key={b.flag} label={b.label} icon={b.icon}
                        active={!!(selected & b.flag)} onClick={() => onChange(selected ^ b.flag)} />
                ))}
            </div>
            <SectionLabel style={{ marginTop: 8 }}>{t("Evolving Nitro Badge")}</SectionLabel>
            <div className="cp-badges">
                <BadgeBtn label={t("None")} active={nitroType === -1} onClick={() => onNitroType(-1)} />
                {NITRO_LEVELS.map((n, i) => (
                    <BadgeBtn key={i} label={n.label} icon={n.icon} active={nitroType === i} onClick={() => {
                        onNitroType(i);
                        // Reset boost when selecting nitro type manually if desired,
                        // but usually these are separate.
                    }} />
                ))}
            </div>
            <SectionLabel style={{ marginTop: 8 }}>{t("Special Badges")}</SectionLabel>
            <div className="cp-badges">
                <BadgeBtn label={t("Old username")} icon={OLD_NAME_BADGE_ICON} active={hasOldName} onClick={() => toggleSpecial("oldname")} />
                {["quest", "meadow", "orbs"].map(id => (
                    <BadgeBtn key={id} label={SPECIAL_BADGES[id].label} icon={SPECIAL_BADGES[id].icon} active={customIds.includes(id)} onClick={() => toggleSpecial(id)} />
                ))}
            </div>
            {hasOldName && (
                <div className="cp-field" style={{ marginTop: 6 }}>
                    <SectionLabel style={{ marginTop: 0 }}>{t("Old username displayed in tooltip")}</SectionLabel>
                    <input className="cp-input" value={oldName} placeholder="OldUser#0000"
                        onChange={e => onOldName(e.target.value)} />
                    <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 3 }}>
                        {t('Ex : Triggerr#5954 — will appear as "Old username: Triggerr#5954" when hovering the badge.')}
                    </div>
                </div>
            )}
            <SectionLabel style={{ marginTop: 8 }}>{t("Gifting")}</SectionLabel>
            <div className="cp-badges">
                <BadgeBtn label={t("None")} active={!giftId} onClick={() => onCustomIds(customIds.filter(x => !GIFT_IDS.includes(x)))} />
                {GIFT_IDS.map((id, i) => (
                    <BadgeBtn key={id} label={giftNames[i]} icon={SPECIAL_BADGES[id].icon}
                        active={giftId === id} onClick={() => onCustomIds([...customIds.filter(x => !GIFT_IDS.includes(x)), id])} />
                ))}
            </div>
            <SectionLabel style={{ marginTop: 8 }}>{t("Boost Badge (Server Booster)")}</SectionLabel>
            <div className="cp-badges">
                <BadgeBtn label={t("None")} active={boostLevel === -1} onClick={() => onBoostLevel(-1)} />
                {boostLabels().map((lbl, i) => (
                    <BadgeBtn key={i} label={lbl} icon={BOOST_ICONS[i]} active={boostLevel === i} onClick={() => onBoostLevel(i)} />
                ))}
            </div>
            {TIERED_BADGES.map(type => {
                const current = tiered[type.key] ?? -1;
                return (
                    <React.Fragment key={type.key}>
                        <SectionLabel style={{ marginTop: 8 }}>{type.label}</SectionLabel>
                        <div className="cp-badges">
                            <BadgeBtn label={t("None")} active={current === -1} onClick={() => pickTier(type.key, -1)} />
                            {type.tiers.map((tier, i) => (
                                <BadgeBtn key={i} label={tier.label} icon={tier.icon} active={current === i} onClick={() => pickTier(type.key, i)} />
                            ))}
                        </div>
                    </React.Fragment>
                );
            })}
        </div>
    );
}

function forceAccountPanelRerender() {
    setManagedBadges(isEnabled ? buildBadges(storedData) : []);
    try {
        const WP = (Vencord as any).Webpack;
        const UserStore = WP?.findByStoreName("UserStore");
        if (UserStore && UserStore.emitChange) UserStore.emitChange();

        // Force UserProfileStore (side profile panel and popouts)
        const UPS = WP?.findByStoreName("UserProfileStore");
        if (UPS && UPS.emitChange) UPS.emitChange();

        // Force MultiAccountStore to re-notify the "Switch Account" switcher
        const MAS = WP?.findByProps?.("getUsers", "getValidUsers", "getHasLoggedInAccounts");
        if (MAS && MAS.emitChange) MAS.emitChange();

        // Dispatch local update without corrupting global store
        // Forces React to re-calculate useCurrentUser hooks
        FluxDispatcher.dispatch({ type: "USER_SETTINGS_PROTO_UPDATE", settings: { type: 1, proto: {} } });

        // Restart full DOM scan
        if (needsDomTextObserver()) startDomObserver();
        else stopDomObserver();
    } catch { }
}

function CustomProfileModal({ rootProps }: { rootProps: any; }) {
    const myId = AuthenticationStore?.getId?.() || "";
    const [selectedAccountId, setSelectedAccountId] = React.useState(myId);
    const [data, setData] = React.useState<CustomProfileData>(() => ({ ...(allAccountsData[myId] || storedData || {}) }));
    const [saving, setSaving] = React.useState(false);
    const [activeTab, setActiveTab] = React.useState<(typeof PROFILE_TABS)[number]["id"]>("info");
    const panelId = React.useId();
    const nitroLevel = data.nitroLevel ?? -1;
    const boostLevel = data.boostMonths ?? -1;
    const customIds = data.customBadgeIds ?? [];
    const oldName = data.oldName ?? "";

    // Retrieve all connected accounts
    const accounts = React.useMemo(() => {
        try {
            // Tentative 1: via MultiAccountStore global
            const MAS = (window as any).Vencord?.Webpack?.findByProps?.("getUsers", "getValidUsers");
            if (MAS?.getUsers) {
                const users = MAS.getUsers();
                if (Array.isArray(users) && users.length > 0) return users;
            }

            // Tentative 2: via le store interne
            const internalStore = (window as any).Vencord?.Webpack?.findStore?.("MultiAccountStore");
            if (internalStore?.getUsers) {
                const users = internalStore.getUsers();
                if (Array.isArray(users) && users.length > 0) return users;
            }
        } catch (e) { console.error("[CustomProfile] Failed to fetch accounts:", e); }

        const me = UserStore.getCurrentUser();
        // Pour debug: si on ne trouve qu'un compte, on simule quand même pour voir si la barre s'affiche
        return me ? [me, { ...me, id: "debug-placeholder", username: "Second Account?", globalName: "Simulation" }] : [];
    }, []);

    // When changing selected account, load its data
    React.useEffect(() => {
        const newData = allAccountsData[selectedAccountId] || {};
        setData({ ...newData });
    }, [selectedAccountId]);

    function set<K extends keyof CustomProfileData>(key: K, val: CustomProfileData[K]) {
        setData(d => ({ ...d, [key]: val }));
    }

    async function save() {
        try {
            setSaving(true);
            const savedData = { ...data };

            // Save in multi-accounts storage
            allAccountsData[selectedAccountId] = savedData;
            allAccountsEnabled[selectedAccountId] = true;

            // If it's the active account, update globals
            if (selectedAccountId === myId) {
                storedData = savedData;
                isEnabled = true;
                saveDataSync(storedData, true);
                cachedFakeUser = null;
                cachedOriginalUser = null;
                _dataVersion++;
            }

            // Save all in localStorage + IndexedDB
            saveAllDataSync();
            DataStore.set(DS_ALL_DATA, allAccountsData).catch(() => { });
            DataStore.set(DS_ALL_ENABLED, allAccountsEnabled).catch(() => { });

            updateCachedRealData();
            forceAccountPanelRerender();
            if (selectedAccountId === myId) void shareMyProfile(myId, savedData);
        } catch (err) {
            console.error("[CustomProfile] save error:", err);
        } finally {
            setSaving(false);
            rootProps.onClose();
        }
    }

    async function reset() {
        delete allAccountsData[selectedAccountId];
        delete allAccountsEnabled[selectedAccountId];

        if (selectedAccountId === myId) {
            storedData = {};
            isEnabled = false;
            saveDataSync({}, false);
            cachedFakeUser = null;
            cachedOriginalUser = null;
            _trueOriginalUser = null;
            _dataVersion++;
        }

        saveAllDataSync();
        DataStore.set(DS_ALL_DATA, allAccountsData).catch(() => { });
        DataStore.set(DS_ALL_ENABLED, allAccountsEnabled).catch(() => { });
        DataStore.set(DS_KEY, {}).catch(() => { });
        DataStore.set(DS_ENABLED, false).catch(() => { });

        forceAccountPanelRerender();
        if (selectedAccountId === myId) void shareMyProfile(myId, null);
        rootProps.onClose();
    }

    const accentHex = data.accentColor != null ? "#" + data.accentColor.toString(16).padStart(6, "0") : "";

    return (
        <ModalRoot {...rootProps} size={ModalSize.MEDIUM} className={cl("modal")}>
            <ModalHeader separator={false}>
                <div className="cp-header">
                    <EditIcon size={16} />
                    <span className="cp-header-title">{t("Custom Profile")}</span>
                </div>
                <div style={{ marginLeft: "auto", marginRight: 8, minWidth: 200 }}>
                    <Select
                        options={accounts.map((acc: any) => ({
                            value: acc.id,
                            label: acc.globalName || acc.username,
                        }))}
                        isSelected={(v: string) => v === selectedAccountId}
                        select={(v: string) => setSelectedAccountId(v)}
                        serialize={(v: string) => v}
                        renderOptionLabel={(o: any) => (
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <img
                                    src={IconUtils.getUserAvatarURL(accounts.find((a: any) => a.id === o.value), false, 20)}
                                    style={{ borderRadius: "50%", width: 20, height: 20 }}
                                />
                                {o.label}
                            </div>
                        )}
                        renderOptionValue={(selected: any[]) => {
                            const option = selected[0];
                            if (!option) return "Select Account";
                            return (
                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    <img
                                        src={IconUtils.getUserAvatarURL(accounts.find((a: any) => a.id === option.value), false, 20)}
                                        style={{ borderRadius: "50%", width: 20, height: 20 }}
                                    />
                                    {option.label}
                                </div>
                            );
                        }}
                    />
                </div>
                <ModalCloseButton onClick={rootProps.onClose} />
            </ModalHeader>
            <TabBar type="top" look="brand" className={cl("tabs")} selectedItem={activeTab} onItemSelect={setActiveTab}>
                {PROFILE_TABS.map(tab => (
                    <TabBar.Item key={tab.id} id={tab.id} className={cl("tab")} aria-controls={panelId}>
                        {t(tab.label)}
                    </TabBar.Item>
                ))}
            </TabBar>
            <ModalContent key={activeTab} className="cp-content">
                {/* Account selector bar removed since it's now a Select in the header */}
                <div id={panelId} role="tabpanel" aria-label={t(PROFILE_TABS.find(tab => tab.id === activeTab)!.label)}>
                    {activeTab === "info" && <>
                        <Field label={t("Username")} value={data.username ?? ""} placeholder="my_username_00" onChange={v => set("username", v)} />
                        <Field label={t("Display name")} value={data.globalName ?? ""} placeholder="My Name" onChange={v => set("globalName", v)} />
                        <ImageUpload label={t("Profile picture")} value={data.avatar ?? ""} onChange={v => set("avatar", v)} />
                        <Field label={t("Bio")} value={data.bio ?? ""} placeholder={t("My description...")} onChange={v => set("bio", v)} />
                        <Field label={t("Pronouns")} value={data.pronouns ?? ""} placeholder={t("he/him")} onChange={v => set("pronouns", v)} />
                        <Field label={t("Account creation date")} value={data.createdAt ?? ""} placeholder="2010-06-29" type="date" onChange={v => set("createdAt", v)} />
                        <Field label={t("Email address (local display)")} value={data.email ?? ""} placeholder="exemple@mail.com" onChange={v => set("email", v)} />
                        <Field label={t("Phone (local display)")} value={data.phone ?? ""} placeholder="+33 6 00 00 00 00" onChange={v => set("phone", v)} />
                    </>}
                    {activeTab === "badges" && <>
                        <BadgePicker
                            selected={data.badgeFlags ?? 0} onChange={v => set("badgeFlags", v)}
                            nitroType={nitroLevel} onNitroType={v => {
                                set("nitroLevel", v as any);
                                // Levels 1+ (Bronze to Opal) automatically enable Simulate Nitro
                                // Level 0 (Nitro without months) and None (-1) do not enable it
                                if (v >= 1) set("nitro", true);
                            }}
                            boostLevel={boostLevel} onBoostLevel={v => set("boostMonths", v)}
                            customIds={customIds} onCustomIds={v => set("customBadgeIds", v)}
                            oldName={oldName} onOldName={v => set("oldName", v)}
                            tiered={data.tieredBadges ?? {}} onTiered={v => set("tieredBadges", v)}
                        />
                        {nitroLevel >= 0 && <Field label={t("Nitro date")} value={data.nitroSince ?? ""} type="date" onChange={v => set("nitroSince", v || undefined)} />}
                    </>}
                    {activeTab === "appearance" && <>
                        <Toggle label={t("Simulate Nitro")} sublabel={t("Enables banner and profile color")} checked={data.nitro ?? false} onChange={v => set("nitro", v)} />
                        {(data.nitro || hasRealNitro()) && <ImageUpload label={t("Banner")} value={data.banner ?? ""} onChange={v => set("banner", v)} />}
                        <div className="cp-field">
                            <SectionLabel>{t("Profile color (Nitro — gradient possible)")}</SectionLabel>
                            <div className="cp-color-row" style={{ marginBottom: 6 }}>
                                <span style={{ fontSize: 11, color: "var(--text-muted)", marginRight: 6 }}>{t("Color 1")}</span>
                                <input type="color" value={accentHex || "#5865f2"} onChange={e => { const n = parseInt(e.target.value.replace("#", ""), 16); if (!isNaN(n)) set("accentColor", n); }} className="cp-color-swatch" />
                                <input value={accentHex} placeholder="#5865f2" onChange={e => { const h = e.target.value.replace("#", ""); const n = parseInt(h, 16); if (!isNaN(n) && h.length === 6) set("accentColor", n); else if (!e.target.value || e.target.value === "#") set("accentColor", undefined); }} className="cp-input cp-color-input" />
                                {data.accentColor != null && <button className="cp-clear-btn" onClick={() => set("accentColor", undefined)}><CloseIcon /></button>}
                            </div>
                            <div className="cp-color-row">
                                <span style={{ fontSize: 11, color: "var(--text-muted)", marginRight: 6 }}>{t("Color 2")}</span>
                                {(() => {
                                    const hex2 = data.accentColor2 != null ? "#" + data.accentColor2.toString(16).padStart(6, "0") : ""; return (<>
                                        <input type="color" value={hex2 || "#eb459e"} onChange={e => { const n = parseInt(e.target.value.replace("#", ""), 16); if (!isNaN(n)) set("accentColor2", n); }} className="cp-color-swatch" />
                                        <input value={hex2} placeholder="#eb459e (optional)" onChange={e => { const h = e.target.value.replace("#", ""); const n = parseInt(h, 16); if (!isNaN(n) && h.length === 6) set("accentColor2", n); else if (!e.target.value || e.target.value === "#") set("accentColor2", undefined); }} className="cp-input cp-color-input" />
                                        {data.accentColor2 != null && <button className="cp-clear-btn" onClick={() => set("accentColor2", undefined)}><CloseIcon /></button>}
                                    </>);
                                })()}
                            </div>
                        </div>
                        <div className="cp-field">
                            <SectionLabel>{t("Display name style")}</SectionLabel>
                            <DisplayNameStylePicker value={data.displayNameStyles} onChange={v => set("displayNameStyles", v)}
                                previewName={data.globalName || data.username || UserStore.getCurrentUser()?.globalName || UserStore.getCurrentUser()?.username || ""} />
                        </div>
                    </>}
                    {activeTab === "decorations" && <ShopShelves picks={data} onPick={set} />}
                </div>
                <div className="cp-hint">{t("Visual and local modifications only — persistent between restarts.")}</div>
            </ModalContent>
            <ModalFooter className="cp-footer">
                <button className="cp-btn cp-btn-ghost" onClick={rootProps.onClose}>{t("Cancel")}</button>
                <button className="cp-btn cp-btn-danger" onClick={reset}><TrashIcon /><span>{t("Reset")}</span></button>
                <button className="cp-btn cp-btn-primary" onClick={save} disabled={saving}><SaveIcon /><span>{saving ? t("Saving...") : t("Save")}</span></button>
            </ModalFooter>
        </ModalRoot>
    );
}

const CopyProfileIcon = () => <EditIcon size={20} />;

function CustomProfileButton() {
    return <HeaderBarButton icon={() => <EditIcon size={18} />} tooltip="Custom Profile" onClick={() => openModal(props => <CustomProfileModal rootProps={props} />)} />;
}

function fakeUser(user: any): any {
    if (!user) return user;
    try {
        const uid = user?.id ?? user?.userId;
        if (!isMe(uid)) return user;
        return this.fakeCurrentUser(user);
    } catch { return user; }
}

export default definePlugin({
    name: "CustomProfile",
    enabledByDefault: true,
    description: t("Visually customize your Discord profile (username, PFP, banner, badges, bio...) — persistent, only visible to you."),
    authors: [{ name: "Moggcord", id: 0n }],
    dependencies: ["HeaderBarAPI", "ContextMenuAPI"],
    settings,
    contextMenus: { message: messageContextMenuPatch },

    renderMessageAccessory: props => <ProfileCard message={props.message} />,

    messagePopoverButton: {
        icon: CopyProfileIcon,
        render: message => readSharedProfileMessage(message) && {
            label: t("Copy profile"),
            icon: CopyProfileIcon,
            message,
            channel: ChannelStore.getChannel(message.channel_id),
            onClick: () => copySharedProfile(message)
        }
    },

    hideProfileMessage,

    patches: [
        {
            find: ':"SHOULD_LOAD");',
            replacement: {
                match: /\i(?:\?)?.getPreviewBanner\(\i,\i,\i\)(?=.{0,100}"COMPLETE")/,
                replace: "$self.patchBannerUrl(arguments[0])||$&"
            }
        },
        // UserProfileStore patch removed — caused invisible channels for members
        // with high permissions. getUserProfile is called by Discord to calculate
        // VIEW_CHANNEL and other permissions. virtualMerge with premiumType:2 corrupted
        // these calculations even with isMe() guard. DomObserver + fakeCurrentUser are enough.
        {
            find: '.CUSTOM_GIFT?""',
            replacement: {
                match: /\i\.memo\(function\((\i)\)\{(?=(?:\1\.message=[^;]+;){0,2}.{0,30}message:\i,message:\{id:\i\})/,
                replace: "$&$1.message=$self.hideProfileMessage($1.message);"
            }
        },
        {
            find: ".WIDGETS_RTC_UPSELL_COACHMARK)",
            replacement: {
                match: /currentUser:(\i)(?=.{0,200}voiceDb)/,
                replace: "currentUser:$self.fakeCurrentUser($1)"
            }
        },
        {
            find: "DISPLAY_NAME",
            noWarn: true,
            replacement: {
                match: /(?<=currentUser:\i,user:)(\i)/,
                replace: "$self.fakeCurrentUser($1)"
            }
        },
        {
            find: "obfuscatedEmail",
            noWarn: true,
            replacement: [
                {
                    match: /obfuscatedEmail:(\i)/,
                    replace: "obfuscatedEmail:$self.fakeObfuscatedEmail($1)"
                },
                {
                    match: /obfuscatedPhone:(\i)/,
                    replace: "obfuscatedPhone:$self.fakeObfuscatedPhone($1)"
                }
            ]
        },
        {
            find: "isHoveringOrFocusing",
            replacement: [
                {
                    noWarn: true,
                    match: /user:([A-Za-z_$][\w$]*),displayProfile:([A-Za-z_$][\w$]*),themeType/,
                    replace: "user:$self.fakeCurrentUser($1),displayProfile:$2,themeType"
                }
            ]
        },
        {
            find: "AccountPanel",
            replacement: [
                {
                    match: /user:([a-zA-Z0-9_]+),/,
                    replace: "user:$self.fakeCurrentUser($1),"
                }
            ]
        },
        {
            find: "UserAccountSettings",
            replacement: [
                {
                    match: /user:([a-zA-Z0-9_]+),/,
                    replace: "user:$self.fakeCurrentUser($1),"
                },
                {
                    match: /email:([^,}]+),/,
                    replace: "email:$self.fakeObfuscatedEmail($1),"
                }
            ]
        },
        {
            find: "getObfuscatedEmail",
            replacement: [
                {
                    match: /obfuscatedEmail:([^,}]+)/g,
                    replace: "obfuscatedEmail:$self.fakeObfuscatedEmail($1)"
                },
                {
                    match: /obfuscatedPhone:([^,}]+)/g,
                    replace: "obfuscatedPhone:$self.fakeObfuscatedPhone($1)"
                }
            ]
        }
    ],

    _copiedUserId: null as string | null,

    isCopiedUser(userId: string | null | undefined): boolean {
        if (!isEnabled || !userId || !this._copiedUserId) return false;
        return userId === this._copiedUserId;
    },

    fakeCurrentUser(user: any) {
        if (!user || (!isEnabled && this._forceNative !== true) || !isMe(user.id)) return user;

        // Fast cache: if same user + same data, return existing clone
        if (cachedOriginalUser === user && cachedFakeUser && cachedDataHash === _dataVersion) {
            return cachedFakeUser;
        }

        // Retrieve real original user (never a clone)
        const realUser = (user as any).__cp_isClone ? _trueOriginalUser || user : user;
        if (!realUser.__cp_isClone) _trueOriginalUser = realUser;

        // Read real values once
        const realUsername = realUser.__cp_isClone ? (realUser._realUsername || realUser.username) : realUser.username;
        const realGlobalName = realUser.__cp_isClone ? (realUser._realGlobalName ?? realUser.globalName) : realUser.globalName;
        const realDisplayName = realUser.__cp_isClone ? (realUser._realDisplayName ?? realUser.displayName) : realUser.displayName;

        const clone = Object.create(Object.getPrototypeOf(realUser));

        // Copy properties except username/globalName/displayName
        for (const key of Reflect.ownKeys(realUser)) {
            if (key === "username" || key === "globalName" || key === "displayName" || key === "__cp_isClone") continue;
            const desc = Object.getOwnPropertyDescriptor(realUser, key);
            if (desc) Object.defineProperty(clone, key, desc);
        }
        Object.defineProperty(clone, "__cp_isClone", { value: true, enumerable: false, configurable: true });
        // Store real values on clone for next cycles
        clone._realUsername = realUsername;
        clone._realGlobalName = realGlobalName;
        clone._realDisplayName = realDisplayName;

        if (!isEnabled) {
            clone.username = realUsername;
            clone.globalName = realGlobalName;
            clone.displayName = realDisplayName;
            cachedOriginalUser = user;
            cachedFakeUser = clone;
            cachedDataHash = _dataVersion;
            return clone;
        }

        const fakeUser = storedData.username || realUsername;
        const hasCustomGlobalName = !!storedData.globalName;
        const fakeGlobal = hasCustomGlobalName ? storedData.globalName : realGlobalName;
        const origDisplay = realGlobalName || realDisplayName || realUsername;
        const fakeDisplay = hasCustomGlobalName ? (storedData.globalName || origDisplay) : origDisplay;

        Object.defineProperty(clone, "username", {
            get: () => isEnabled ? fakeUser : realUsername,
            set: () => { }, configurable: true, enumerable: true
        });
        Object.defineProperty(clone, "globalName", {
            get: () => isEnabled ? fakeGlobal : realGlobalName,
            set: () => { }, configurable: true, enumerable: true
        });
        Object.defineProperty(clone, "displayName", {
            get: () => isEnabled ? fakeDisplay : (realDisplayName || realGlobalName || realUsername),
            set: () => { }, configurable: true, enumerable: true
        });

        if (storedData.email) clone.email = storedData.email;
        if (storedData.phone) clone.phone = storedData.phone;

        clone.getTag = () => (storedData.username || realUsername) + "#0000";
        clone.getGlobalName = () => isEnabled ? fakeGlobal : realGlobalName;
        clone.toString = () => fakeDisplay;

        // Override createdAt: Discord calculates it from the Snowflake ID via a prototype getter
        // We redefine it directly on the clone so Discord displays the fake date
        // without needing to scan the DOM.
        if (storedData.createdAt) {
            const fakeCreatedAt = new Date(storedData.createdAt + "T12:00:00Z");
            Object.defineProperty(clone, "createdAt", {
                get: () => fakeCreatedAt,
                configurable: true,
                enumerable: true
            });
        }

        if (storedData.decorationAsset) {
            clone.avatarDecoration = null;
            clone.avatarDecorationData = avatarDecoration(storedData.decorationAsset);
        }

        if (storedData.nameplate) clone.collectibles = { ...realUser.collectibles, nameplate: { ...storedData.nameplate, expiresAt: null } };
        if (storedData.displayNameStyles) clone.displayNameStyles = storedData.displayNameStyles;

        // Override flags/nitro/boost so Discord doesn't show real native badges
        const wantedFlags = (isEnabled && storedData.badgeFlags != null) ? storedData.badgeFlags : realUser.publicFlags;
        clone.publicFlags = wantedFlags;
        clone.flags = wantedFlags;

        // With Simulate Nitro off, a real Nitro account keeps its Nitro: taking premiumType away made Discord drop the
        // banner, profile colors and animated avatar, the custom ones included. The Nitro badge is filtered out of the
        // profile's badges either way
        if (isEnabled && storedData.nitro) {
            clone.premiumType = 2;
            clone.premiumSince = nitroSinceDate(storedData);
            clone.premiumGuildSince = boostSinceDate(storedData);
        }

        // Save real values for next cloning cycle
        if (!realUser.__cp_isClone) {
            clone._realPremiumType = realUser.premiumType;
            clone._realPremiumSince = realUser.premiumSince;
            clone._realPremiumGuildSince = realUser.premiumGuildSince;
        }

        cachedOriginalUser = user;
        cachedFakeUser = clone;
        cachedDataHash = _dataVersion;

        return clone;
    },

    hookUserProfile(profile: any, pd: CustomProfileData = storedData) {
        if (!profile) return profile;
        // Cache: if same profile + same data version
        const cached = _profileCache.get(profile);
        if (cached?.v === _dataVersion && cached.pd === pd) return cached.result;
        try {
            const merged: any = {};

            if (pd.bio) merged.bio = pd.bio;
            if (pd.pronouns) merged.pronouns = pd.pronouns;
            if (pd.accentColor != null) merged.accentColor = pd.accentColor;
            if (pd.banner) merged.banner = pd.banner;

            if (pd.decorationAsset) {
                merged.avatarDecoration = null;
                merged.avatarDecorationData = avatarDecoration(pd.decorationAsset);
            }

            if (pd.profileEffectId) {
                merged.profileEffectId = pd.profileEffectId;
                merged.profileEffect = { expireAt: null, skuId: pd.profileEffectId };
            }

            if (pd.profileFrameId) merged.profileFrame = { expiresAt: null, skuId: pd.profileFrameId };

            // A real Nitro account shows its banner and profile colors like a simulated one: Discord draws them from
            // themeColors and only for Nitro, so with Simulate Nitro off they were left out, and the real ones shown
            const realNitro = (profile.premiumType ?? 0) > 0;
            if ((pd.nitro || realNitro) && pd.accentColor != null) merged.themeColors = [pd.accentColor, pd.accentColor2 ?? pd.accentColor];

            if (pd.nitro || pd.badgeFlags != null) {
                // Real Nitro stays: set to 0, Discord treated the profile as one without Nitro and drew no banner
                merged.premiumType = pd.nitro ? 2 : realNitro ? profile.premiumType : 0;

                if (pd.nitro) {
                    merged.premiumSince = nitroSinceDate(pd);
                    merged.premiumGuildSince = boostSinceDate(pd);
                } else if (!realNitro) {
                    merged.premiumSince = null;
                    merged.premiumGuildSince = null;
                }

                // On s'assure que les badges originaux sont écrasés dans le profil
                merged.publicFlags = (pd.badgeFlags != null) ? pd.badgeFlags : profile.publicFlags;
                merged.badges = []; // Force Discord à recalculer la liste à partir de publicFlags et premiumType
            } else if (pd.nitro === false) {
                // Si Nitro simulation est OFF, on force la suppression des badges simulés
                merged.premiumType = profile.premiumType ?? 0;
                merged.premiumSince = profile.premiumSince ?? null;
                merged.premiumGuildSince = profile.premiumGuildSince ?? null;
            } else {
                // BACKPORT FIX : Never force to 0 or null if Nitro is not simulated.
                if (profile.premiumType) merged.premiumType = profile.premiumType;
                if (profile.premiumSince) merged.premiumSince = profile.premiumSince;
                if (profile.premiumGuildSince) merged.premiumGuildSince = profile.premiumGuildSince;
            }

            if ((pd.profileEffectId || pd.profileFrameId) && pd.nitro !== false && !merged.premiumType) merged.premiumType = 2;

            const result = virtualMerge(profile, merged);
            _profileCache.set(profile, { v: _dataVersion, pd, result });
            return result;
        } catch {
            return profile;
        }
    },

    fakeObfuscatedEmail(real: string | null) {
        if (!isEnabled || !storedData.email || !real) return real;
        // Discord often expects to see s***@d***.com format
        const fake = storedData.email;
        const atIdx = fake.indexOf("@");
        if (atIdx <= 1) return fake;
        return fake[0] + "***" + fake.slice(atIdx - 1);
    },

    fakeObfuscatedPhone(real: string | null) {
        if (!isEnabled || !storedData.phone || !real) return real;
        const fake = storedData.phone;
        if (fake.length < 4) return fake;
        return "***-***-" + fake.slice(-4);
    },

    patchBannerUrl({ displayProfile }: any) {
        const userId = displayProfile?.userId;
        if (userId && !isMe(userId)) return getOthersProfile(userId)?.banner ?? null;
        if (!isEnabled || !storedData.banner || !storedData.nitro && !hasRealNitro()) return null;
        try { return isMe(displayProfile?.userId) ? storedData.banner : null; } catch { return null; }
    },

    toolboxActions: {
        [t("Open Custom Profile")]() { openModal(props => <CustomProfileModal rootProps={props} />); },
    },

    _origGetUserAvatarURL: null as any,
    _origExtractTimestamp: null as any,
    _forceNative: false, // Tool variable for local reset

    async start() {
        applyAvatarPatchEarly();
        addHeaderBarButton("custom-profile-btn", () => <CustomProfileButton />, 10);
        addContextMenuPatch("user-context", userContextMenuPatch);
        void startBadgeManagement();
        restartSharing();

        // Listen for account changes to sync data
        FluxDispatcher.subscribe("CONNECTION_OPEN", onAccountSwitch);

        // PERFECT AND SECURE NATIVE INTERCEPTION ON USER STORE.
        try {
            const US = (Vencord as any).Webpack?.findByProps?.("getCurrentUser", "getUser");
            if (US && !US._cp_perfect_hook) {
                const origCurrent = US.getCurrentUser.bind(US);

                // Fast-path cache: skip clone work if user object + data version are unchanged
                let _lastRealUser: any = null;
                let _lastFakeResult: any = null;
                let _lastCacheVersion = -1;

                US.getCurrentUser = () => {
                    const realUser = origCurrent();
                    if (realUser) {
                        // Update name cache only when the user object itself changes
                        if (realUser !== _lastRealUser) {
                            if (realUser.username) _realUsername = realUser.username;
                            if (realUser.globalName) _realGlobalName = realUser.globalName;
                        }
                        // Return cached clone if nothing changed
                        if (realUser === _lastRealUser && _lastCacheVersion === _dataVersion && _lastFakeResult) {
                            return _lastFakeResult;
                        }
                        _lastRealUser = realUser;
                        _lastCacheVersion = _dataVersion;
                        _lastFakeResult = this.fakeCurrentUser(realUser);
                        return _lastFakeResult;
                    }
                    return this.fakeCurrentUser(realUser);
                };

                const origGet = US.getUser.bind(US);
                US.getUser = (id: string) => {
                    const user = origGet(id);
                    if (isMe(id)) return this.fakeCurrentUser(user);
                    const shared = user && getOthersProfile(id);
                    return shared ? fakeSharedUser(user, shared) : user;
                };
                US._cp_perfect_hook = true;
            }
        } catch { }

        // INTERCEPTION ON UserProfileStore (for native Nitro/Boost badges in popout/modal profile)
        try {
            const UPS = (Vencord as any).Webpack?.findByProps?.("getUserProfile", "getGuildMemberProfile");
            if (UPS && !UPS._cp_profile_hook) {
                const origGetProfile = UPS.getUserProfile.bind(UPS);
                UPS.getUserProfile = (userId: string) => {
                    try {
                        const profile = origGetProfile(userId);
                        const pd = profileDataFor(userId);
                        return pd && profile ? this.hookUserProfile(profile, pd) : profile;
                    } catch (e) {
                        console.error("[CustomProfile] Error in getUserProfile hook:", e);
                        return origGetProfile(userId);
                    }
                };
                const origGetGuild = UPS.getGuildMemberProfile.bind(UPS);
                UPS.getGuildMemberProfile = (userId: string, guildId: string) => {
                    try {
                        const profile = origGetGuild(userId, guildId);
                        const pd = profileDataFor(userId);
                        return pd && profile ? this.hookUserProfile(profile, pd) : profile;
                    } catch (e) {
                        console.error("[CustomProfile] Error in getGuildMemberProfile hook:", e);
                        return origGetGuild(userId, guildId);
                    }
                };
                UPS._cp_profile_hook = true;
            }
        } catch { }

        // INTERCEPTION ON MULTI ACCOUNT STORE (For the "Switch Account" menu)
        // Applies custom usernames for ALL accounts in the switcher
        try {
            const WP = (Vencord as any).Webpack;
            const MAS = WP?.findByProps?.("getUsers", "getValidUsers", "getHasLoggedInAccounts");
            if (MAS && !MAS._cp_perfect_hook) {
                function patchAccountUser(u: any) {
                    if (!u?.id) return u;
                    const acctData = allAccountsData[u.id];
                    const acctEnabled = allAccountsEnabled[u.id];
                    if (!acctData || !acctEnabled) return u;
                    const patched: any = { ...u };
                    if (acctData.username) patched.username = acctData.username;
                    if (acctData.globalName) patched.globalName = acctData.globalName;
                    return patched;
                }

                if (MAS.getUsers) {
                    const origGetUsers = MAS.getUsers.bind(MAS);
                    MAS.getUsers = () => {
                        const users = origGetUsers();
                        if (!users || !Array.isArray(users)) return users;
                        return users.map(patchAccountUser);
                    };
                }

                if (MAS.getValidUsers) {
                    const origGetValid = MAS.getValidUsers.bind(MAS);
                    MAS.getValidUsers = () => {
                        const users = origGetValid();
                        if (!users || !Array.isArray(users)) return users;
                        return users.map(patchAccountUser);
                    };
                }

                MAS._cp_perfect_hook = true;
                try { MAS.emitChange?.(); } catch { }
            }
        } catch { }

        // Patch SnowflakeUtils.extractTimestamp pour faker la date de création
        try {
            if (SnowflakeUtils?.extractTimestamp && !this._origExtractTimestamp) {
                this._origExtractTimestamp = SnowflakeUtils.extractTimestamp;
                const origExtract = this._origExtractTimestamp;
                (SnowflakeUtils as any).extractTimestamp = (snowflake: string) => {
                    const createdAt = profileDataFor(snowflake)?.createdAt;
                    if (createdAt) return new Date(createdAt + "T12:00:00Z").getTime();
                    return origExtract(snowflake);
                };
            }
        } catch { }

        loadData().then(() => {
            updateCachedRealData();
            applyAvatarPatchEarly();
            if (isEnabled) {
                forceAccountPanelRerender();
                requestAnimationFrame(() => removeHideStyle());
            } else {
                removeHideStyle();
            }
        });

        // Patch getAvatarDecorationURL pour injecter notre déco uniquement sur notre user
        try {
            const decoMod = (Vencord as any).Webpack?.findByProps?.("getAvatarDecorationURL");
            if (decoMod?.getAvatarDecorationURL) {
                const origDeco = decoMod.getAvatarDecorationURL.bind(decoMod);
                decoMod.getAvatarDecorationURL = (opts: any) => {
                    try {
                        const shared = opts?.userId && !isMe(opts.userId) ? getOthersProfile(opts.userId) : null;
                        if (shared?.decorationAsset) return origDeco({ ...opts, avatarDecoration: avatarDecoration(shared.decorationAsset) });
                        if (isEnabled && storedData.decorationAsset) {
                            const { userId } = opts ?? {};
                            const myId = UserStore.getCurrentUser()?.id;
                            const isOurs = (opts?.avatarDecoration?.skuId === "__fake__")
                                || (opts?.avatarDecoration?.asset === storedData.decorationAsset)
                                || (userId && userId === myId);
                            if (isOurs) return origDeco({ ...opts, avatarDecoration: avatarDecoration(storedData.decorationAsset) });
                        }
                    } catch { }
                    return origDeco(opts);
                };
            }
        } catch { }

        if (IconUtils?.getUserAvatarURL && !_avatarPatchApplied) {
            this._origGetUserAvatarURL = IconUtils.getUserAvatarURL;
            const orig = this._origGetUserAvatarURL;
            (IconUtils as any).getUserAvatarURL = (user: any, ...args: any[]) => profileDataFor(user?.id ?? user?.userId)?.avatar || orig(user, ...args);
            _avatarPatchApplied = true;
        }
        // A server avatar, which Nitro accounts can set, is drawn instead of the account's own: the custom avatar
        // goes there too, or it only showed in DMs
        patchServerAvatars();
    },

    userProfileBadges: [
        {
            getBadges({ userId, badges: nativeBadges }: { userId: string; guildId: string; badges: ProfileBadge[]; }) {
                const pd = profileDataFor(userId);
                if (!pd) return nativeBadges || [];

                const style = { borderRadius: "50%", width: "22px", height: "22px" };
                const wantedFlags = pd.badgeFlags ?? 0;

                // Robust filtering of native badges to avoid duplicates (multi-language support)
                const badges = (nativeBadges || []).filter(b => {
                    const desc = (b.description || "").toLowerCase();
                    const icon = (b.iconSrc || "").toLowerCase();

                    const nitroKeywords = ["nitro", "subscriber", "abonn", "premium", "inscrit"];
                    if (nitroKeywords.some(k => desc.includes(k))) return false;
                    if (icon.includes("nitro") || icon.includes("premium")) return false;

                    const boostKeywords = ["booster", "boost"];
                    if (boostKeywords.some(k => desc.includes(k))) return false;
                    if (icon.includes("boost") || icon.includes("leveling")) return false;

                    // Logic for other flags (Staff, Partner, HypeSquad, etc.)
                    return !BADGES.some(badge => wantedFlags & badge.flag
                        && (badge.label.toLowerCase().split(" ").some(k => k.length > 3 && desc.includes(k)) || icon.includes(badge.icon.split("/").pop()!)));
                });

                const custom = buildBadges(pd).map(({ key, label, icon }): ProfileBadge => ({ key: profileBadgeId(key), description: label, iconSrc: icon, position: 0, props: { style } }));
                return [...badges, ...custom];
            }
        } as ProfileBadge
    ] as ProfileBadge[],

    stop() {
        stopBadgeManagement();
        stopSharing();
        removeHeaderBarButton("custom-profile-btn");
        removeContextMenuPatch("user-context", userContextMenuPatch);
        FluxDispatcher.unsubscribe("CONNECTION_OPEN", onAccountSwitch);
        stopDomObserver();
        removeHideStyle();
        if (this._origExtractTimestamp && SnowflakeUtils) {
            (SnowflakeUtils as any).extractTimestamp = this._origExtractTimestamp;
            this._origExtractTimestamp = null;
        }
        if (this._origGetUserAvatarURL && IconUtils) {
            (IconUtils as any).getUserAvatarURL = this._origGetUserAvatarURL;
            this._origGetUserAvatarURL = null;
        }
        unpatchServerAvatars();
        // Nettoyer le patch avatarDecoration
        try {
            const myUser = UserStore.getCurrentUser() as any;
            if (myUser) {
                try { delete myUser.avatarDecoration; } catch { }
                try { delete myUser.avatarDecorationData; } catch { }
            }
        } catch { }
    },

    settingsAboutComponent() {
        return <Button onClick={() => openModal(props => <CustomProfileModal rootProps={props} />)}>Open Custom Profile</Button>;
    },
});

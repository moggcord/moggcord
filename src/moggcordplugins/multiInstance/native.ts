/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { injectNoDragGuard } from "@main/noDragGuard";
import { RendererSettings } from "@main/settings";
import { MOGGCORD_AVATAR_DATA_URL } from "@main/splashAssets";
import { installPopoutGuard } from "@main/utils/popoutGuard";
import { createHash } from "crypto";
import { app, BrowserWindow, nativeImage, session } from "electron";
import { writeFileSync } from "fs";
import { rm } from "fs/promises";
import { join } from "path";

import { registerMediaPermissionsForSession } from "../../moggcord/main/mediaPermissions";

export interface NativeResult {
    ok: boolean;
    error?: string;
}

export type InstanceMode = "detached" | "grouped";

export interface InstanceUser {
    id: string;
    username: string;
    globalName?: string | null;
    avatarUrl: string;
}

export interface InstanceStatus {
    id: string;
    mode: InstanceMode;
    user?: InstanceUser;
}

const DISCORD_DOMAINS = ["discord.com", "ptb.discord.com", "canary.discord.com"] as const;
const DISCORD_HOSTS = new Set<string>(DISCORD_DOMAINS);
const DISCORD_ATTACHMENT_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);
const PROFILE_ID_RE = /^[a-z0-9_-]{1,32}$/i;
const DISCORD_USER_ID_RE = /^\d{17,20}$/;
const LOGIN_CHANNEL = "MOGGCORD_MULTI_INSTANCE_LOGIN";
const LOGIN_PRELOAD_ID = "moggcord-multi-instance-login";
const LOGIN_PRELOAD = `
if (${JSON.stringify(DISCORD_DOMAINS)}.includes(location.hostname)) {
    const login = require("electron").ipcRenderer.sendSync(${JSON.stringify(LOGIN_CHANNEL)});
    if (login) {
        let token;
        try {
            token = JSON.parse(localStorage.getItem("token"));
        } catch {
            token = null;
        }
        if (!token || localStorage.getItem(${JSON.stringify(LOGIN_PRELOAD_ID)}) !== login.hash) {
            localStorage.setItem("token", JSON.stringify(login.token));
            localStorage.setItem(${JSON.stringify(LOGIN_PRELOAD_ID)}, login.hash);
        }
    }
}
`;
const openWindows = new Map<string, {
    ses: Electron.Session;
    win: BrowserWindow;
    saveSession: boolean;
    mode: InstanceMode;
    user?: InstanceUser;
}>();
const configuredSessions = new Set<string>();

type LocalIpc = {
    handle(channel: string, listener: () => void): void;
    removeHandler(channel: string): void;
};

type DiscordDomain = typeof DISCORD_DOMAINS[number];

void app.whenReady()
    .then(() => rm(join(app.getPath("userData"), "moggcord-mi-preloads"), { recursive: true, force: true }))
    .catch(error => console.error("[MultiInstance] Couldn't remove the old login files", error));

function getErrorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

function normalizeProfileId(value: unknown) {
    if (typeof value !== "string") return null;

    const profileId = value.trim();
    if (!PROFILE_ID_RE.test(profileId)) return null;

    return profileId.toLowerCase();
}

function normalizeDisplayName(value: unknown, fallback: string) {
    if (typeof value !== "string") return fallback;

    const displayName = value.trim().replace(/\s+/g, " ").slice(0, 64);
    return displayName || fallback;
}

function normalizeDomain(value: unknown): DiscordDomain {
    return typeof value === "string" && DISCORD_HOSTS.has(value)
        ? value as DiscordDomain
        : "discord.com";
}

function normalizeInstanceMode(value: unknown): InstanceMode {
    return value === "grouped" ? "grouped" : "detached";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function normalizeInstanceUser(value: unknown): InstanceUser | undefined {
    if (!isRecord(value)) return;

    const user = value;
    if (
        typeof user.id !== "string" ||
        !DISCORD_USER_ID_RE.test(user.id) ||
        typeof user.username !== "string" ||
        !user.username.trim() ||
        user.username.length > 64 ||
        typeof user.avatarUrl !== "string"
    ) return;

    try {
        const avatarUrl = new URL(user.avatarUrl);
        if (
            avatarUrl.protocol !== "https:" ||
            !DISCORD_ATTACHMENT_HOSTS.has(avatarUrl.hostname) ||
            !avatarUrl.pathname.startsWith("/avatars/") &&
            !avatarUrl.pathname.startsWith("/embed/avatars/")
        ) return;
    } catch {
        return;
    }

    return {
        id: user.id,
        username: user.username.trim(),
        globalName: typeof user.globalName === "string" && user.globalName.trim()
            ? user.globalName.trim().slice(0, 64)
            : undefined,
        avatarUrl: user.avatarUrl
    };
}

function getPartition(profileId: string) {
    return `persist:moggcord-mi-${profileId}`;
}

function getDiscordUrl(domain: DiscordDomain) {
    return `https://${domain}/channels/@me`;
}

function isDiscordUrl(url: string) {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" && DISCORD_HOSTS.has(parsed.hostname);
    } catch {
        return false;
    }
}

function isDiscordAttachmentUrl(url: string) {
    try {
        const parsed = new URL(url);
        return parsed.protocol === "https:" &&
            DISCORD_ATTACHMENT_HOSTS.has(parsed.hostname) &&
            (parsed.pathname.startsWith("/attachments/") || parsed.pathname.startsWith("/ephemeral-attachments/"));
    } catch {
        return false;
    }
}

function removeBlockingHeaders(responseHeaders: Record<string, string[]> | undefined) {
    const headers = { ...(responseHeaders ?? {}) };

    for (const key of Object.keys(headers)) {
        const normalized = key.toLowerCase();

        if (
            normalized === "content-security-policy" ||
            normalized === "content-security-policy-report-only" ||
            normalized === "permissions-policy" ||
            normalized === "feature-policy"
        ) {
            delete headers[key];
        }
    }

    return headers;
}

function configureSession(partition: string, ses: Electron.Session) {
    if (configuredSessions.has(partition)) return;
    configuredSessions.add(partition);

    ses.webRequest.onHeadersReceived((details, callback) => {
        callback({ responseHeaders: removeBlockingHeaders(details.responseHeaders) });
    });

    registerMediaPermissionsForSession(ses);

    if (ses.getPreloadScripts().some(({ id }) => id === LOGIN_PRELOAD_ID)) return;

    const filePath = join(app.getPath("userData"), `${LOGIN_PRELOAD_ID}.js`);
    writeFileSync(filePath, LOGIN_PRELOAD);
    ses.registerPreloadScript({ type: "frame", id: LOGIN_PRELOAD_ID, filePath });
}

function provideLogin(win: BrowserWindow, token: unknown) {
    let login = typeof token === "string" && token
        ? { token, hash: createHash("sha256").update(token).digest("hex") }
        : null;

    win.webContents.ipc.on(LOGIN_CHANNEL, event => {
        event.returnValue = login;
        login = null;
    });
}

function registerWindowControls(win: BrowserWindow) {
    const localIpc = (win.webContents as { ipc?: LocalIpc; }).ipc;
    if (!localIpc) return () => undefined;

    const handlers = {
        DISCORD_WINDOW_CLOSE: () => {
            if (!win.isDestroyed()) win.close();
        },
        DISCORD_WINDOW_MINIMIZE: () => {
            if (!win.isDestroyed()) win.minimize();
        },
        DISCORD_WINDOW_MAXIMIZE: () => {
            if (win.isDestroyed()) return;
            if (win.isMaximized()) win.unmaximize();
            else win.maximize();
        },
        DISCORD_WINDOW_RESTORE: () => {
            if (!win.isDestroyed()) win.restore();
        },
        DISCORD_WINDOW_TOGGLE_FULLSCREEN: () => {
            if (!win.isDestroyed()) win.setFullScreen(!win.isFullScreen());
        }
    };

    for (const [channel, handler] of Object.entries(handlers)) {
        localIpc.handle(channel, handler);
    }

    return () => {
        for (const channel of Object.keys(handlers)) {
            localIpc.removeHandler(channel);
        }
    };
}

function focusWindow(win: BrowserWindow) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
}

export async function openInstance(
    _event: Electron.IpcMainInvokeEvent,
    rawProfileId: unknown,
    rawDisplayName: unknown,
    rawSaveSession: unknown = true,
    rawDomain: unknown = "discord.com",
    rawBlockExternalTokenAccess: unknown = false,
    rawPerformanceMode: unknown = false,
    rawMode: unknown = "detached",
    rawToken?: unknown
): Promise<NativeResult> {
    const profileId = normalizeProfileId(rawProfileId);
    if (!profileId) return { ok: false, error: "Invalid instance profile." };

    const displayName = normalizeDisplayName(rawDisplayName, "Secondary Discord");
    const blockExternalTokenAccess = rawBlockExternalTokenAccess === true;
    const performanceMode = rawPerformanceMode === true;
    const saveSession = !blockExternalTokenAccess && rawSaveSession !== false;
    const domain = normalizeDomain(rawDomain);
    const mode = normalizeInstanceMode(rawMode);
    const existing = openWindows.get(profileId);

    if (existing && !existing.win.isDestroyed()) {
        if (existing.mode !== mode) {
            return { ok: false, error: `Close this instance before reopening it as ${mode}.` };
        }

        if (blockExternalTokenAccess && existing.saveSession) {
            return { ok: false, error: "Close this instance before opening it with token protection." };
        }

        focusWindow(existing.win);
        return { ok: true };
    }

    let win: BrowserWindow | undefined;

    try {
        const savedPartition = getPartition(profileId);
        if (blockExternalTokenAccess) {
            const savedSes = session.fromPartition(savedPartition, { cache: true });
            await savedSes.clearStorageData();
            await savedSes.clearCache();
            configuredSessions.delete(savedPartition);
        }

        const partition = saveSession
            ? savedPartition
            : `moggcord-mi-${profileId}-${Date.now()}`;
        const ses = session.fromPartition(partition, { cache: !blockExternalTokenAccess });
        configureSession(partition, ses);

        const instanceWindow = win = new BrowserWindow({
            width: 1280,
            height: 800,
            minWidth: 940,
            minHeight: 500,
            title: displayName,
            frame: process.platform !== "win32" || RendererSettings.store.winNativeTitleBar === true,
            titleBarStyle: process.platform === "darwin" ? "hidden" : undefined,
            autoHideMenuBar: true,
            backgroundColor: "#313338",
            darkTheme: true,
            icon: mode === "detached" ? nativeImage.createFromDataURL(MOGGCORD_AVATAR_DATA_URL) : undefined,
            show: false,
            webPreferences: {
                preload: join(__dirname, "preload.js"),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: false,
                backgroundThrottling: performanceMode,
                session: ses,
            },
        });

        const cleanupWindowControls = registerWindowControls(instanceWindow);
        const { webContents } = instanceWindow;

        provideLogin(instanceWindow, rawToken);
        installPopoutGuard(webContents);
        injectNoDragGuard(webContents);

        openWindows.set(profileId, { ses, win: instanceWindow, saveSession, mode });

        if (process.platform === "win32" && mode === "detached") {
            instanceWindow.setAppDetails({
                appId: `${app.name}.multiInstance.${profileId}`,
                relaunchDisplayName: displayName
            });
        }

        instanceWindow.once("ready-to-show", () => focusWindow(instanceWindow));
        instanceWindow.once("closed", () => {
            cleanupWindowControls();
            openWindows.delete(profileId);
            configuredSessions.delete(partition);

            if (!saveSession) {
                void ses.clearStorageData();
                void ses.clearCache();
            }
        });
        instanceWindow.on("enter-html-full-screen", () => instanceWindow.setFullScreen(true));
        instanceWindow.on("leave-html-full-screen", () => instanceWindow.setFullScreen(false));

        webContents.on("will-navigate", (event, url) => {
            if (isDiscordAttachmentUrl(url)) {
                event.preventDefault();
                webContents.downloadURL(url);
                return;
            }

            if (!isDiscordUrl(url)) event.preventDefault();
        });

        webContents.on("page-title-updated", (event, title) => {
            const cleanTitle = title.replace(/^\(\d+\)\s*/, "").trim();
            instanceWindow.setTitle(cleanTitle ? `${cleanTitle} (${displayName})` : displayName);
            if (process.platform === "win32") instanceWindow.flashFrame(/^\(\d+\)/.test(title));
            event.preventDefault();
        });

        await instanceWindow.loadURL(getDiscordUrl(domain));
        return { ok: true };
    } catch (error) {
        if (win && !win.isDestroyed()) win.destroy();
        return { ok: false, error: getErrorMessage(error) };
    }
}

export async function getOpenInstances(_event: Electron.IpcMainInvokeEvent): Promise<InstanceStatus[]> {
    return [...openWindows.entries()]
        .filter(([, { win }]) => !win.isDestroyed())
        .map(([id, { mode, user }]) => ({ id, mode, user }));
}

export async function reportInstanceUser(
    event: Electron.IpcMainInvokeEvent,
    rawUser: unknown
): Promise<NativeResult> {
    const entry = [...openWindows.values()].find(({ win }) => !win.isDestroyed() && win.webContents.id === event.sender.id);
    if (!entry) return { ok: true };

    entry.user = normalizeInstanceUser(rawUser);
    return { ok: true };
}

export async function closeInstance(
    _event: Electron.IpcMainInvokeEvent,
    rawProfileId: unknown
): Promise<NativeResult> {
    const profileId = normalizeProfileId(rawProfileId);
    if (!profileId) return { ok: false, error: "Invalid instance profile." };

    const entry = openWindows.get(profileId);
    if (!entry || entry.win.isDestroyed()) return { ok: true };

    entry.win.close();
    return { ok: true };
}

export async function closeAllInstances(_event: Electron.IpcMainInvokeEvent): Promise<NativeResult> {
    for (const { win } of openWindows.values()) {
        if (!win.isDestroyed()) win.close();
    }

    return { ok: true };
}

export async function clearSavedSession(
    _event: Electron.IpcMainInvokeEvent,
    rawProfileId: unknown
): Promise<NativeResult> {
    const profileId = normalizeProfileId(rawProfileId);
    if (!profileId) return { ok: false, error: "Invalid instance profile." };

    const entry = openWindows.get(profileId);
    if (entry && !entry.win.isDestroyed()) {
        return { ok: false, error: "Close this instance before clearing its saved session." };
    }

    try {
        const partition = getPartition(profileId);
        const ses = session.fromPartition(partition, { cache: true });

        await ses.clearStorageData();
        await ses.clearCache();
        configuredSessions.delete(partition);

        return { ok: true };
    } catch (error) {
        return { ok: false, error: getErrorMessage(error) };
    }
}

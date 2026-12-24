/*
 * Moggcord — ChannelWallpaper Plugin
 * Custom wallpaper per channel/DM (image, gif, looping video).
 * Right click on user/channel → Set/modify/delete wallpaper.
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { HeadingTertiary } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import definePlugin, { OptionType } from "@utils/types";
import { Devs } from "@utils/constants";
import { findStoreLazy, findByPropsLazy } from "@webpack";
import { ChannelStore, Menu, React, TextInput, Toasts, showToast, SelectedChannelStore, FluxDispatcher, RelationshipStore, UserStore } from "@webpack/common";
import { sendMessage } from "@utils/discord";
import { t } from "@utils/i18n";
import { parseUrl } from "@utils/misc";
import { ModalContent, ModalFooter, ModalHeader, ModalProps, ModalRoot, openModal } from "@utils/modal";

const MessageActions = findByPropsLazy("deleteMessage");
const SYNC_PREFIX = "\u200b\u200c\u200bNC_WP:";
const SYNC_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net", "i.imgur.com"]);
const LOCAL_FILE = "local-file";

// ── Settings ───────────────────────────────────────────────────────────────────

const settings = definePluginSettings({
    wallpapers: {
        type: OptionType.STRING,
        description: "Wallpapers JSON — do not modify manually (managed by plugin)",
        default: "{}",
        hidden: true,
        restartNeeded: false,
    },
    opacity: {
        type: OptionType.SLIDER,
        description: "Wallpaper opacity (0 = invisible, 1 = full)",
        markers: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0],
        default: 0.3,
        stickToMarkers: false,
        restartNeeded: false,
    },
    blur: {
        type: OptionType.SLIDER,
        description: "Wallpaper blur (px)",
        markers: [0, 2, 5, 10, 15, 20],
        default: 0,
        stickToMarkers: false,
        restartNeeded: false,
    },
    defaultWallpaper: {
        type: OptionType.STRING,
        description: "Default wallpaper URL (for channels without a custom one). Empty = none.",
        default: "",
        restartNeeded: false,
    },
    syncWithFriends: {
        type: OptionType.BOOLEAN,
        description: "Sync wallpapers with Moggcord friends in DMs.",
        default: true,
        restartNeeded: false,
    },
    vpsUrl: {
        type: OptionType.STRING,
        description: "VPS URL (e.g. wss://your-vps:3000). Empty = use hidden messages.",
        default: "",
        restartNeeded: true,
    },
    vpsPassword: {
        type: OptionType.STRING,
        description: "Password for the sync server.",
        default: "moggcord",
        restartNeeded: true,
    },
});

// ── Wallpaper storage helpers ──────────────────────────────────────────────────

function getWallpapers(): Record<string, string> {
    try {
        return JSON.parse(settings.store.wallpapers || "{}");
    } catch {
        return {};
    }
}

const fileKey = (channelId: string) => `ChannelWallpaper_${channelId}`;

function isSyncableUrl(url: string) {
    const parsed = parseUrl(url);
    return parsed?.protocol === "https:" && SYNC_HOSTS.has(parsed.hostname);
}

function getSyncTarget(channelId: string) {
    if (!settings.store.syncWithFriends) return null;
    const channel = ChannelStore.getChannel(channelId);
    if (channel?.type !== 1) return null; // 1 = DM
    if (settings.store.vpsUrl && vpsSocket?.readyState === WebSocket.OPEN) return "server";
    return RelationshipStore.isFriend(channel.recipients[0]) ? "message" : null;
}

function saveWallpaper(channelId: string, url: string, skipSync = false) {
    const wp = getWallpapers();
    if (url) {
        wp[channelId] = url;
    } else {
        delete wp[channelId];
    }
    if (url !== LOCAL_FILE) DataStore.del(fileKey(channelId));
    settings.store.wallpapers = JSON.stringify(wp);
    applyWallpaper(channelId);

    // Peer-to-peer sync
    if (skipSync || (url && !isSyncableUrl(url))) return;
    const target = getSyncTarget(channelId);
    if (target === "server") {
        vpsSocket!.send(JSON.stringify({
            type: "SET",
            channelId,
            url,
            password: settings.store.vpsPassword
        }));
    } else if (target === "message") {
        sendMessage(channelId, { content: SYNC_PREFIX + (url || "DELETE") });
    }
}

function saveLocalWallpaperOnly(channelId: string, url: string) {
    if (url && !isSyncableUrl(url)) return;
    saveWallpaper(channelId, url, true);
}

function getWallpaper(channelId: string): string {
    const wp = getWallpapers();
    return wp[channelId] || settings.store.defaultWallpaper || "";
}

function takeSyncMessage(channelId: string, message: any) {
    if (!message.content?.startsWith(SYNC_PREFIX)) return false;

    const channel = ChannelStore.getChannel(channelId);
    if (channel?.type !== 1) return false;
    const isFromMe = message.author.id === UserStore.getCurrentUser().id;
    if (!isFromMe && (channel.recipients[0] !== message.author.id || !RelationshipStore.isFriend(message.author.id))) return false;

    if (isFromMe) MessageActions?.deleteMessage?.(channelId, message.id);
    if (!settings.store.syncWithFriends) return false;
    const payload = message.content.slice(SYNC_PREFIX.length);
    saveLocalWallpaperOnly(channelId, payload === "DELETE" ? "" : payload);
    return true;
}

function hasWallpaper(channelId: string): boolean {
    const wp = getWallpapers();
    return !!wp[channelId];
}

// ── File picker (browser input fallback) ───────────────────────────────────────

async function uploadToImgur(file: File): Promise<string | null> {
    const formData = new FormData();
    formData.append("image", file);
    try {
        const res = await fetch("https://api.imgur.com/3/image", {
            method: "POST",
            headers: { Authorization: "Client-ID 546c25a59c58ad7" },
            body: formData,
        });
        const json = await res.json();
        return json?.data?.link ?? null;
    } catch { return null; }
}

function pickFileRaw(): Promise<File | null> {
    return new Promise(resolve => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*,video/mp4,video/webm,.gif";
        input.style.display = "none";
        input.onchange = () => {
            const file = input.files?.[0];
            resolve(file || null);
            input.remove();
        };
        input.oncancel = () => { resolve(null); input.remove(); };
        document.body.appendChild(input);
        input.click();
    });
}

function WallpaperUrlModal({ modalProps, onApply }: { modalProps: ModalProps; onApply(url: string): void; }) {
    const [url, setUrl] = React.useState("");
    const address = url.trim();
    const valid = parseUrl(address)?.protocol === "https:";

    function apply() {
        if (!valid) return;
        onApply(address);
        modalProps.onClose();
    }

    return (
        <ModalRoot {...modalProps}>
            <ModalHeader>
                <HeadingTertiary>{t("Wallpaper from a link")}</HeadingTertiary>
            </ModalHeader>
            <ModalContent>
                <Paragraph style={{ margin: "12px 0" }}>{t("Paste a link to an image or GIF. Links from Discord, Imgur, ImgBB, Pinterest, Tenor and Catbox work.")}</Paragraph>
                <TextInput
                    autoFocus
                    placeholder="https://"
                    value={url}
                    onChange={setUrl}
                    onKeyDown={(e: React.KeyboardEvent) => { if (e.key === "Enter") apply(); }}
                    style={{ marginBottom: 16 }}
                />
            </ModalContent>
            <ModalFooter>
                <Button onClick={apply} disabled={!valid}>{t("Apply")}</Button>
                <Button variant="secondary" onClick={modalProps.onClose} style={{ marginRight: 8 }}>{t("Cancel")}</Button>
            </ModalFooter>
        </ModalRoot>
    );
}

// ── CSS Injection ──────────────────────────────────────────────────────────────

const STYLE_ID = "channel-wallpaper-style";
const CONTAINER_ID = "channel-wallpaper-container";
let objectUrl: string | undefined;
let injectObserver: MutationObserver | undefined;

function removeWallpaperElements() {
    injectObserver?.disconnect();
    document.getElementById(STYLE_ID)?.remove();
    document.getElementById(CONTAINER_ID)?.remove();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = undefined;
}

async function applyWallpaper(channelId?: string) {
    const cid = channelId || SelectedChannelStore?.getChannelId?.();
    if (!cid) return;

    let url = getWallpaper(cid);
    const file = url === LOCAL_FILE ? await DataStore.get<File>(fileKey(cid)) : null;
    if (cid !== SelectedChannelStore.getChannelId()) return;

    removeWallpaperElements();
    if (file instanceof Blob) url = objectUrl = URL.createObjectURL(file);
    if (!url || url === LOCAL_FILE) return;

    const opacity = settings.store.opacity ?? 0.3;
    const blur = settings.store.blur ?? 0;
    const isVideo = file?.type?.startsWith("video/") || /\.(mp4|webm|mov)(\?|$)/i.test(url) || url.startsWith("data:video/");

    if (!document.getElementById(STYLE_ID)) {
        const style = document.createElement("style");
        style.id = STYLE_ID;
        // Couvrir les anciens ET nouveaux noms de classes Discord (changement fréquent)
        style.textContent = `
/* Zone messages : rendre le fond transparent pour laisser le wallpaper apparaître */
[class*="messagesWrapper"],
[class*="chatContent"],
[class*="chat-messages"],
[class*="scroller"][class*="message"] {
    background: transparent !important;
}

#${CONTAINER_ID} {
    position: absolute;
    top: 0; left: 0; right: 0; bottom: 0;
    z-index: 0;
    pointer-events: none;
    overflow: hidden;
    opacity: ${opacity};
    ${blur > 0 ? `filter: blur(${blur}px);` : ""}
}

#${CONTAINER_ID} img,
#${CONTAINER_ID} video {
    width: 100%;
    height: 100%;
    object-fit: cover;
}

/* S'assurer que le parent est relatif pour le positionnement du fond */
[class*="messagesWrapper"],
[class*="chatContent"] {
    position: relative !important;
}
`.trim();
        document.head.appendChild(style);
    }

    const container = document.createElement("div");
    container.id = CONTAINER_ID;

    if (isVideo) {
        const video = document.createElement("video");
        video.src = url;
        video.autoplay = true;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        container.appendChild(video);
    } else {
        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        img.draggable = false;
        container.appendChild(img);
    }

    const tryInject = () => {
        // Chercher avec les anciens ET nouveaux noms de classes Discord
        const target =
            document.querySelector('[class*="messagesWrapper"]') ||
            document.querySelector('[class*="chat-messages"]') ||
            document.querySelector('[class*="chatContent"]') ||
            document.querySelector('[class*="content_"][class*="chat"]');

        if (target && target instanceof HTMLElement) {
            // S'assurer que l'élément est dans la zone principale (pas dans une popup)
            if (!target.closest('[class*="popout"]') && !target.closest('[class*="modal"]')) {
                if (!target.querySelector(`#${CONTAINER_ID}`)) {
                    (target as HTMLElement).style.position = "relative";
                    target.prepend(container);
                }
                return true;
            }
        }
        return false;
    };

    if (!tryInject()) {
        const observer = new MutationObserver((_, obs) => {
            if (tryInject()) obs.disconnect();
        });
        injectObserver = observer;
        observer.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => observer.disconnect(), 3000);
    }
}

// ── Context menu actions ───────────────────────────────────────────────────────

async function setWallpaperFromFile(channelId: string) {
    const file = await pickFileRaw();
    if (!file) return;

    if (getSyncTarget(channelId)) {
        showToast("Uploading wallpaper to Imgur for sync...", Toasts.Type.MESSAGE);
        const imgurUrl = await uploadToImgur(file);

        if (imgurUrl) {
            saveWallpaper(channelId, imgurUrl, false);
            showToast("Wallpaper uploaded and synced!", Toasts.Type.SUCCESS);
            return;
        }
        showToast("Imgur upload failed. Wallpaper applied locally only.", Toasts.Type.FAILURE);
    } else {
        showToast("Wallpaper applied!", Toasts.Type.SUCCESS);
    }

    await DataStore.set(fileKey(channelId), file);
    saveWallpaper(channelId, LOCAL_FILE, true);
}

function setWallpaperFromUrl(channelId: string) {
    openModal(props => (
        <WallpaperUrlModal
            modalProps={props}
            onApply={url => {
                saveWallpaper(channelId, url, false);
                showToast(getSyncTarget(channelId) && isSyncableUrl(url) ? "Wallpaper applied and synced!" : "Wallpaper applied!", Toasts.Type.SUCCESS);
            }}
        />
    ));
}

function removeWallpaper(channelId: string) {
    saveWallpaper(channelId, "");
    showToast("Wallpaper deleted", Toasts.Type.SUCCESS);
}

// ── Context Menu Patches ───────────────────────────────────────────────────────

function WallpaperIcon() {
    return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
            <path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm0 2v8.5l4-3 3 2.5 4-4 5 4V6H4zm0 12h16v-1.2l-5-4-3.8 3.8L8 14.5l-4 3V18zm5-8a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z" />
        </svg>
    );
}

function buildWallpaperMenu(channelId: string): React.ReactElement {
    const has = hasWallpaper(channelId);
    const isSynced = getSyncTarget(channelId) != null;

    return (
        <Menu.MenuItem
            id="channel-wallpaper"
            label="Wallpaper"
            icon={WallpaperIcon}
        >
            <Menu.MenuItem
                id="wallpaper-from-file"
                label="📁 From a file..."
                action={() => setWallpaperFromFile(channelId)}
            />
            <Menu.MenuItem
                id="wallpaper-from-url"
                label="🔗 From a URL..."
                action={() => setWallpaperFromUrl(channelId)}
            />
            {has && (
                <>
                    <Menu.MenuSeparator />
                    <Menu.MenuItem
                        id="wallpaper-remove"
                        label={isSynced ? "🗑️ Delete for both" : "🗑️ Delete wallpaper"}
                        color="danger"
                        action={() => removeWallpaper(channelId)}
                    />
                </>
            )}
        </Menu.MenuItem>
    );
}

// ── VPS Sync logic ─────────────────────────────────────────────────────────────

let vpsSocket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
function initVPSSync() {
    if (!settings.store.vpsUrl) return;
    try {
        vpsSocket = new WebSocket(settings.store.vpsUrl);
        vpsSocket.onmessage = (e) => {
            try {
                const data = JSON.parse(e.data);
                if (data.type === "UPDATE" && data.channelId) {
                    saveLocalWallpaperOnly(data.channelId, data.url);
                }
            } catch { }
        };
        vpsSocket.onopen = () => {
            const channelId = SelectedChannelStore.getChannelId();
            if (channelId) vpsSocket?.send(JSON.stringify({ type: "JOIN", channelId, password: settings.store.vpsPassword }));
        };
        vpsSocket.onclose = () => { reconnectTimer = setTimeout(initVPSSync, 5000); };
    } catch (err) {
        console.error("[ChannelWallpaper] VPS Connection failed:", err);
    }
}

// Clic droit sur un user → trouve le DM channel avec cet user spécifique
const userContextMenuPatch: NavContextMenuPatchCallback = (children, { user }: any) => {
    if (!user?.id) return;
    // Résoudre le channel DM avec cet user (pas le channel courant !)
    const channelId = (ChannelStore as any).getDMFromUserId?.(user.id);
    if (!channelId) return;

    require("../../utils/moggcordContextMenu").addCategorizedUserContextItem(
        children,
        "Customization",
        buildWallpaperMenu(channelId)
    );
};

// Clic droit sur un channel
const channelContextMenuPatch: NavContextMenuPatchCallback = (children, { channel }: any) => {
    if (!channel?.id) return;
    children.push(
        buildWallpaperMenu(channel.id)
    );
};

// ── Plugin ─────────────────────────────────────────────────────────────────────

export default definePlugin({
    name: "ChannelWallpaper",
    authors: [Devs.rushii, Devs.Nickyux],
    enabledByDefault: true,
    description: "Allows for custom backgrounds for every individual channel.",
    settings,

    contextMenus: {
        "user-context": userContextMenuPatch,
        "channel-context": channelContextMenuPatch,
        "gdm-context": channelContextMenuPatch,
    },

    flux: {
        CHANNEL_SELECT({ channelId }: { channelId: string; }) {
            if (channelId) {
                setTimeout(() => applyWallpaper(channelId), 100);
                if (vpsSocket?.readyState === WebSocket.OPEN) {
                    vpsSocket.send(JSON.stringify({ type: "JOIN", channelId, password: settings.store.vpsPassword }));
                }
            } else {
                removeWallpaperElements();
            }
        },
        MESSAGE_CREATE({ channelId, message }: { channelId: string; message: any; }) {
            takeSyncMessage(channelId, message);
        },
        LOAD_MESSAGES_SUCCESS({ channelId, messages }: { channelId: string; messages: any[]; }) {
            const changed = messages.filter(message => takeSyncMessage(channelId, message));
            if (changed.length) {
                setTimeout(() => applyWallpaper(channelId), 100);
            }
        }
    },

    start() {
        if (settings.store.vpsUrl) initVPSSync();
        const cid = SelectedChannelStore.getChannelId();
        if (cid) {
            setTimeout(() => applyWallpaper(cid), 500);
        }
    },

    stop() {
        removeWallpaperElements();
        clearTimeout(reconnectTimer);
        if (vpsSocket) vpsSocket.onclose = null;
        vpsSocket?.close();
    }
});

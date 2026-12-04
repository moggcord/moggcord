/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import type { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { addHeaderBarButton, removeHeaderBarButton } from "@api/HeaderBar";
import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { Logger } from "@utils/Logger";
import { classes } from "@utils/misc";
import { ModalCloseButton, ModalContent, ModalHeader, ModalProps, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import type { Channel, MessageJSON } from "@vencord/discord-types";
import { ChannelType } from "@vencord/discord-types/enums";
import {
    ChannelStore,
    Menu,
    PermissionsBits,
    PermissionStore,
    RestAPI,
    SelectedChannelStore,
    useEffect,
    useMemo,
    useState,
    useStateFromStores
} from "@webpack/common";

const logger = new Logger("ChannelStats");
const cl = classNameFactory("mc-channel-stats-");
const CACHE_DURATION = 5 * 60_000;
const HEADER_BUTTON_ID = "moggcord-channel-stats";
const searchableChannelTypes = new Set<ChannelType>([
    ChannelType.GUILD_TEXT,
    ChannelType.DM,
    ChannelType.GUILD_VOICE,
    ChannelType.GROUP_DM,
    ChannelType.GUILD_ANNOUNCEMENT,
    ChannelType.ANNOUNCEMENT_THREAD,
    ChannelType.PUBLIC_THREAD,
    ChannelType.PRIVATE_THREAD,
    ChannelType.GUILD_STAGE_VOICE,
    ChannelType.GUILD_FORUM,
    ChannelType.GUILD_MEDIA
]);

interface ChannelStatsResult {
    fetchedAt: number;
    images: number;
    messages: number;
    videos: number;
}

interface CachedStats {
    expiresAt: number;
    value: ChannelStatsResult;
}

interface SearchResponseBody {
    doing_deep_historical_index?: boolean;
    message?: string;
    retry_after?: number;
    retryAfter?: number;
    total_results?: number;
    totalResults?: number;
}

interface SearchResponse {
    body?: SearchResponseBody;
}

interface MessageMutationEvent {
    channel_id?: string;
    channelId?: string;
    message?: Partial<Pick<MessageJSON, "channel_id">> & { channelId?: string; };
}

interface ChannelContextProps {
    channel?: Channel;
}

interface CategoryStatsModalProps {
    category: Channel;
    modalProps: ModalProps;
}

type LoadState =
    | { status: "idle" | "loading"; }
    | { error: string; status: "error"; }
    | { stats: ChannelStatsResult; status: "ready"; };

type CategoryRow =
    | { channel: Channel; status: "loading"; }
    | { channel: Channel; error: string; status: "error"; }
    | { channel: Channel; stats: ChannelStatsResult; status: "ready"; };

const statsCache = new Map<string, CachedStats>();
const pendingStats = new Map<string, Promise<ChannelStatsResult>>();
const refreshListeners = new Set<(channelId: string) => void>();
const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

function formatCount(value: number): string {
    return new Intl.NumberFormat(undefined, {
        maximumFractionDigits: 1,
        notation: value >= 10_000 ? "compact" : "standard"
    }).format(value);
}

function formatExactCount(value: number): string {
    return new Intl.NumberFormat().format(value);
}

function getErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (typeof error === "object" && error !== null && "message" in error) {
        const { message } = error as { message?: unknown; };
        if (message != null) return String(message);
    }
    return String(error || "Unbekannter Fehler");
}

function isSearchableChannel(channel: Channel | null | undefined): channel is Channel {
    return Boolean(
        channel
        && searchableChannelTypes.has(channel.type)
        && (
            !channel.guild_id
            || (
                PermissionStore.can(PermissionsBits.VIEW_CHANNEL, channel)
                && PermissionStore.can(PermissionsBits.READ_MESSAGE_HISTORY, channel)
            )
        )
    );
}

function getSearchRequest(channel: Channel, has?: "image" | "video") {
    const query: Record<string, string | boolean> = { include_nsfw: true };
    if (channel.guild_id) query.channel_id = channel.id;
    if (has) query.has = has;

    return {
        query,
        retries: 2,
        url: channel.guild_id
            ? `/guilds/${channel.guild_id}/messages/search`
            : `/channels/${channel.id}/messages/search`
    };
}

function delay(milliseconds: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function searchTotal(channel: Channel, has?: "image" | "video"): Promise<number> {
    for (let attempt = 0; attempt < 4; attempt++) {
        const response = await RestAPI.get(getSearchRequest(channel, has)) as SearchResponse;
        const body = response?.body;
        const total = Number(body?.total_results ?? body?.totalResults);
        if (Number.isFinite(total) && total >= 0) return total;

        const retryAfter = Number(body?.retry_after ?? body?.retryAfter);
        if (attempt < 3 && (body?.doing_deep_historical_index || Number.isFinite(retryAfter))) {
            await delay(Math.min(Math.max((retryAfter || 1) * 1000, 500), 5000));
            continue;
        }

        throw new Error(body?.message || "Discord hat keine Statistik für diesen Kanal geliefert.");
    }

    throw new Error("Die Discord-Suche ist noch nicht fertig indexiert.");
}

async function fetchChannelStats(channel: Channel): Promise<ChannelStatsResult> {
    const [messages, images, videos] = await Promise.all([
        searchTotal(channel),
        searchTotal(channel, "image"),
        searchTotal(channel, "video")
    ]);

    return { fetchedAt: Date.now(), images, messages, videos };
}

function getChannelStats(channel: Channel, force = false): Promise<ChannelStatsResult> {
    const cached = statsCache.get(channel.id);
    if (!force && cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);

    const pending = pendingStats.get(channel.id);
    if (pending) return pending;

    const task = fetchChannelStats(channel).then(value => {
        statsCache.set(channel.id, { expiresAt: Date.now() + CACHE_DURATION, value });
        return value;
    }).finally(() => pendingStats.delete(channel.id));

    pendingStats.set(channel.id, task);
    return task;
}

function queueChannelRefresh(channelIdValue: unknown): void {
    const channelId = String(channelIdValue || "");
    if (!channelId) return;

    statsCache.delete(channelId);
    const previous = refreshTimers.get(channelId);
    if (previous) clearTimeout(previous);
    refreshTimers.set(channelId, setTimeout(() => {
        refreshTimers.delete(channelId);
        refreshListeners.forEach(listener => listener(channelId));
    }, 2000));
}

function getEventChannelId(event: MessageMutationEvent): string | undefined {
    return event.message?.channel_id
        || event.message?.channelId
        || event.channelId
        || event.channel_id;
}

function MessageIcon() {
    return (
        <svg aria-hidden="true" viewBox="0 0 24 24">
            <path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm2 5v2h12V9H6Zm0 4v2h8v-2H6Z" />
        </svg>
    );
}

function ImageIcon() {
    return (
        <svg aria-hidden="true" viewBox="0 0 24 24">
            <path fill="currentColor" d="M4 3h16a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 2v11l4-4 3 3 2-2 7 6V5H4Zm4 5a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z" />
        </svg>
    );
}

function VideoIcon() {
    return (
        <svg aria-hidden="true" viewBox="0 0 24 24">
            <path fill="currentColor" d="M4 4h12a2 2 0 0 1 2 2v3l4-3v12l-4-3v3a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 2v12h12V6H4Z" />
        </svg>
    );
}

function ChannelStatsHeaderComponent() {
    const channel = useStateFromStores(
        [SelectedChannelStore, ChannelStore],
        () => ChannelStore.getChannel(SelectedChannelStore.getChannelId())
    );
    const [state, setState] = useState<LoadState>({ status: "idle" });
    const [refreshVersion, setRefreshVersion] = useState(0);

    useEffect(() => {
        const listener = (channelId: string) => {
            if (channelId === channel?.id) setRefreshVersion(version => version + 1);
        };
        refreshListeners.add(listener);
        return () => { refreshListeners.delete(listener); };
    }, [channel?.id]);

    useEffect(() => {
        if (!isSearchableChannel(channel)) {
            setState({ status: "idle" });
            return;
        }

        let cancelled = false;
        setState({ status: "loading" });
        void getChannelStats(channel, refreshVersion > 0).then(stats => {
            if (!cancelled) setState({ stats, status: "ready" });
        }).catch(error => {
            logger.warn(`Could not load statistics for ${channel.id}`, error);
            if (!cancelled) setState({ error: getErrorMessage(error), status: "error" });
        });
        return () => { cancelled = true; };
    }, [channel, refreshVersion]);

    if (!isSearchableChannel(channel)) return null;

    const refresh = () => {
        statsCache.delete(channel.id);
        setRefreshVersion(version => version + 1);
    };
    const tooltip = state.status === "ready"
        ? `${channel.name || "Direktnachricht"}: ${formatExactCount(state.stats.messages)} Nachrichten, ${formatExactCount(state.stats.images)} Bild-Treffer und ${formatExactCount(state.stats.videos)} Video-Treffer. Klicken zum Aktualisieren.`
        : state.status === "error"
            ? `${state.error} Klicken zum erneuten Versuchen.`
            : "Kanalstatistik wird geladen …";

    return (
        <button
            aria-label={tooltip}
            className={classes(cl("pill"), cl(`pill-${state.status}`))}
            onClick={refresh}
            title={tooltip}
            type="button"
        >
            {state.status === "ready" ? (
                <>
                    <span><MessageIcon />{formatCount(state.stats.messages)}</span>
                    <span><ImageIcon />{formatCount(state.stats.images)}</span>
                    <span><VideoIcon />{formatCount(state.stats.videos)}</span>
                </>
            ) : state.status === "error" ? (
                <span className={cl("error")}>Statistik nicht verfügbar</span>
            ) : (
                <span><i className={cl("spinner")} />Zähle …</span>
            )}
        </button>
    );
}

const ChannelStatsHeader = ErrorBoundary.wrap(ChannelStatsHeaderComponent, {
    displayName: "ChannelStatsHeader",
    noop: true
});

function getCategoryChannels(category: Channel): Channel[] {
    if (!category.guild_id) return [];

    return Object.values(ChannelStore.getMutableGuildChannelsForGuild(category.guild_id))
        .filter(channel => channel.parent_id === category.id && isSearchableChannel(channel))
        .sort((first, second) => first.position - second.position || first.name.localeCompare(second.name));
}

function sumReadyRows(rows: CategoryRow[]): ChannelStatsResult {
    return rows.reduce<ChannelStatsResult>((total, row) => {
        if (row.status !== "ready") return total;
        total.images += row.stats.images;
        total.messages += row.stats.messages;
        total.videos += row.stats.videos;
        total.fetchedAt = Math.max(total.fetchedAt, row.stats.fetchedAt);
        return total;
    }, { fetchedAt: 0, images: 0, messages: 0, videos: 0 });
}

function CategoryStatsModalComponent({ category, modalProps }: CategoryStatsModalProps) {
    const channels = useMemo(() => getCategoryChannels(category), [category]);
    const [rows, setRows] = useState<CategoryRow[]>(() => channels.map(channel => ({ channel, status: "loading" })));
    const [scanVersion, setScanVersion] = useState(0);

    useEffect(() => {
        let cancelled = false;
        setRows(channels.map(channel => ({ channel, status: "loading" })));

        void (async () => {
            let nextIndex = 0;
            const worker = async () => {
                while (!cancelled && nextIndex < channels.length) {
                    const index = nextIndex++;
                    const channel = channels[index];
                    try {
                        const stats = await getChannelStats(channel, scanVersion > 0);
                        if (!cancelled) {
                            setRows(current => current.map((row, rowIndex) => rowIndex === index
                                ? { channel, stats, status: "ready" }
                                : row));
                        }
                    } catch (error) {
                        logger.warn(`Could not load category statistics for ${channel.id}`, error);
                        if (!cancelled) {
                            setRows(current => current.map((row, rowIndex) => rowIndex === index
                                ? { channel, error: getErrorMessage(error), status: "error" }
                                : row));
                        }
                    }
                }
            };

            await Promise.all(Array.from({ length: Math.min(2, channels.length) }, worker));
        })();

        return () => { cancelled = true; };
    }, [channels, scanVersion]);

    const total = sumReadyRows(rows);
    const loadingCount = rows.filter(row => row.status === "loading").length;
    const readyCount = rows.filter(row => row.status === "ready").length;
    const errorCount = rows.filter(row => row.status === "error").length;

    return (
        <ModalRoot {...modalProps} size={ModalSize.LARGE} className={cl("root")} aria-label={`Kategorie: ${category.name}`}>
            <ModalHeader className={cl("header")}>
                <h2>Kategorie: {category.name}</h2>
                <ModalCloseButton onClick={modalProps.onClose} />
            </ModalHeader>
            <ModalContent className={cl("modal")}>
                <div className={cl("summary")}>
                    <div><strong>{formatExactCount(total.messages)}</strong><span>Nachrichten</span></div>
                    <div><strong>{formatExactCount(total.images)}</strong><span>Bild-Treffer</span></div>
                    <div><strong>{formatExactCount(total.videos)}</strong><span>Video-Treffer</span></div>
                    <div><strong>{formatExactCount(total.images + total.videos)}</strong><span>Medien gesamt</span></div>
                </div>

                <div className={cl("toolbar")}>
                    <span>{loadingCount ? `${readyCount}/${channels.length} Kanäle ausgewertet …` : `${readyCount} Kanäle ausgewertet`}</span>
                    <button onClick={() => setScanVersion(version => version + 1)} type="button">Neu zählen</button>
                </div>

                <div aria-label={`Statistik für ${category.name}`} className={cl("table")} role="table">
                    <div className={cl("table-head")} role="row">
                        <span>Kanal</span><span>Nachrichten</span><span>Bilder</span><span>Videos</span><span>Medien</span>
                    </div>
                    {rows.map(row => (
                        <div className={classes(cl("table-row"), cl(`table-row-${row.status}`))} key={row.channel.id} role="row">
                            <span className={cl("channel-name")}># {row.channel.name}</span>
                            {row.status === "ready" ? (
                                <>
                                    <span>{formatExactCount(row.stats.messages)}</span>
                                    <span>{formatExactCount(row.stats.images)}</span>
                                    <span>{formatExactCount(row.stats.videos)}</span>
                                    <span>{formatExactCount(row.stats.images + row.stats.videos)}</span>
                                </>
                            ) : row.status === "error" ? (
                                <span className={cl("row-message")} title={row.error}>Nicht verfügbar</span>
                            ) : (
                                <span className={cl("row-message")}>Wird gezählt …</span>
                            )}
                        </div>
                    ))}
                    {channels.length > 0 && (
                        <div
                            className={classes(cl("table-row"), cl("table-total"))}
                            role="row"
                            title={errorCount ? `${errorCount} Kanal/Kanäle konnten nicht ausgewertet werden.` : undefined}
                        >
                            <span className={cl("channel-name")}>
                                Insgesamt{loadingCount ? " (wird aktualisiert …)" : ""}
                            </span>
                            <span>{formatExactCount(total.messages)}</span>
                            <span>{formatExactCount(total.images)}</span>
                            <span>{formatExactCount(total.videos)}</span>
                            <span>{formatExactCount(total.images + total.videos)}</span>
                        </div>
                    )}
                    {!channels.length && <div className={cl("empty")}>Diese Kategorie enthält keine auswertbaren Kanäle.</div>}
                </div>

                <p className={cl("note")}>
                    Bilder und Videos sind Discord-Suchtreffer. Mehrere Dateien desselben Typs in einer Nachricht zählen als ein Treffer.
                </p>
            </ModalContent>
        </ModalRoot>
    );
}

const CategoryStatsModal = ErrorBoundary.wrap(CategoryStatsModalComponent, {
    displayName: "CategoryStatsModal",
    message: "Die Kategorie-Statistik konnte nicht angezeigt werden."
});

function openCategoryStats(category: Channel): void {
    openModal(modalProps => <CategoryStatsModal category={category} modalProps={modalProps} />);
}

const patchCategoryContextMenu: NavContextMenuPatchCallback = (children, { channel }: ChannelContextProps) => {
    if (channel?.type !== ChannelType.GUILD_CATEGORY) return;

    children.push(
        <Menu.MenuGroup>
            <Menu.MenuItem
                action={() => openCategoryStats(channel)}
                id="moggcord-channel-stats-category"
                label="Kategorie-Statistik anzeigen"
            />
        </Menu.MenuGroup>
    );
};

export default definePlugin({
    name: "ChannelStats",
    description: "Shows message and media statistics for channels and complete categories.",
    authors: [{ name: "Moggcord", id: 0n }],
    dependencies: ["HeaderBarAPI"],
    enabledByDefault: true,
    contextMenus: {
        "channel-context": patchCategoryContextMenu
    },

    start() {
        addHeaderBarButton(HEADER_BUTTON_ID, () => <ChannelStatsHeader />, 5);
    },

    stop() {
        removeHeaderBarButton(HEADER_BUTTON_ID);
        statsCache.clear();
        pendingStats.clear();
        refreshListeners.clear();
        refreshTimers.forEach(clearTimeout);
        refreshTimers.clear();
    },

    flux: {
        MESSAGE_CREATE(event: MessageMutationEvent) {
            queueChannelRefresh(getEventChannelId(event));
        },
        MESSAGE_DELETE(event: MessageMutationEvent) {
            queueChannelRefresh(getEventChannelId(event));
        },
        MESSAGE_DELETE_BULK(event: MessageMutationEvent) {
            queueChannelRefresh(getEventChannelId(event));
        },
        MESSAGE_UPDATE(event: MessageMutationEvent) {
            queueChannelRefresh(getEventChannelId(event));
        }
    }
});

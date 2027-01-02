/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { HeadphonesIcon, Microphone } from "@components/Icons";
import { SpotifyStore, type Track } from "@plugins/musicControls/spotify/SpotifyStore";
import { classNameFactory } from "@utils/css";
import { t } from "@utils/i18n";
import { useFixedTimer } from "@utils/react";
import { formatDurationMs } from "@utils/text";
import definePlugin, { OptionType } from "@utils/types";
import type { Message, Stream } from "@vencord/discord-types";
import { ApplicationStreamingStore, ChannelActions, ChannelStore, Clickable, createRoot, FluxDispatcher, GuildMemberStore, IconUtils, MediaEngineStore, MessageStore, StreamerModeStore, useEffect, useLayoutEffect, useRef, UserGuildSettingsStore, UserStore, useState, useStateFromStores, VoiceActions, VoiceStateStore } from "@webpack/common";
import type { MouseEvent, PointerEvent, ReactNode, SVGProps } from "react";
import type { Root } from "react-dom/client";

interface ControlButtonProps {
    active?: boolean;
    children: ReactNode;
    compact?: boolean;
    danger?: boolean;
    label: string;
    onClick(): void;
}

interface IconProps extends SVGProps<SVGSVGElement> {
    size?: string;
}

interface IslandNotification {
    avatarUrl: string;
    body: string;
    id: string;
    title: string;
}

interface MessageWithMentions extends Omit<Message, "mentionEveryone" | "mentionRoles" | "mentions"> {
    mention_everyone: boolean;
    mention_roles: string[];
    mentions: Array<string | { id: string; }>;
}

interface IslandPosition {
    x: number;
    y: number;
}

interface SwipeStart {
    dragging: boolean;
    position: IslandPosition | null;
    pointerId: number;
    startedAt: number;
    x: number;
    y: number;
}

const IslandType = {
    ScreenShare: "screen-share",
    Spotify: "spotify",
    Voice: "voice"
} as const;

type IslandType = typeof IslandType[keyof typeof IslandType];

const cl = classNameFactory("vc-dynamic-island-");
const NOTIFICATION_DURATION = 5000;
const SPOTIFY_IDLE_DURATION = 60_000;
const SWIPE_MIN_DISTANCE = 48;
const SWIPE_MIN_DURATION = 120;
const DRAG_HOLD_DURATION = 350;
const DRAG_MIN_DISTANCE = 6;
let currentNotification: IslandNotification | null = null;
let notificationTimer: ReturnType<typeof setTimeout> | undefined;
let host: HTMLDivElement | null = null;
let root: Root | null = null;
const notificationListeners = new Set<() => void>();

const settings = definePluginSettings({
    islandColor: {
        description: "Choose the Dynamic Island color.",
        type: OptionType.SELECT,
        options: [
            { label: "Transparent", value: "transparent" },
            { label: "Discord theme", value: "theme", default: true },
            { label: "AMOLED", value: "amoled" },
            { label: "White", value: "white" },
            { label: "Light blue", value: "blue" },
            { label: "Pink", value: "pink" }
        ]
    },
    keepIslandVisible: {
        description: "Keep the Dynamic Island visible when no activity is active.",
        type: OptionType.BOOLEAN,
        default: false
    },
    enableDrag: {
        description: "Hold the Island briefly, then drag to move it. Quick swipes still switch activities.",
        type: OptionType.BOOLEAN,
        default: true
    },
    resetPosition: {
        type: OptionType.COMPONENT,
        component: ResetPosition,
        default: null
    },
    showSpotifyIsland: {
        description: "Show Spotify activity in the Dynamic Island.",
        type: OptionType.BOOLEAN,
        default: true
    },
    showVoiceIsland: {
        description: "Show Discord call controls in the Dynamic Island.",
        type: OptionType.BOOLEAN,
        default: true
    },
    showScreenShareIsland: {
        description: "Show screen sharing status, timer, and quick stop controls in the Dynamic Island.",
        type: OptionType.BOOLEAN,
        default: true
    },
    morphNotifications: {
        description: "Temporarily morph the Dynamic Island for direct messages and mentions.",
        type: OptionType.BOOLEAN,
        default: false
    }
}).withPrivateSettings<{ position?: IslandPosition; }>();
const SETTINGS_KEYS = ["enableDrag", "position", "islandColor", "keepIslandVisible", "showSpotifyIsland", "showVoiceIsland", "showScreenShareIsland", "morphNotifications"] satisfies Array<keyof typeof settings.store>;

function ResetPosition() {
    return <Button onClick={() => { settings.store.position = undefined; }}>{t("Reset position")}</Button>;
}

function setIslandNotification(notification: IslandNotification | null) {
    clearTimeout(notificationTimer);
    currentNotification = notification;
    if (notification) notificationTimer = setTimeout(() => setIslandNotification(null), NOTIFICATION_DURATION);
    notificationListeners.forEach(listener => listener());
}

function Glyph({ path, size: _, ...props }: IconProps & { path: string; }) {
    return (
        <svg {...props} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d={path} />
        </svg>
    );
}

function IslandIcon(props: IconProps) {
    return <Glyph {...props} path="M12 3a9 9 0 1 0 9 9h-3a6 6 0 1 1-6-6V3Zm2 0v10.2a3 3 0 1 0 2 2.8V8h5V3h-7Z" />;
}

function ScreenShareIcon(props: IconProps) {
    return <Glyph {...props} path="M3 4h18a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-7v2h3v2H7v-2h3v-2H3a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm0 2v11h18V6H3Zm8 2 5 3.5-5 3.5V8Z" />;
}

function getStreamKey(stream: Stream) {
    return stream.streamType === "guild"
        ? `guild:${stream.guildId}:${stream.channelId}:${stream.ownerId}`
        : `call:${stream.channelId}:${stream.ownerId}`;
}

function stopScreenShare(stream: Stream) {
    FluxDispatcher.dispatch({
        type: "STREAM_STOP",
        streamKey: getStreamKey(stream),
        appContext: "APP"
    });
}

function ControlButton({ active, children, compact, danger, label, onClick }: ControlButtonProps) {
    return (
        <Button
            aria-label={label}
            title={label}
            className={cl("control", { "control-active": active, "control-compact": compact, "control-danger": danger })}
            size="iconOnly"
            variant="none"
            onClick={(event: MouseEvent<HTMLButtonElement>) => {
                event.stopPropagation();
                onClick();
            }}
            onPointerDown={event => event.stopPropagation()}
        >
            {children}
        </Button>
    );
}

function ScreenShareTimer({ startedAt }: { startedAt: number; }) {
    const elapsed = Date.now() - startedAt;
    const time = useFixedTimer({ initialTime: startedAt });
    return <>{formatDurationMs(time > 0 ? time : elapsed)}</>;
}

function VoiceIcon({ children, slashed }: { children: ReactNode; slashed: boolean; }) {
    return (
        <span className={cl("voice-icon", { "voice-icon-slashed": slashed })}>
            {children}
            <span className={cl("slash")} />
        </span>
    );
}

interface SpotifySectionProps {
    track: Track;
    isPlaying: boolean;
}

function SpotifySection({ track, isPlaying }: SpotifySectionProps) {
    return (
        <section className={cl("section")} aria-label={t("Spotify controls")}>
            <div className={cl("section-info")}>
                <img className={cl("cover")} src={track.album.image?.url} alt="" draggable={false} />
                <div className={cl("copy")}>
                    <strong>{track.name}</strong>
                    <span>{track.artists.map(artist => artist.name).join(", ")}</span>
                </div>
            </div>
            <div className={cl("controls")}>
                <ControlButton label={t("Previous track")} onClick={() => SpotifyStore.prev()}>
                    <Glyph path="M6 5h2v14H6V5Zm3 7 9-7v14l-9-7Z" />
                </ControlButton>
                <ControlButton label={isPlaying ? t("Pause") : t("Play")} active={isPlaying} onClick={() => SpotifyStore.setPlaying(!isPlaying)}>
                    <Glyph path={isPlaying ? "M6 5h4v14H6V5Zm8 0h4v14h-4V5Z" : "M8 5v14l11-7L8 5Z"} />
                </ControlButton>
                <ControlButton label={t("Next track")} onClick={() => SpotifyStore.next()}>
                    <Glyph path="M16 5h2v14h-2V5ZM6 5l9 7-9 7V5Z" />
                </ControlButton>
            </div>
        </section>
    );
}

function VoiceSection({ channelId }: { channelId: string; }) {
    const channel = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(channelId), [channelId]);
    const participantCount = useStateFromStores(
        [VoiceStateStore],
        () => Object.keys(VoiceStateStore.getVoiceStatesForChannel(channelId)).length,
        [channelId]
    );
    const isMuted = useStateFromStores([MediaEngineStore], () => MediaEngineStore.isSelfMute());
    const isDeafened = useStateFromStores([MediaEngineStore], () => MediaEngineStore.isSelfDeaf());

    return (
        <section className={cl("section")} aria-label={t("Discord call controls")}>
            <div className={cl("section-info")}>
                <div className={cl("call-indicator")}><span /></div>
                <div className={cl("copy")}>
                    <strong>{channel.name || "Discord call"}</strong>
                    <span>{participantCount === 1 ? t("1 person") : t("{count} people", { count: participantCount })}</span>
                </div>
            </div>
            <div className={cl("controls")}>
                <ControlButton label={isMuted ? t("Unmute") : t("Mute")} danger={isMuted} onClick={() => VoiceActions.toggleSelfMute()}>
                    <VoiceIcon slashed={isMuted}><Microphone /></VoiceIcon>
                </ControlButton>
                <ControlButton label={isDeafened ? t("Undeafen") : t("Deafen")} danger={isDeafened} onClick={() => VoiceActions.toggleSelfDeaf()}>
                    <VoiceIcon slashed={isDeafened}><HeadphonesIcon /></VoiceIcon>
                </ControlButton>
                <ControlButton label={t("Disconnect")} danger onClick={() => ChannelActions.selectVoiceChannel(null)}>
                    <Glyph path="M5.5 12.5c4.3-2.2 8.7-2.2 13 0l-2 4-3-1v-2.1a9.8 9.8 0 0 0-3 0v2.1l-3 1-2-4ZM4 7.5A2.5 2.5 0 1 0 4 2.5a2.5 2.5 0 0 0 0 5Zm16 0a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />
                </ControlButton>
            </div>
        </section>
    );
}

function ScreenShareSection({ startedAt, stream }: { startedAt: number; stream: Stream; }) {
    const channel = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(stream.channelId), [stream.channelId]);
    const viewerCount = useStateFromStores([ApplicationStreamingStore], () => ApplicationStreamingStore.getViewerIds(stream).length, [stream]);

    return (
        <section className={cl("section", "screen-section")} aria-label={t("Screen sharing controls")}>
            <div className={cl("section-info")}>
                <div className={cl("stream-indicator")}><ScreenShareIcon /></div>
                <div className={cl("copy")}>
                    <strong>{channel.name || "Screen sharing"}</strong>
                    <span><ScreenShareTimer startedAt={startedAt} /> · {viewerCount === 1 ? t("1 viewer") : t("{count} viewers", { count: viewerCount })}</span>
                </div>
            </div>
            <div className={cl("controls")}>
                <ControlButton label={t("Stop sharing")} danger onClick={() => stopScreenShare(stream)}>
                    <Glyph path="M7 7h10v10H7V7Z" />
                </ControlButton>
            </div>
        </section>
    );
}

function DynamicIsland() {
    const [expanded, setExpanded] = useState(false);
    const [notification, setNotification] = useState(currentNotification);
    const [primaryIsland, setPrimaryIsland] = useState<IslandType>(IslandType.ScreenShare);
    const [spotifyIdle, setSpotifyIdle] = useState(false);
    const [streamStartedAt, setStreamStartedAt] = useState(Date.now());
    const [dragPosition, setDragPosition] = useState<IslandPosition | null>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    const islandRef = useRef<HTMLDivElement>(null);
    const swipeStartRef = useRef<SwipeStart | null>(null);
    const suppressClickRef = useRef(false);
    const { enableDrag, position, islandColor, keepIslandVisible, morphNotifications, showScreenShareIsland, showSpotifyIsland, showVoiceIsland } = settings.use(SETTINGS_KEYS);
    const spotifyTrack = useStateFromStores([SpotifyStore], () => showSpotifyIsland && SpotifyStore.device?.is_active ? SpotifyStore.track : null, [showSpotifyIsland]);
    const isPlaying = useStateFromStores([SpotifyStore], () => showSpotifyIsland && SpotifyStore.isPlaying, [showSpotifyIsland]);
    const spotifyTrackId = spotifyTrack?.id;
    const track = spotifyIdle ? null : spotifyTrack;
    const stream = useStateFromStores([ApplicationStreamingStore], () => showScreenShareIsland ? ApplicationStreamingStore.getCurrentUserActiveStream() : null, [showScreenShareIsland]);
    const channelId = useStateFromStores([VoiceStateStore, UserStore], () => showVoiceIsland ? VoiceStateStore.getVoiceStateForUser(UserStore.getCurrentUser().id)?.channelId : undefined, [showVoiceIsland]);
    const streamKey = stream ? getStreamKey(stream) : null;
    const activeIslands: IslandType[] = [];
    if (stream) activeIslands.push(IslandType.ScreenShare);
    if (track) activeIslands.push(IslandType.Spotify);
    if (channelId) activeIslands.push(IslandType.Voice);
    const primary = activeIslands.includes(primaryIsland) ? primaryIsland : activeIslands[0];
    const primaryStream = primary === IslandType.ScreenShare ? stream : null;
    const primaryTrack = primary === IslandType.Spotify ? track : null;
    const primaryPlaying = primaryTrack != null && isPlaying;
    const primaryCover = primaryTrack?.album.image?.url;
    const primaryChannelId = primary === IslandType.Voice ? channelId : undefined;
    const idle = !track && !channelId && !stream;
    const visible = !idle || notification != null || keepIslandVisible;
    const currentPosition = dragPosition ?? position;
    const measurePosition = visible && currentPosition != null;

    useLayoutEffect(() => {
        const island = islandRef.current;
        if (!measurePosition || !island) return;

        const measure = () => {
            const { offsetWidth: width, offsetHeight: height } = island;
            setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(island);
        return () => observer.disconnect();
    }, [measurePosition]);

    useEffect(() => {
        swipeStartRef.current = null;
        setDragPosition(null);
    }, [enableDrag, visible]);

    useEffect(() => {
        if (streamKey) setStreamStartedAt(Date.now());
    }, [streamKey]);

    useEffect(() => {
        setSpotifyIdle(false);
        if (!spotifyTrackId || isPlaying) return;

        const timeoutId = window.setTimeout(() => setSpotifyIdle(true), SPOTIFY_IDLE_DURATION);
        return () => clearTimeout(timeoutId);
    }, [isPlaying, spotifyTrackId]);

    useEffect(() => {
        const updateNotification = () => setNotification(currentNotification);
        notificationListeners.add(updateNotification);
        updateNotification();
        return () => { notificationListeners.delete(updateNotification); };
    }, []);

    useEffect(() => {
        if (!morphNotifications) {
            setIslandNotification(null);
            return;
        }

        const handleMessage = ({ message }: { message: MessageWithMentions; }) => {
            const me = UserStore.getCurrentUser();
            if (!me || message.author.id === me.id) return;

            const channel = ChannelStore.getChannel(message.channel_id);
            const storedMessage = MessageStore.getMessage(message.channel_id, message.id);
            if (!channel || storedMessage?.blocked || StreamerModeStore.enabled || UserGuildSettingsStore.isChannelMuted(channel.guild_id, channel.id)) return;

            const guildId = channel.guild_id;
            if (guildId && !storedMessage?.mentioned
                && !message.mentions.some(mention => (typeof mention === "string" ? mention : mention.id) === me.id)
                && !(message.mention_everyone && !UserGuildSettingsStore.isSuppressEveryoneEnabled(guildId))) {
                if (!message.mention_roles.length || UserGuildSettingsStore.isSuppressRolesEnabled(guildId)) return;
                const roles = GuildMemberStore.getMember(guildId, me.id)?.roles;
                if (!roles || !message.mention_roles.some(roleId => roles.includes(roleId))) return;
            }

            const author = UserStore.getUser(message.author.id) ?? message.author;
            setIslandNotification({
                avatarUrl: IconUtils.getUserAvatarURL(author, false, 64),
                body: message.content.trim() || (message.attachments.length ? t("Sent an attachment.") : t("Sent a message.")),
                id: message.id,
                title: author.globalName ?? author.username
            });
        };

        FluxDispatcher.subscribe("MESSAGE_CREATE", handleMessage);
        return () => FluxDispatcher.unsubscribe("MESSAGE_CREATE", handleMessage);
    }, [morphNotifications]);

    useEffect(() => {
        if (idle) setExpanded(false);
    }, [idle]);

    if (!visible) return null;

    const activateSummary = () => {
        if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
        }

        setIslandNotification(null);
        setExpanded(value => !value);
    };

    const cyclePrimary = (direction: 1 | -1) => {
        if (activeIslands.length < 2 || !primary) return;

        const currentIndex = activeIslands.indexOf(primary);
        const nextIndex = (currentIndex + direction + activeIslands.length) % activeIslands.length;
        setPrimaryIsland(activeIslands[nextIndex]);
    };

    const beginSwipe = (event: PointerEvent<HTMLDivElement>) => {
        const island = islandRef.current;
        if (event.button !== 0 || !event.isPrimary || !island) return;
        swipeStartRef.current = {
            dragging: false,
            position: enableDrag ? { x: island.offsetLeft, y: island.offsetTop } : null,
            pointerId: event.pointerId,
            startedAt: Date.now(),
            x: event.clientX,
            y: event.clientY
        };
        suppressClickRef.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
    };

    const moveIsland = (event: PointerEvent<HTMLDivElement>) => {
        const start = swipeStartRef.current;
        const island = islandRef.current;
        if (!start || start.pointerId !== event.pointerId || !start.position || !island) return;

        const distanceX = event.clientX - start.x;
        const distanceY = event.clientY - start.y;
        if (!start.dragging) {
            if (Math.hypot(distanceX, distanceY) < DRAG_MIN_DISTANCE) return;
            if (Date.now() - start.startedAt < DRAG_HOLD_DURATION) {
                start.position = null;
                return;
            }
            start.dragging = true;
            suppressClickRef.current = true;
        }

        setDragPosition({
            x: Math.max(island.offsetWidth / 2 + 8, Math.min(window.innerWidth - island.offsetWidth / 2 - 8, start.position.x + distanceX)),
            y: Math.max(8, Math.min(window.innerHeight - island.offsetHeight - 8, start.position.y + distanceY))
        });
    };

    const cancelSwipe = () => {
        swipeStartRef.current = null;
        setDragPosition(null);
    };

    const finishSwipe = (event: PointerEvent<HTMLDivElement>) => {
        const start = swipeStartRef.current;
        if (!start || start.pointerId !== event.pointerId) return;
        swipeStartRef.current = null;

        if (start.dragging) {
            if (dragPosition) settings.store.position = dragPosition;
            setDragPosition(null);
            return;
        }

        const distanceX = event.clientX - start.x;
        const distanceY = event.clientY - start.y;
        if (Date.now() - start.startedAt < SWIPE_MIN_DURATION || Math.abs(distanceX) < SWIPE_MIN_DISTANCE || Math.abs(distanceX) <= Math.abs(distanceY)) return;

        suppressClickRef.current = true;
        cyclePrimary(distanceX > 0 ? 1 : -1);
    };

    return (
        <div ref={islandRef} style={currentPosition ? {
            left: `clamp(${size.width / 2 + 8}px, ${currentPosition.x}px, calc(100vw - ${size.width / 2 + 8}px))`,
            top: `clamp(8px, ${currentPosition.y}px, calc(100vh - ${size.height + 8}px))`
        } : undefined} className={cl("root", `color-${islandColor}`, {
            "root-draggable": enableDrag,
            "root-dragging": dragPosition != null,
            "root-expanded": expanded,
            "root-idle": idle,
            "root-notification": notification != null,
            "root-playing": expanded && primaryPlaying,
            "root-sharing": primary === IslandType.ScreenShare
        })}>
            <Clickable
                className={cl("summary")}
                aria-expanded={expanded}
                aria-label="Dynamic Island"
                onClick={activateSummary}
                onLostPointerCapture={cancelSwipe}
                onPointerCancel={cancelSwipe}
                onPointerDown={beginSwipe}
                onPointerMove={moveIsland}
                onPointerUp={finishSwipe}
            >
                {notification
                    ? <img key={notification.id} className={cl("notification-avatar")} src={notification.avatarUrl} alt="" draggable={false} />
                    : primaryStream
                        ? <ScreenShareIcon className={cl("summary-icon", "stream-icon")} />
                        : primaryCover
                            ? <img key={primaryCover} className={cl("summary-cover")} src={primaryCover} alt="" draggable={false} />
                            : <IslandIcon className={cl("summary-icon")} />}
                <div key={notification?.id ?? primary ?? "idle"} className={cl("summary-copy")}>
                    <strong>{notification?.title ?? (primaryStream ? t("You are sharing your screen") : primaryTrack?.name ?? (primaryChannelId ? t("Discord call") : "Dynamic Island"))}</strong>
                    <span>{notification?.body ?? (primaryStream
                        ? <>{t("Live for")} <ScreenShareTimer startedAt={streamStartedAt} /></>
                        : primaryTrack
                            ? primaryTrack.artists.map(artist => artist.name).join(", ")
                            : primaryChannelId ? t("Call controls available") : t("Ready for your activities"))}</span>
                </div>
                {!notification && expanded && primaryTrack && (
                    <span className={cl("visualizer")} aria-label={isPlaying ? t("Spotify playing") : t("Spotify paused")}>
                        <span /><span /><span />
                    </span>
                )}
                {!notification && !expanded && primaryTrack && (
                    <span className={cl("controls")}>
                        <ControlButton compact label={t("Previous track")} onClick={() => SpotifyStore.prev()}>
                            <Glyph path="M6 5h2v14H6V5Zm3 7 9-7v14l-9-7Z" />
                        </ControlButton>
                        <ControlButton compact label={primaryPlaying ? t("Pause") : t("Play")} active={primaryPlaying} onClick={() => SpotifyStore.setPlaying(!isPlaying)}>
                            <Glyph path={primaryPlaying ? "M6 5h4v14H6V5Zm8 0h4v14h-4V5Z" : "M8 5v14l11-7L8 5Z"} />
                        </ControlButton>
                        <ControlButton compact label={t("Next track")} onClick={() => SpotifyStore.next()}>
                            <Glyph path="M16 5h2v14h-2V5ZM6 5l9 7-9 7V5Z" />
                        </ControlButton>
                    </span>
                )}
                {!notification && primaryStream && (
                    <ControlButton compact label={t("Stop sharing")} danger onClick={() => stopScreenShare(primaryStream)}>
                        <Glyph path="M7 7h10v10H7V7Z" />
                    </ControlButton>
                )}
                {!notification && primaryChannelId && <span className={cl("live-dot")} aria-label={t("Call active")} />}
                {!notification && activeIslands.length > 1 && (
                    <span className={cl("pages")} aria-hidden>
                        {activeIslands.map(type => <span key={type} className={cl("page", { "page-active": type === primary })} />)}
                    </span>
                )}
            </Clickable>
            {notification && <span key={notification.id} className={cl("notification-progress")} />}
            <div className={cl("panel-shell")} aria-hidden={!expanded}>
                <div className={cl("panel-clip")}>
                    <div className={cl("panel")}>
                        {stream && <ScreenShareSection stream={stream} startedAt={streamStartedAt} />}
                        {track && <SpotifySection track={track} isPlaying={isPlaying} />}
                        {channelId && <VoiceSection channelId={channelId} />}
                        {idle && <div className={cl("empty")}>{t("Play music or join a call to see controls here.")}</div>}
                    </div>
                </div>
            </div>
        </div>
    );
}

const SafeDynamicIsland = ErrorBoundary.wrap(DynamicIsland, { noop: true });

export default definePlugin({
    name: "DynamicIsland",
    description: "Adds a small island at the top of Discord for your music on Spotify, your calls, your screen share and new messages. Hold it to move it.",
    authors: [{ name: "irritably", id: 928787166916640838n }],
    tags: ["Media", "Voice"],
    dependencies: ["MusicControls"],
    settings,

    start() {
        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
        root.render(<SafeDynamicIsland />);
    },

    stop() {
        setIslandNotification(null);
        root?.unmount();
        host?.remove();
        root = host = null;
    }
});

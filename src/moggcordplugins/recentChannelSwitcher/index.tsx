/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { StarFilled, StarOutlined, XSmallIcon } from "@components/Icons";
import { classNameFactory } from "@utils/css";
import { isTruthy } from "@utils/guards";
import { t } from "@utils/i18n";
import definePlugin, { OptionType } from "@utils/types";
import { Channel, MessageJSON, RenderModalProps } from "@vencord/discord-types";
import { ChannelRouter, ChannelStore, closeModal, GuildMemberStore, GuildStore, IconUtils, Modal, openModal, ReadStateStore, RelationshipStore, SelectedChannelStore, useEffect, useReducer, useRef, UserStore, useStateFromStores } from "@webpack/common";

const cl = classNameFactory("vc-rcs-");

const STARRED_KEY = "RecentChannelSwitcher_starred";
const RECENTS_KEY = "RecentChannelSwitcher_recents";

const settings = definePluginSettings({
    maxRecentChannels: {
        type: OptionType.SLIDER,
        description: "How many recent channels the switcher keeps",
        markers: [5, 10, 25, 50, 100],
        stickToMarkers: true,
        default: 25
    },
    starredFirst: {
        type: OptionType.BOOLEAN,
        description: "Show starred channels above recent channels",
        default: true
    },
    persistRecents: {
        type: OptionType.BOOLEAN,
        description: "Remember recent channels after restarting Discord",
        default: true
    },
    showUnreadBadges: {
        type: OptionType.BOOLEAN,
        description: "Show unread mention counts in the switcher",
        default: true
    },
    addMentionedChannels: {
        type: OptionType.BOOLEAN,
        description: "Add channels to the switcher when you are mentioned there",
        default: true
    }
});

let recents: string[] = [];
let starred: string[] = [];
let candidates: string[] = [];
let selectedIndex = 0;
let modalKey: string | null = null;
let update: (() => void) | null = null;

function remember(channelId: string | null | undefined) {
    if (!channelId) return;

    recents = [channelId, ...recents.filter(id => id !== channelId)].slice(0, settings.store.maxRecentChannels);
    if (settings.store.persistRecents) DataStore.set(RECENTS_KEY, recents);
}

function getCandidates() {
    const current = SelectedChannelStore.getChannelId();
    const ids = settings.store.starredFirst ? [...starred, ...recents] : [...recents, ...starred];

    return [...new Set(ids)].filter(id => id !== current && ChannelStore.hasChannel(id));
}

function toggleStarred(channelId: string) {
    starred = starred.includes(channelId) ? starred.filter(id => id !== channelId) : [channelId, ...starred];
    DataStore.set(STARRED_KEY, starred);

    candidates = getCandidates();
    selectedIndex = Math.max(0, candidates.indexOf(channelId));
    update?.();
}

function forget(channelId: string) {
    recents = recents.filter(id => id !== channelId);
    DataStore.set(RECENTS_KEY, recents);

    candidates = candidates.filter(id => id !== channelId);
    selectedIndex = Math.max(0, Math.min(selectedIndex, candidates.length - 1));
    update?.();
}

function select(index: number) {
    selectedIndex = index;
    update?.();
}

function open() {
    candidates = getCandidates();
    modalKey = openModal(props => <Switcher {...props} />, {
        onCloseCallback() {
            modalKey = null;
        }
    });
}

function close() {
    if (modalKey) closeModal(modalKey);
    modalKey = null;
}

function switchTo(channelId: string | undefined) {
    close();
    if (channelId) ChannelRouter.transitionToChannel(channelId);
}

function cycle(direction: 1 | -1) {
    if (!modalKey) {
        open();
        selectedIndex = direction === 1 ? 0 : Math.max(0, candidates.length - 1);
        return;
    }

    if (candidates.length) select((selectedIndex + direction + candidates.length) % candidates.length);
}

function getChannelName(channel: Channel) {
    if (!channel.isPrivate()) return `#${channel.name}`;
    if (channel.name) return channel.name;

    return channel.recipients
        .map(id => RelationshipStore.getNickname(id) ?? UserStore.getUser(id)?.globalName ?? UserStore.getUser(id)?.username)
        .filter(isTruthy)
        .join(", ");
}

function getIconUrl(channel: Channel) {
    if (channel.guild_id) {
        const guild = GuildStore.getGuild(channel.guild_id);
        return guild?.icon ? IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, size: 64 }) : undefined;
    }

    if (channel.isGroupDM()) return IconUtils.getChannelIconURL({ id: channel.id, icon: channel.icon, applicationId: channel.getApplicationId(), size: 64 });

    const user = UserStore.getUser(channel.getRecipientId()!);
    return user && IconUtils.getUserAvatarURL(user, false, 64);
}

function ChannelCard({ channelId, index, selected }: { channelId: string; index: number; selected: boolean; }) {
    const ref = useRef<HTMLDivElement>(null);
    const channel = useStateFromStores([ChannelStore], () => ChannelStore.getChannel(channelId));
    const mentions = useStateFromStores([ReadStateStore], () => ReadStateStore.getMentionCount(channelId));
    const { showUnreadBadges } = settings.use(["showUnreadBadges"]);

    useEffect(() => {
        if (selected) ref.current?.scrollIntoView({ block: "nearest" });
    }, [selected]);

    if (!channel) return null;

    const name = getChannelName(channel);
    const iconUrl = getIconUrl(channel);
    const isStarred = starred.includes(channelId);

    return (
        <div ref={ref} className={cl("card", { selected })} onMouseEnter={() => select(index)}>
            <button className={cl("channel")} onClick={() => switchTo(channelId)}>
                {iconUrl
                    ? <img className={cl("icon", { round: channel.isPrivate() })} src={iconUrl} alt="" />
                    : <div className={cl("icon", { round: channel.isPrivate() })}>{name.replace("#", "").charAt(0).toUpperCase()}</div>
                }
                <div className={cl("text")}>
                    <div className={cl("name")}>{name}</div>
                    <div className={cl("guild")}>{GuildStore.getGuild(channel.guild_id)?.name ?? t("Direct Messages")}</div>
                </div>
                {showUnreadBadges && mentions > 0 && <div className={cl("mentions")}>{mentions > 99 ? "99+" : mentions}</div>}
            </button>
            <button
                className={cl("action", { starred: isStarred })}
                aria-label={isStarred ? t("Unstar channel") : t("Star channel")}
                onClick={() => toggleStarred(channelId)}
            >
                {isStarred ? <StarFilled width={16} height={16} /> : <StarOutlined width={16} height={16} />}
            </button>
            {!isStarred && (
                <button className={cl("action")} aria-label={t("Remove from switcher")} onClick={() => forget(channelId)}>
                    <XSmallIcon width={16} height={16} />
                </button>
            )}
        </div>
    );
}

function Switcher(props: RenderModalProps) {
    const [, forceUpdate] = useReducer((count: number) => count + 1, 0);

    useEffect(() => {
        update = forceUpdate;
        return () => { update = null; };
    }, []);

    return (
        <Modal
            {...props}
            size="lg"
            title={t("Switch Channel")}
            subtitle={t("Hold Ctrl and press Tab to go through the list. Let go of Ctrl to switch, press Esc to cancel.")}
        >
            {candidates.length
                ? (
                    <div className={cl("list")}>
                        {candidates.map((id, index) => <ChannelCard key={id} channelId={id} index={index} selected={index === selectedIndex} />)}
                    </div>
                )
                : <div className={cl("empty")}>{t("No other channels yet. Open a few channels to fill this list.")}</div>
            }
        </Modal>
    );
}

function onKeyDown(event: KeyboardEvent) {
    const isTab = event.key === "Tab" && event.ctrlKey && !event.altKey && !event.metaKey;
    const isEnter = event.key === "Enter" && modalKey != null;
    if (!isTab && !isEnter) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    if (isTab) cycle(event.shiftKey ? -1 : 1);
    else switchTo(candidates[selectedIndex]);
}

function onKeyUp(event: KeyboardEvent) {
    if (event.key === "Control" && modalKey) switchTo(candidates[selectedIndex]);
}

function isMentioned({ author, guild_id, mentions, mention_roles }: MessageJSON & { guild_id?: string; }) {
    const { id } = UserStore.getCurrentUser();
    if (author.id === id) return false;
    if (mentions.some(user => user.id === id)) return true;

    const roles = guild_id && GuildMemberStore.getMember(guild_id, id)?.roles;
    return !!roles && mention_roles.some(role => roles.includes(role));
}

export default definePlugin({
    name: "RecentChannelSwitcher",
    description: "Press Ctrl+Tab to switch between your most recent channels and DMs.",
    tags: ["Shortcuts", "Chat", "Utility"],
    authors: [{ name: "rootpoi", id: 0n }, { name: "kraethis", id: 0n }],
    settings,

    flux: {
        CHANNEL_SELECT({ channelId }: { channelId: string | null; }) {
            remember(channelId);
        },
        MESSAGE_CREATE({ message, optimistic }: { message: MessageJSON; optimistic: boolean; }) {
            if (!optimistic && settings.store.addMentionedChannels && isMentioned(message)) remember(message.channel_id);
        }
    },

    async start() {
        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("keyup", onKeyUp, true);

        starred = await DataStore.get<string[]>(STARRED_KEY) ?? [];
        recents = settings.store.persistRecents ? await DataStore.get<string[]>(RECENTS_KEY) ?? [] : [];
        remember(SelectedChannelStore.getChannelId());
    },

    stop() {
        window.removeEventListener("keydown", onKeyDown, true);
        window.removeEventListener("keyup", onKeyUp, true);
        close();
    }
});

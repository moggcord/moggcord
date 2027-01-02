/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { t } from "@utils/i18n";
import { useForceUpdater } from "@utils/react";
import definePlugin, { OptionType } from "@utils/types";
import type { Message } from "@vencord/discord-types";
import { ChannelRouter, ChannelStore, Clickable, GuildStore, IconUtils, RelationshipStore, useEffect, UserStore } from "@webpack/common";
import type { ReactNode } from "react";

interface TypingEvent {
    userId: string;
    channelId: string;
}

const TYPING_MS = 10_000;
const MAX_ICONS = 3;

const cl = classNameFactory("vc-typing-friends-");

const settings = definePluginSettings({
    showGuildIcons: {
        type: OptionType.BOOLEAN,
        description: "Show who is typing on the server icons",
        default: true
    }
});

const typing = new Map<string, { channelId: string; timer: ReturnType<typeof setTimeout>; }>();
const listeners = new Set<() => void>();

const notifyListeners = () => listeners.forEach(listener => listener());

function removeTyping(userId: string, channelId: string) {
    const entry = typing.get(userId);
    if (entry?.channelId !== channelId) return;

    clearTimeout(entry.timer);
    typing.delete(userId);
    notifyListeners();
}

function useTypingFriends() {
    const update = useForceUpdater();

    useEffect(() => {
        listeners.add(update);
        return () => void listeners.delete(update);
    }, []);

    return [...typing].flatMap(([userId, { channelId }]) => {
        const user = UserStore.getUser(userId);
        const channel = ChannelStore.getChannel(channelId);
        return user && channel ? [{ user, channel }] : [];
    });
}

function TypingTab() {
    const { length } = useTypingFriends();
    return <>{length ? `${t("Typing")} (${length})` : t("Typing")}</>;
}

function TypingList() {
    const friends = useTypingFriends();

    return (
        <div className={cl("list")}>
            {!friends.length && <div className={cl("empty")}>{t("No friend is typing right now.")}</div>}
            {friends.map(({ user, channel }) => (
                <Clickable key={user.id} className={cl("row")} onClick={() => ChannelRouter.transitionToChannel(channel.id)}>
                    <img className={cl("avatar")} src={IconUtils.getUserAvatarURL(user, false, 64)} alt="" />
                    <div className={cl("text")}>
                        <div className={cl("name")}>{user.globalName ?? user.username}</div>
                        <div className={cl("place")}>
                            {channel.guild_id
                                ? `#${channel.name} · ${GuildStore.getGuild(channel.guild_id)?.name}`
                                : channel.name || t("Direct message")}
                        </div>
                    </div>
                </Clickable>
            ))}
        </div>
    );
}

const GuildIcons = ErrorBoundary.wrap(({ guildId }: { guildId: string; }) => {
    const { showGuildIcons } = settings.use(["showGuildIcons"]);
    const friends = useTypingFriends().filter(({ channel }) => channel.guild_id === guildId);
    if (!showGuildIcons || !friends.length) return null;

    const shown = friends.length > MAX_ICONS ? MAX_ICONS - 1 : friends.length;
    return (
        <div className={cl("guild-icons")}>
            {friends.slice(0, shown).map(({ user }) => <img key={user.id} className={cl("guild-icon")} src={IconUtils.getUserAvatarURL(user, false, 32)} alt="" />)}
            {friends.length > shown && <span className={cl("guild-icon")}>+{friends.length - shown}</span>}
        </div>
    );
}, { noop: true });

export default definePlugin({
    name: "TypingFriends",
    description: "Shows which of your friends are typing anywhere, in a Typing tab on the friends page and on the server icons.",
    tags: ["Friends", "Notifications"],
    authors: [{ name: "Xylen", id: 185344151510974464n }],
    settings,

    patches: [
        {
            find: "FriendsEmptyState: Invalid empty state",
            replacement: [
                {
                    match: /\{id:\i\.\i\.PENDING,show:(?=.+?className:(\i\.\i)\})/,
                    replace: '{id:"TYPING",show:true,content:$self.renderTab(),announceName:"Typing",className:$1},$&'
                },
                {
                    match: /(?<=return \i=)(\i)===\i\.\i\.ADD_FRIEND\?/,
                    replace: '$1==="TYPING"?$self.renderList():$&'
                }
            ]
        },
        {
            find: ".setGuildsTree(",
            replacement: {
                match: /(?<=\.GUILD:return)\(0,\i\.jsx\)\(\i,\{guildNode:(\i),.{0,250}?\},\1\.id\)/,
                replace: " $self.renderGuild($&,$1.id)"
            }
        }
    ],

    flux: {
        TYPING_START({ userId, channelId }: TypingEvent) {
            if (!RelationshipStore.isFriend(userId)) return;

            clearTimeout(typing.get(userId)?.timer);
            typing.set(userId, { channelId, timer: setTimeout(() => removeTyping(userId, channelId), TYPING_MS) });
            notifyListeners();
        },
        TYPING_STOP: ({ userId, channelId }: TypingEvent) => removeTyping(userId, channelId),
        MESSAGE_CREATE: ({ message }: { message: Message; }) => removeTyping(message.author?.id, message.channel_id)
    },

    renderTab: () => <ErrorBoundary noop><TypingTab /></ErrorBoundary>,
    renderList: () => <ErrorBoundary><TypingList /></ErrorBoundary>,

    renderGuild: (guild: ReactNode, guildId: string) => (
        <div key={guildId} className={cl("guild")}>
            {guild}
            <GuildIcons guildId={guildId} />
        </div>
    ),

    stop() {
        typing.forEach(({ timer }) => clearTimeout(timer));
        typing.clear();
        notifyListeners();
    }
});

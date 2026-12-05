/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { t } from "@utils/i18n";
import type { Message } from "@vencord/discord-types";
import { IconUtils, Tooltip } from "@webpack/common";

import { buildBadges } from "./badgeData";
import { getAvatarDecorationUrl, StyledName } from "./collectibles";
import type { CustomProfileData } from "./data";
import { isSharingConfigured, PROFILES_CHANNEL_ID, readProfileMessage } from "./sharing";

const cl = classNameFactory("cp-card-");
const AVATAR_SIZE = 80;
const DEFAULT_BANNER_COLOR = 0x5865f2;

const parsed = new WeakMap<Message, { content: string; data: CustomProfileData | null; }>();
const hiddenOriginals = new WeakMap<Message, Message>();
const hiddenCopies = new WeakMap<Message, Message>();

export function readSharedProfileMessage(shown: Message) {
    const message = hiddenOriginals.get(shown) ?? shown;
    if (!isSharingConfigured() || message?.channel_id !== PROFILES_CHANNEL_ID || typeof message.content !== "string") return null;
    const cached = parsed.get(message);
    if (cached?.content === message.content) return cached.data;
    const data = readProfileMessage(message.content, message.attachments);
    parsed.set(message, { content: message.content, data });
    return data;
}

export function hideProfileMessage(message: Message) {
    if (!readSharedProfileMessage(message)) return message;
    const existing = hiddenCopies.get(message);
    if (existing) return existing;
    const hidden: Message = Object.assign(Object.create(Object.getPrototypeOf(message)), message, { content: "", attachments: [] });
    hiddenOriginals.set(hidden, message);
    hiddenCopies.set(message, hidden);
    return hidden;
}

const toHex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;

export const ProfileCard = ErrorBoundary.wrap(function ProfileCard({ message }: { message: Message; }) {
    const data = readSharedProfileMessage(message);
    if (!data) return null;

    const { author } = hiddenOriginals.get(message) ?? message;
    const displayName = data.globalName || author.globalName || author.username;
    const background = data.accentColor2 != null && data.accentColor != null
        ? `linear-gradient(${toHex(data.accentColor)}, ${toHex(data.accentColor2)})`
        : toHex(data.accentColor ?? DEFAULT_BANNER_COLOR);

    return (
        <div className={cl("root")} aria-label={t("Shared profile of {name}", { name: displayName })}>
            <div className={cl("banner")} style={{ background }}>
                {data.banner && <img className={cl("banner-image")} src={data.banner} alt="" />}
            </div>
            <div className={cl("avatar")}>
                <img className={cl("avatar-image")} src={data.avatar || IconUtils.getUserAvatarURL(author, true, AVATAR_SIZE)} alt="" />
                {data.decorationAsset && <img className={cl("decoration")} src={getAvatarDecorationUrl(data.decorationAsset)} alt="" />}
            </div>
            <div className={cl("body")}>
                <div className={cl("name")}>
                    {data.displayNameStyles ? <StyledName name={displayName} styles={data.displayNameStyles} /> : displayName}
                </div>
                <div className={cl("username")}>
                    {data.username || author.username}
                    {data.pronouns && <span className={cl("pronouns")}>{data.pronouns}</span>}
                </div>
                <div className={cl("badges")}>
                    {buildBadges(data).map(badge => (
                        <Tooltip key={badge.key} text={badge.label}>
                            {props => <img {...props} className={cl("badge")} src={badge.icon} alt={badge.label} />}
                        </Tooltip>
                    ))}
                </div>
                {data.bio && <div className={cl("bio")}>{data.bio}</div>}
            </div>
        </div>
    );
}, { noop: true });

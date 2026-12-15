/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { t } from "@utils/i18n";
import type { Message } from "@vencord/discord-types";
import { findComponentByCodeLazy } from "@webpack";
import { IconUtils, Tooltip, UserProfileStore, useStateFromStores } from "@webpack/common";

import { buildBadges } from "./badgeData";
import { type CollectibleItem, CollectibleType, getAvatarDecorationUrl, StyledName, useShopItem } from "./collectibles";
import type { CustomProfileData } from "./data";
import { isSharingConfigured, PROFILES_CHANNEL_ID, readProfileMessage } from "./sharing";

const cl = classNameFactory("cp-card-");
const CARD_WIDTH = 300;
const AVATAR_SIZE = 80;
const BANNER_SIZE = 600;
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
    if (hiddenOriginals.has(message) || !readSharedProfileMessage(message)) return message;
    const existing = hiddenCopies.get(message);
    if (existing) return existing;
    const hidden: Message = Object.assign(Object.create(Object.getPrototypeOf(message)), message, { content: "", attachments: [] });
    hiddenOriginals.set(hidden, message);
    hiddenCopies.set(message, hidden);
    return hidden;
}

const ProfileEffect = findComponentByCodeLazy<{ skuId: string; }>("ANIMATION_TYPE_INTERMITTENT", "shopPreview");
const ProfileFrame = findComponentByCodeLazy<{ frame: CollectibleItem; }>("fadeIn", "filterLayer");

const toHex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;

export const ProfileCard = ErrorBoundary.wrap(function ProfileCard({ message }: { message: Message; }) {
    const data = readSharedProfileMessage(message);
    const { author } = hiddenOriginals.get(message) ?? message;
    // What the profile leaves unset shows as on the author's own Discord profile, like it does in their profile
    const profile = useStateFromStores([UserProfileStore], () => UserProfileStore.getUserProfile(author.id));
    const frameItem = useShopItem(data?.profileFrameId);
    if (!data) return null;

    const badges = buildBadges(data);
    const displayName = data.globalName || author.globalName || author.username;
    const [top, bottom] = data.accentColor != null ? [data.accentColor, data.accentColor2] : profile?.themeColors ?? [profile?.accentColor];
    const background = top != null && bottom != null
        ? `linear-gradient(${toHex(top)}, ${toHex(bottom)})`
        : toHex(top ?? DEFAULT_BANNER_COLOR);
    const banner = data.banner ?? (profile?.banner?.startsWith("http")
        ? profile.banner
        : profile?.banner && IconUtils.getUserBannerURL({ id: author.id, banner: profile.banner, canAnimate: true, size: BANNER_SIZE }));
    const frame = frameItem?.type === CollectibleType.PROFILE_FRAME ? frameItem : undefined;
    const scale = frame?.innerWidth ? CARD_WIDTH / frame.innerWidth : 0;
    const reach = (overflow = 0) => overflow * scale || undefined;
    const style = { width: CARD_WIDTH, marginTop: reach(frame?.overflowTop), marginBottom: reach(frame?.overflowBottom), marginInline: reach(frame?.overflowHorizontal) };

    return (
        <div className={cl("root")} style={style} aria-label={t("Shared profile of {name}", { name: displayName })}>
            <div className={cl("banner")} style={{ background }}>
                {banner && <img className={cl("banner-image")} src={banner} alt="" />}
            </div>
            <div className={cl("avatar")}>
                <img className={cl("avatar-image")} src={data.avatar || IconUtils.getUserAvatarURL(author, true, AVATAR_SIZE)} alt="" />
                {data.decorationAsset && <img className={cl("decoration")} src={getAvatarDecorationUrl(data.decorationAsset, true)} alt="" />}
            </div>
            <div className={cl("body")}>
                <div className={cl("name")}>
                    {data.displayNameStyles ? <StyledName name={displayName} styles={data.displayNameStyles} /> : displayName}
                </div>
                <div className={cl("username")}>
                    <span className={cl("username-text")}>
                        {data.username || author.username}
                        {data.pronouns && <span className={cl("pronouns")}>{data.pronouns}</span>}
                    </span>
                    {badges.length > 0 && <div className={cl("badges")}>
                        {badges.map(badge => (
                            <Tooltip key={badge.key} text={badge.label}>
                                {props => <img {...props} className={cl("badge")} src={badge.icon} alt={badge.label} />}
                            </Tooltip>
                        ))}
                    </div>}
                </div>
                {data.bio && <div className={cl("bio")}>{data.bio}</div>}
            </div>
            {data.profileEffectId && <ErrorBoundary noop><ProfileEffect skuId={data.profileEffectId} /></ErrorBoundary>}
            {frame && <ErrorBoundary noop><ProfileFrame frame={frame} /></ErrorBoundary>}
        </div>
    );
}, { noop: true });

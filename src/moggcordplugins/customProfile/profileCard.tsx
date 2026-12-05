/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { t } from "@utils/i18n";
import type { Message } from "@vencord/discord-types";
import { IconUtils, Tooltip, UserProfileStore, useStateFromStores } from "@webpack/common";

import { buildBadges } from "./badgeData";
import { CollectibleType, FramePreview, getAvatarDecorationUrl, StyledName, useShopItem } from "./collectibles";
import type { CustomProfileData } from "./data";
import { isSharingConfigured, PROFILES_CHANNEL_ID, readProfileMessage } from "./sharing";

const cl = classNameFactory("cp-card-");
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
    const { author } = hiddenOriginals.get(message) ?? message;
    // What the profile leaves unset shows as on the author's own Discord profile, like it does in their profile
    const profile = useStateFromStores([UserProfileStore], () => UserProfileStore.getUserProfile(author.id));
    const effect = useShopItem(data?.profileEffectId);
    const frame = useShopItem(data?.profileFrameId);
    if (!data) return null;

    const displayName = data.globalName || author.globalName || author.username;
    const [top, bottom] = data.accentColor != null ? [data.accentColor, data.accentColor2] : profile?.themeColors ?? [profile?.accentColor];
    const background = top != null && bottom != null
        ? `linear-gradient(${toHex(top)}, ${toHex(bottom)})`
        : toHex(top ?? DEFAULT_BANNER_COLOR);
    const banner = data.banner ?? (profile?.banner?.startsWith("http")
        ? profile.banner
        : profile?.banner && IconUtils.getUserBannerURL({ id: author.id, banner: profile.banner, canAnimate: true, size: BANNER_SIZE }));
    const effectSrc = effect?.type === CollectibleType.PROFILE_EFFECT ? effect.staticFrameSrc || effect.reducedMotionSrc || effect.thumbnailPreviewSrc : undefined;

    return (
        <div className={cl("root")} aria-label={t("Shared profile of {name}", { name: displayName })}>
            <div className={cl("banner")} style={{ background }}>
                {banner && <img className={cl("banner-image")} src={banner} alt="" />}
            </div>
            {frame?.type === CollectibleType.PROFILE_FRAME && data.profileFrameId && <div className={cl("frame")}>
                <FramePreview frame={{ skuId: data.profileFrameId, name: "", item: frame }} />
            </div>}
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
            {effectSrc && <img className={cl("effect")} src={effectSrc} alt="" />}
        </div>
    );
}, { noop: true });

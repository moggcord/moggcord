/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface DisplayNameStyles {
    fontId: number;
    effectId: number;
    colors: number[];
}

export interface NameplateData {
    skuId: string;
    asset: string;
    label?: string;
    palette?: unknown;
}

export interface CustomProfileData {
    username?: string;
    globalName?: string;
    avatar?: string;
    banner?: string;
    bio?: string;
    accentColor?: number;
    accentColor2?: number;
    pronouns?: string;
    badgeFlags?: number;
    createdAt?: string;
    nitro?: boolean;
    nitroLevel?: number;
    nitroSince?: string;
    boostMonths?: number;
    email?: string;
    phone?: string;
    customBadgeIds?: string[];
    tieredBadges?: Record<string, number>;
    oldName?: string;
    decorationAsset?: string;
    profileEffectId?: string;
    profileFrameId?: string;
    nameplate?: NameplateData;
    displayNameStyles?: DisplayNameStyles;
    copiedUserId?: string;
}

export function hasAnyCustomData(pd: CustomProfileData | null | undefined) {
    if (!pd) return false;
    const { username, globalName, avatar, banner, bio, pronouns, profileEffectId, profileFrameId, decorationAsset, nameplate, displayNameStyles, nitro, oldName, createdAt } = pd;
    if (username || globalName || avatar || banner || bio || pronouns || profileEffectId || profileFrameId || decorationAsset || nameplate || displayNameStyles || nitro || oldName || createdAt) return true;
    if (pd.accentColor != null || pd.accentColor2 != null) return true;
    if ((pd.badgeFlags ?? 0) > 0 || pd.customBadgeIds?.length || Object.keys(pd.tieredBadges ?? {}).length) return true;
    return (pd.nitroLevel ?? -1) >= 0 || (pd.boostMonths ?? -1) >= 0;
}

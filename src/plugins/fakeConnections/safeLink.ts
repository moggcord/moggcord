/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const LINK_PROTOCOLS = ["https:", "http:", "mailto:"];

export function isSafeLink(href: string | null | undefined) {
    try {
        return LINK_PROTOCOLS.includes(new URL(href ?? "", "https://discord.com/").protocol);
    } catch {
        return false;
    }
}

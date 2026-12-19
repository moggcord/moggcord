/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { SYM_LAZY_GET } from "@utils/lazy";
import { useDrag as discordUseDrag, useDrop as discordUseDrop } from "@webpack/common";

// Hands the element back, as react-dnd's connectors do, so drag(drop(ref)) still sets the ref
const connect = <T>(node: T) => node;

function resolve(hook: any): ((...args: any[]) => any) | null {
    try {
        // A lazy find hands back what it found, null when nothing was
        const real = typeof hook?.[SYM_LAZY_GET] === "function" ? hook[SYM_LAZY_GET]() : hook;
        return typeof real === "function" ? real : null;
    } catch {
        return null;
    }
}

/**
 * Discord's react-dnd hooks, or tabs and bookmarks that just can't be dragged when this Discord's can't be found:
 * calling the missing hook threw while the bar was drawn, and the tabs and bookmarks were replaced by an error
 */
export function useDrag(spec: any, deps?: unknown[]): any {
    const real = resolve(discordUseDrag);
    return real ? real(spec, deps) : [{}, connect, connect];
}

export function useDrop(spec: any, deps?: unknown[]): any {
    const real = resolve(discordUseDrop);
    return real ? real(spec, deps) : [{}, connect];
}

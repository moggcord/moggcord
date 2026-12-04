/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface Route {
    id: string;
    server: string;
    category: string;
    channelId: string;
    guildId: string;
}

export interface Configuration {
    root: string;
    routes: Route[];
    caption: string;
    specialServer: string;
    specialInterval: number;
    randomCaptions: string[];
    scanInterval: number;
}

export interface Job {
    key: string;
    route: Route;
    filename: string;
    size: number;
    digest: string;
}

export interface RouteStatus {
    route: Route;
    folder: string;
    fileCount: number;
    queued: number;
    held: number;
    skipped: number;
    sentToday: number;
    limit: number;
    next?: Job;
}

export interface Snapshot {
    limitsEnabled: boolean;
    configuration: Configuration;
    routes: RouteStatus[];
    sentTotal: number;
    specialCount: number;
}

export interface Delivery {
    status: "sending" | "sent";
    routeId: string;
    day: string;
    nonce: string;
    messageId?: string;
}

export interface Ledger {
    version: 1;
    deliveries: Record<string, Delivery>;
    limits: Record<string, number>;
    specialCount: number;
}

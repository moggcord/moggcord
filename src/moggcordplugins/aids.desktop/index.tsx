/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { Paragraph } from "@components/Paragraph";
import definePlugin from "@utils/types";
import { RTCConnectionStore, SelectedChannelStore, useEffect, UserStore, useState, useStateFromStores } from "@webpack/common";

interface Snapshot { status: string; address?: string; port?: number; }
const refreshInterval = 1000;
const listeners = new Set<() => void>();
let active = false;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIPAddress(address: string): boolean {
    if (address.includes(":")) {
        if (!/^[\da-f:.]+$/i.test(address)) return false;
        try { return new URL(`http://[${address}]/`).hostname.startsWith("["); }
        catch { return false; }
    }
    const parts = address.split(".");
    return parts.length === 4 && parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

function readSnapshot(): Snapshot {
    if (!active) return { status: "Plugin deaktiviert." };
    try {
        const userId = UserStore.getCurrentUser()?.id;
        const channelId = RTCConnectionStore.getChannelId();
        if (typeof userId !== "string" || !userId || typeof channelId !== "string" || !channelId
            || !RTCConnectionStore.isConnected() || RTCConnectionStore.getState() !== "RTC_CONNECTED")
            return { status: "Nicht mit einem Sprachkanal verbunden." };
        const connection: unknown = RTCConnectionStore.getRTCConnection();
        if (!isRecord(connection) || connection.userId !== userId || connection.channelId !== channelId
            || SelectedChannelStore.getVoiceChannelId() !== channelId || connection.context !== "default"
            || connection.state !== "RTC_CONNECTED" || connection.protocol !== "udp" || typeof connection.getVoiceAddress !== "function")
            return { status: "Medienserver nicht verfügbar." };
        const endpoint: unknown = connection.getVoiceAddress();
        if (!isRecord(endpoint)) return { status: "Medienserver nicht verfügbar." };
        const { address, port } = endpoint;
        if (typeof address !== "string" || !isIPAddress(address)
            || typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)
            return { status: "Medienserver nicht verfügbar." };
        if (!active || RTCConnectionStore.getRTCConnection() !== connection || !RTCConnectionStore.isConnected()
            || RTCConnectionStore.getState() !== "RTC_CONNECTED"
            || RTCConnectionStore.getChannelId() !== channelId || SelectedChannelStore.getVoiceChannelId() !== channelId
            || UserStore.getCurrentUser()?.id !== userId || connection.userId !== userId || connection.channelId !== channelId
            || connection.context !== "default" || connection.state !== "RTC_CONNECTED" || connection.protocol !== "udp")
            return { status: "Medienserver nicht verfügbar." };
        return { status: "UDP-Verbindung aktiv.", address, port };
    } catch {
        return { status: "Medienserver nicht verfügbar." };
    }
}

function VoiceEndpoint() {
    const [, setRefresh] = useState(0);
    useStateFromStores([RTCConnectionStore, UserStore, SelectedChannelStore], () => [
        RTCConnectionStore.isConnected(), RTCConnectionStore.getState(), RTCConnectionStore.getChannelId(),
        SelectedChannelStore.getVoiceChannelId(), UserStore.getCurrentUser()?.id
    ]);
    useEffect(() => {
        const refresh = () => setRefresh(value => value + 1);
        listeners.add(refresh);
        const interval = active ? setInterval(refresh, refreshInterval) : undefined;
        return () => { clearInterval(interval); listeners.delete(refresh); };
    }, [active]);
    const { status, address, port } = readSnapshot();
    const endpoint = address && port ? `${address.includes(":") ? `[${address}]` : address}:${port}` : "Nicht verfügbar";
    return <>
        <Paragraph>Zeigt den Medienserver deiner aktuellen Sprachverbindung. Die Anzeige bleibt auf diesem Gerät.</Paragraph>
        <Paragraph>{status}</Paragraph>
        <Paragraph><strong>MEDIENSERVER-IP</strong><br /><code>{address ?? "Nicht verfügbar"}</code></Paragraph>
        <Paragraph><strong>UDP-PORT</strong><br /><code>{port ?? "Nicht verfügbar"}</code></Paragraph>
        <Paragraph><strong>IP:PORT</strong><br /><code>{endpoint}</code></Paragraph>
    </>;
}

export default definePlugin({
    name: "AIDS",
    description: "Displays the current account's Discord media server IP and UDP port locally.",
    authors: [{ name: "Moggcord contributors", id: 0n }],
    enabledByDefault: false,
    settingsAboutComponent: ErrorBoundary.wrap(VoiceEndpoint, { noop: true }),
    start() { active = true; Array.from(listeners).forEach(refresh => refresh()); },
    stop() { active = false; Array.from(listeners).forEach(refresh => refresh()); }
});

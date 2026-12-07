/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { UserAreaButton, type UserAreaButtonFactory, UserAreaRenderProps } from "@api/UserArea";
import ErrorBoundary from "@components/ErrorBoundary";
import { Paragraph } from "@components/Paragraph";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, type PluginNative } from "@utils/types";
import { React, RTCConnectionStore, SelectedChannelStore, showToast, Toasts, useEffect, UserStore, useState, useStateFromStores } from "@webpack/common";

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
        <Paragraph>Zeigt den Medienserver deiner aktuellen Sprachverbindung. Beim Klick auf den API-Knopf werden IP und Port an den eingestellten API-Host übergeben.</Paragraph>
        <Paragraph>{status}</Paragraph>
        <Paragraph><strong>MEDIENSERVER-IP</strong><br /><code>{address ?? "Nicht verfügbar"}</code></Paragraph>
        <Paragraph><strong>UDP-PORT</strong><br /><code>{port ?? "Nicht verfügbar"}</code></Paragraph>
        <Paragraph><strong>IP:PORT</strong><br /><code>{endpoint}</code></Paragraph>
    </>;
}

const DEFAULT_API_HOST = "127.0.0.1";
const DEFAULT_API_PORT = 3456;
const Native = VencordNative.pluginHelpers.AIDS as PluginNative<typeof import("./native")> | undefined;
const logger = new Logger("AIDS");
let currentRequest: string | undefined;
let requestCounter = 0;

const settings = definePluginSettings({
    apiHost: {
        type: OptionType.STRING,
        description: "API-Host als Hostname oder IP-Adresse ohne Protokoll, Port oder Pfad.",
        default: DEFAULT_API_HOST
    },
    apiPort: {
        type: OptionType.NUMBER,
        description: "Port des HTTP-API-Dienstes von 1 bis 65535.",
        default: DEFAULT_API_PORT
    },
    apiKey: {
        type: OptionType.STRING,
        description: "API-Key für den Dienst am eingestellten Host und Port.",
        default: ""
    },
    apiTab: {
        type: OptionType.STRING,
        description: "Tab, dessen gespeicherte Link-Vorlage geöffnet wird.",
        default: "tab1"
    },
    apiVariables: {
        type: OptionType.STRING,
        description: "Zusätzliche Variablen als JSON-Objekt mit Textwerten. apfel und birne werden automatisch gesetzt.",
        multiline: true,
        default: "{}"
    }
});

function ApiIcon({ className }: { className?: string; }) {
    return <svg className={className} width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M13 2 4 14h7l-1 8 10-12h-7l1-8Z" />
    </svg>;
}

function ApiButton({ iconForeground, hideTooltips, nameplate }: UserAreaRenderProps) {
    const [pending, setPending] = useState(false);

    async function openLink() {
        if (!active || currentRequest) return;
        if (!Native?.openLink || !Native.cancelOpen) {
            showToast("Das native API-Modul fehlt. Starte Discord vollständig neu.", Toasts.Type.FAILURE);
            return;
        }
        const apiKey = settings.store.apiKey.trim();
        const tab = settings.store.apiTab.trim();
        if (!apiKey || !tab) {
            showToast("Trage API-Key und Tab in den AIDS-Einstellungen ein.", Toasts.Type.FAILURE);
            return;
        }
        let apiUrl: URL;
        try {
            const host = settings.store.apiHost.trim();
            const port = settings.store.apiPort;
            if (!host || /[\s\\/?#@]/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535)
                throw new Error("Invalid API host or port");
            const urlHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
            apiUrl = new URL(`http://${urlHost}:${port}/v1/open`);
        } catch {
            showToast("Trage einen Host ohne Protokoll oder Pfad und einen gültigen Port von 1 bis 65535 ein.", Toasts.Type.FAILURE);
            return;
        }
        let variables: Record<string, string>;
        try {
            const parsed: unknown = JSON.parse(settings.store.apiVariables);
            if (!isRecord(parsed) || Object.values(parsed).some(value => typeof value !== "string"))
                throw new Error("Invalid variables");
            variables = parsed as Record<string, string>;
        } catch {
            showToast("Die API-Variablen müssen ein gültiges JSON-Objekt mit Textwerten sein.", Toasts.Type.FAILURE);
            return;
        }
        const snapshot = readSnapshot();
        if (snapshot.address == null || snapshot.port == null) {
            showToast(snapshot.status, Toasts.Type.FAILURE);
            return;
        }
        const requestId = `${Date.now()}-${++requestCounter}`;
        currentRequest = requestId;
        setPending(true);

        try {
            const response = await Native.openLink(requestId, {
                host: apiUrl.hostname,
                port: Number(apiUrl.port || 80),
                apiKey,
                tab,
                variables: {
                    ...variables,
                    apfel: snapshot.address,
                    birne: String(snapshot.port)
                }
            });
            if (!active || currentRequest !== requestId) return;
            if (!response.ok) {
                let message = "API-Anfrage fehlgeschlagen. Prüfe Host, Port und Erreichbarkeit sowie den Browser vor einem erneuten Klick.";
                if (response.error === "timeout")
                    message = "Die API antwortet seit 30 Sekunden nicht. Prüfe den Browser vor einem erneuten Klick.";
                else if (response.error === "invalid")
                    message = "Die API-Einstellungen oder Variablen sind ungültig.";
                else if (response.error === "cancelled")
                    message = "Die API-Anfrage wurde abgebrochen.";
                else if (response.status != null)
                    message = response.error ? "Die API-Antwort konnte nicht verarbeitet werden." : `API meldet HTTP ${response.status}.`;
                showToast(message, Toasts.Type.FAILURE);
                return;
            }
            const result: unknown = response.data;
            if (!isRecord(result) || result.ok === false || result.success === false) {
                showToast("Die API hat das Öffnen nicht erfolgreich bestätigt.", Toasts.Type.FAILURE);
                return;
            }
            showToast("Die API hat die Öffnungsanfrage beantwortet.", Toasts.Type.SUCCESS);
        } catch {
            if (!active || currentRequest !== requestId) return;
            showToast("Die native API-Anfrage ist fehlgeschlagen. Starte Discord vollständig neu und prüfe den Dienst.", Toasts.Type.FAILURE);
        } finally {
            if (currentRequest === requestId) currentRequest = undefined;
            if (currentRequest == null) setPending(false);
        }
    }

    return <UserAreaButton
        icon={<ApiIcon className={iconForeground} />}
        tooltipText={hideTooltips ? undefined : pending ? "Link wird geöffnet …" : "API-Link öffnen"}
        aria-label={pending ? "Link wird geöffnet" : "API-Link öffnen"}
        plated={nameplate != null}
        disabled={pending}
        onClick={openLink}
    />;
}

export default definePlugin({
    name: "AIDS",
    description: "Displays the current voice endpoint and sends it to a configured API on click.",
    authors: [{ name: "Moggcord contributors", id: 0n }],
    enabledByDefault: false,
    settings,
    settingsAboutComponent: ErrorBoundary.wrap(VoiceEndpoint, { noop: true }),
    userAreaButton: {
        icon: ApiIcon,
        render: ErrorBoundary.wrap(ApiButton, { noop: true }) as UserAreaButtonFactory
    },
    start() { active = true; Array.from(listeners).forEach(refresh => refresh()); },
    stop() {
        active = false;
        const requestId = currentRequest;
        currentRequest = undefined;
        Array.from(listeners).forEach(refresh => refresh());
        if (requestId && Native?.cancelOpen)
            void Native.cancelOpen(requestId).catch(() => logger.warn("Die native API-Anfrage konnte nicht abgebrochen werden."));
    }
});

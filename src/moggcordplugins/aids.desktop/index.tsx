/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later NIGGA
 */

import { definePluginSettings } from "@api/Settings";
import { UserAreaButton, type UserAreaButtonFactory, UserAreaRenderProps } from "@api/UserArea";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { Logger } from "@utils/Logger";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalProps, ModalRoot, openModal } from "@utils/modal";
import definePlugin, { OptionType, type PluginNative } from "@utils/types";
import { React, RTCConnectionStore, SelectedChannelStore, showToast, TextInput, Toasts, useEffect, UserStore, useState, useStateFromStores } from "@webpack/common";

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

function isHttpUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.hostname);
    } catch {
        return false;
    }
}

function readSnapshot(): Snapshot {
    if (!active) return { status: "Plugin disabled." };
    try {
        const userId = UserStore.getCurrentUser()?.id;
        const channelId = RTCConnectionStore.getChannelId();
        if (typeof userId !== "string" || !userId || typeof channelId !== "string" || !channelId
            || !RTCConnectionStore.isConnected() || RTCConnectionStore.getState() !== "RTC_CONNECTED")
            return { status: "Not connected to a voice channel." };
        const connection: unknown = RTCConnectionStore.getRTCConnection();
        if (!isRecord(connection) || connection.userId !== userId || connection.channelId !== channelId
            || SelectedChannelStore.getVoiceChannelId() !== channelId || connection.context !== "default"
            || connection.state !== "RTC_CONNECTED" || connection.protocol !== "udp" || typeof connection.getVoiceAddress !== "function")
            return { status: "Media server unavailable." };
        const endpoint: unknown = connection.getVoiceAddress();
        if (!isRecord(endpoint)) return { status: "Media server unavailable." };
        const { address, port } = endpoint;
        if (typeof address !== "string" || !isIPAddress(address)
            || typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)
            return { status: "Media server unavailable." };
        if (!active || RTCConnectionStore.getRTCConnection() !== connection || !RTCConnectionStore.isConnected()
            || RTCConnectionStore.getState() !== "RTC_CONNECTED"
            || RTCConnectionStore.getChannelId() !== channelId || SelectedChannelStore.getVoiceChannelId() !== channelId
            || UserStore.getCurrentUser()?.id !== userId || connection.userId !== userId || connection.channelId !== channelId
            || connection.context !== "default" || connection.state !== "RTC_CONNECTED" || connection.protocol !== "udp")
            return { status: "Media server unavailable." };
        return { status: "UDP connection active.", address, port };
    } catch {
        return { status: "Media server unavailable." };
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
    const endpoint = address && port ? `${address.includes(":") ? `[${address}]` : address}:${port}` : "Unavailable";
    return <>
        <Paragraph>Displays the media server for your current voice connection. Clicking the API button sends the IP and port to the configured API host.</Paragraph>
        <Paragraph>{status}</Paragraph>
        <Paragraph><strong>MEDIA SERVER IP</strong><br /><code>{address ?? "Unavailable"}</code></Paragraph>
        <Paragraph><strong>UDP PORT</strong><br /><code>{port ?? "Unavailable"}</code></Paragraph>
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
        description: "API host as a hostname or IP address without protocol, port, or path.",
        default: DEFAULT_API_HOST
    },
    apiPort: {
        type: OptionType.NUMBER,
        description: "HTTP API service port from 1 to 65535.",
        default: DEFAULT_API_PORT
    },
    apiKey: {
        type: OptionType.STRING,
        description: "API key for the service at the configured host and port.",
        default: ""
    },
    apiTab: {
        type: OptionType.STRING,
        description: "Tab whose saved link template will be opened. Use tab2 to send the custom IP and port below.",
        default: "tab1"
    },
    customIp: {
        type: OptionType.STRING,
        description: "Custom voice IP address (apfel) used when apiTab is set to tab2.",
        default: ""
    },
    customPort: {
        type: OptionType.STRING,
        description: "Custom voice UDP port (birne, 1-65535) used when apiTab is set to tab2.",
        default: ""
    },
    apiVariables: {
        type: OptionType.STRING,
        description: "Additional variables as a JSON object with string values. apfel and birne are set automatically.",
        multiline: true,
        default: "{}"
    }
});

function ApiIcon({ className }: { className?: string; }) {
    return <svg className={className} width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M13 2 4 14h7l-1 8 10-12h-7l1-8Z" />
    </svg>;
}

function Tab2EndpointModal({ modalProps, initialIp, initialPort, onSubmit }: {
    modalProps: ModalProps;
    initialIp: string;
    initialPort: string;
    onSubmit: (ip: string, port: string) => void;
}) {
    const [ip, setIp] = useState(initialIp);
    const [port, setPort] = useState(initialPort);
    const [ipError, setIpError] = useState<string | undefined>(undefined);
    const [portError, setPortError] = useState<string | undefined>(undefined);

    function handleSubmit(event?: { preventDefault(): void; }) {
        event?.preventDefault();
        const trimmedIp = ip.trim();
        const trimmedPort = port.trim();
        const validUrl = isHttpUrl(trimmedIp);
        const validPort = trimmedPort === "" || (/^[1-9]\d{0,4}$/.test(trimmedPort) && Number(trimmedPort) <= 65535);
        setIpError(validUrl ? undefined : "Enter a valid http:// or https:// URL.");
        setPortError(validPort ? undefined : "Enter a valid port from 1 to 65535 or leave empty.");
        if (!validUrl || !validPort) return;
        modalProps.onClose();
        onSubmit(trimmedIp, trimmedPort);
    }

    return <ModalRoot {...modalProps}>
        <ModalHeader separator={false}>
            <Heading tag="h2" style={{ flexGrow: 1 }}>Custom Endpoint (tab2)</Heading>
            <ModalCloseButton onClick={modalProps.onClose} />
        </ModalHeader>
        <ModalContent>
            <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "12px", paddingBottom: "16px" }}>
                <div>
                    <Heading tag="h5" style={{ marginBottom: "6px" }}>HTTP(S) URL (apfel)</Heading>
                    <TextInput
                        type="text"
                        value={ip}
                        onChange={(value: string) => { setIp(value); setIpError(undefined); }}
                        placeholder="https://example.com or http://192.0.2.10"
                        error={ipError}
                    />
                </div>
                <div>
                    <Heading tag="h5" style={{ marginBottom: "6px" }}>Port (birne, optional)</Heading>
                    <TextInput
                        type="text"
                        value={port}
                        onChange={(value: string) => { setPort(value); setPortError(undefined); }}
                        placeholder="1 - 65535 (optional)"
                        error={portError}
                    />
                </div>
                <button type="submit" style={{ display: "none" }} aria-hidden="true" />
            </form>
        </ModalContent>
        <ModalFooter>
            <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", width: "100%" }}>
                <Button variant="secondary" onClick={modalProps.onClose}>Cancel</Button>
                <Button onClick={() => handleSubmit()}>Open API link</Button>
            </div>
        </ModalFooter>
    </ModalRoot>;
}

function ApiButton({ iconForeground, hideTooltips, nameplate }: UserAreaRenderProps) {
    const [pending, setPending] = useState(false);

    async function sendOpenRequest(apiUrl: URL, apiKey: string, tab: string, variables: Record<string, string>, apfel: string, birne: string) {
        if (!active || currentRequest || !Native?.openLink) return;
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
                    apfel,
                    birne
                }
            });
            if (!active || currentRequest !== requestId) return;
            if (!response.ok) {
                let message = "API request failed. Check host, port, connectivity, and your browser before clicking again.";
                if (response.error === "timeout")
                    message = "The API has not responded for 30 seconds. Check your browser before clicking again.";
                else if (response.error === "invalid")
                    message = "The API settings or variables are invalid.";
                else if (response.error === "cancelled")
                    message = "The API request was cancelled.";
                else if (response.status != null)
                    message = response.error ? "Could not process the API response." : `API returned HTTP ${response.status}.`;
                showToast(message, Toasts.Type.FAILURE);
                return;
            }
            const result: unknown = response.data;
            if (!isRecord(result) || result.ok === false || result.success === false) {
                showToast("The API did not confirm opening successfully.", Toasts.Type.FAILURE);
                return;
            }
            showToast("The API handled the open request.", Toasts.Type.SUCCESS);
        } catch {
            if (!active || currentRequest !== requestId) return;
            showToast("Native API request failed. Restart Discord completely and check the service.", Toasts.Type.FAILURE);
        } finally {
            if (currentRequest === requestId) currentRequest = undefined;
            if (currentRequest == null) setPending(false);
        }
    }

    function openLink() {
        if (!active || currentRequest) return;
        if (!Native?.openLink || !Native.cancelOpen) {
            showToast("Native API module is missing. Restart Discord completely.", Toasts.Type.FAILURE);
            return;
        }
        const apiKey = settings.store.apiKey.trim();
        const tab = settings.store.apiTab.trim();
        if (!apiKey || !tab) {
            showToast("Enter an API key and tab in the AIDS settings.", Toasts.Type.FAILURE);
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
            showToast("Enter a host without a protocol or path and a valid port from 1 to 65535.", Toasts.Type.FAILURE);
            return;
        }
        let variables: Record<string, string>;
        try {
            const parsed: unknown = JSON.parse(settings.store.apiVariables);
            if (!isRecord(parsed) || Object.values(parsed).some(value => typeof value !== "string"))
                throw new Error("Invalid variables");
            variables = parsed as Record<string, string>;
        } catch {
            showToast("API variables must be a valid JSON object with string values.", Toasts.Type.FAILURE);
            return;
        }
        if (tab.toLowerCase() === "tab2") {
            openModal(modalProps => <Tab2EndpointModal
                modalProps={modalProps}
                initialIp={settings.store.customIp.trim()}
                initialPort={settings.store.customPort.trim()}
                onSubmit={(ip, port) => {
                    settings.store.customIp = ip;
                    settings.store.customPort = port;
                    void sendOpenRequest(apiUrl, apiKey, tab, variables, ip, port);
                }}
            />);
            return;
        }
        const snapshot = readSnapshot();
        if (snapshot.address == null || snapshot.port == null) {
            showToast(snapshot.status, Toasts.Type.FAILURE);
            return;
        }
        void sendOpenRequest(apiUrl, apiKey, tab, variables, snapshot.address, String(snapshot.port));
    }

    return <UserAreaButton
        icon={<ApiIcon className={iconForeground} />}
        tooltipText={hideTooltips ? undefined : pending ? "Opening link..." : "Open API link"}
        aria-label={pending ? "Opening link" : "Open API link"}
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
            void Native.cancelOpen(requestId).catch(() => logger.warn("Could not cancel the native API request."));
    }
});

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
import { ChannelStore, GuildStore, React, RTCConnectionStore, SelectedChannelStore, showToast, TextInput, Toasts, useEffect, UserStore, useState, useStateFromStores } from "@webpack/common";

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
const LIVE_POLL_INTERVAL_MS = 2000;
const LIVE_HEARTBEAT_MS = 25000;
const Native = VencordNative.pluginHelpers.AIDS as PluginNative<typeof import("./native")> | undefined;
const logger = new Logger("AIDS");
let currentRequest: string | undefined;
let requestCounter = 0;
let liveSyncTimer: ReturnType<typeof setInterval> | undefined;
let liveInflight = false;
let lastLiveSignature = "";
let lastLiveSentAtMs = 0;
const cooldowns = new Map<string, number>();

function resolveUserLabel(): string | undefined {
    const custom = settings.store.customUserName.trim();
    if (custom) return custom.slice(0, 60);
    const current = UserStore.getCurrentUser() as { id?: string; username?: string; globalName?: string; } | undefined;
    if (!current) return undefined;
    if (current.username) {
        return current.globalName ? `${current.globalName} (@${current.username})` : current.username;
    }
    return current.id;
}

function resolveChannelMeta(channelId: string | undefined): { channelId?: string; channelName?: string; guildName?: string; } {
    if (!channelId) return {};
    try {
        const channel = ChannelStore?.getChannel?.(channelId) as Record<string, any> | undefined;
        if (!channel) return { channelId };

        const guildId = typeof channel.guild_id === "string" ? channel.guild_id : undefined;
        if (guildId) {
            const guild = GuildStore?.getGuild?.(guildId) as Record<string, any> | undefined;
            return {
                channelId,
                channelName: typeof channel.name === "string" && channel.name.trim() ? channel.name.trim() : channelId,
                guildName: typeof guild?.name === "string" && guild.name.trim() ? guild.name.trim() : undefined
            };
        }

        if (typeof channel.name === "string" && channel.name.trim()) {
            return { channelId, channelName: channel.name.trim(), guildName: "DM / Gruppe" };
        }

        const recipientIds = Array.isArray(channel.recipients) ? channel.recipients : [];
        const recipientNames = recipientIds
            .map(id => (UserStore.getUser?.(String(id)) as { username?: string; } | undefined)?.username)
            .filter((val): val is string => Boolean(val));
        if (recipientNames.length > 0) {
            return { channelId, channelName: `DM: ${recipientNames.join(", ")}`, guildName: "DM" };
        }

        return { channelId, channelName: "Private Call", guildName: "DM" };
    } catch {
        return { channelId };
    }
}

async function syncLiveState(force = false) {
    if (!active || !settings.store.liveSync || !Native?.sendLive) return;
    const apiHost = settings.store.apiHost.trim();
    const apiPort = settings.store.apiPort;
    const apiKey = settings.store.apiKey.trim();
    if (!apiKey || !apiHost || /[\s\\/?#@]/.test(apiHost) || !Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) return;

    const snap = readSnapshot();
    const user = resolveUserLabel();
    const channelId = RTCConnectionStore.getChannelId() ?? SelectedChannelStore.getVoiceChannelId() ?? undefined;
    const meta = snap.address && snap.port ? resolveChannelMeta(channelId) : {};
    const connected = Boolean(snap.address && snap.port);

    const signature = connected
        ? `on|${user ?? ""}|${meta.guildName ?? ""}|${meta.channelName ?? ""}|${snap.address}|${snap.port}`
        : `off|${user ?? ""}`;

    const now = Date.now();
    if (!force) {
        if (!connected && lastLiveSignature === signature) return;
        if (!connected && !lastLiveSignature) return;
        if (connected && lastLiveSignature === signature && now - lastLiveSentAtMs < LIVE_HEARTBEAT_MS) return;
    }

    if (liveInflight) return;
    liveInflight = true;
    try {
        const res = await Native.sendLive({
            host: apiHost,
            port: apiPort,
            apiKey,
            active: connected,
            user,
            ...(connected ? {
                apfel: snap.address,
                birne: String(snap.port),
                channelId: meta.channelId,
                channelName: meta.channelName,
                guildName: meta.guildName
            } : {})
        });
        if (res.ok) {
            lastLiveSignature = signature;
            lastLiveSentAtMs = Date.now();
        }
    } catch {
        // Ignore transient network errors during passive live telemetry
    } finally {
        liveInflight = false;
    }
}

function ensureLiveSyncTimer() {
    if (liveSyncTimer || !active || !settings.store.liveSync || !settings.store.apiKey.trim()) return;
    liveSyncTimer = setInterval(() => {
        if (active && settings.store.liveSync && settings.store.apiKey.trim()) {
            void syncLiveState(false);
        }
    }, LIVE_POLL_INTERVAL_MS);
}

function getCooldownKey(host: string, port: number, tab: string): string {
    return `${host.toLowerCase()}:${port}:${tab.toLowerCase()}`;
}

function extractCooldownUntil(data: unknown): number | undefined {
    if (!isRecord(data)) return undefined;
    const cooldown = isRecord(data.cooldown) ? data.cooldown : data;
    if (cooldown.active === false) return undefined;
    if (typeof cooldown.remainingSeconds === "number" && Number.isFinite(cooldown.remainingSeconds) && cooldown.remainingSeconds > 0)
        return Date.now() + Math.ceil(cooldown.remainingSeconds * 1000);
    if (typeof cooldown.endsAt === "string") {
        const parsed = Date.parse(cooldown.endsAt);
        if (Number.isFinite(parsed) && parsed > Date.now()) return parsed;
    } else if (typeof cooldown.endsAt === "number" && Number.isFinite(cooldown.endsAt) && cooldown.endsAt > Date.now()) {
        return cooldown.endsAt;
    }
    return undefined;
}

function getRemainingSeconds(key: string): number {
    const until = cooldowns.get(key);
    if (until == null) return 0;
    const remaining = Math.ceil((until - Date.now()) / 1000);
    if (remaining <= 0) {
        cooldowns.delete(key);
        return 0;
    }
    return remaining;
}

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
    },
    liveSync: {
        type: OptionType.BOOLEAN,
        description: "Automatically send current voice IP (apfel), UDP port (birne), Discord user and channel name live to /v1/live (without triggering /v1/open or cooldowns).",
        default: true
    },
    customUserName: {
        type: OptionType.STRING,
        description: "Optional user label shown in the tool (leave empty to use your Discord username).",
        default: ""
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
                <Button onClick={() => handleSubmit()}>Start AIDS</Button>
            </div>
        </ModalFooter>
    </ModalRoot>;
}

function ApiButton({ iconForeground, hideTooltips, nameplate }: UserAreaRenderProps) {
    const [pending, setPending] = useState(false);
    const apiHost = settings.store.apiHost.trim();
    const apiPort = settings.store.apiPort;
    const apiKey = settings.store.apiKey.trim();
    const apiTab = settings.store.apiTab.trim();
    const liveSync = settings.store.liveSync;
    const cooldownKey = getCooldownKey(apiHost || DEFAULT_API_HOST, Number.isInteger(apiPort) ? apiPort : DEFAULT_API_PORT, apiTab || "tab1");
    const [cooldownRemaining, setCooldownRemaining] = useState(() => getRemainingSeconds(cooldownKey));

    useEffect(() => {
        setCooldownRemaining(getRemainingSeconds(cooldownKey));
    }, [cooldownKey]);

    useEffect(() => {
        if (!active || !liveSync || !apiKey) return;
        ensureLiveSyncTimer();
        void syncLiveState(false);
    }, [apiHost, apiPort, apiKey, liveSync]);

    useEffect(() => {
        if (!active || !Native?.getCooldown || !apiKey || !apiTab || !apiHost || /[\s\\/?#@]/.test(apiHost)
            || !Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) return;
        let cancelled = false;
        let parsedUrl: URL;
        try {
            const urlHost = apiHost.includes(":") && !apiHost.startsWith("[") ? `[${apiHost}]` : apiHost;
            parsedUrl = new URL(`http://${urlHost}:${apiPort}/v1/cooldown`);
        } catch {
            return;
        }
        const key = getCooldownKey(parsedUrl.hostname, Number(parsedUrl.port || 80), apiTab);
        void Native.getCooldown({
            host: parsedUrl.hostname,
            port: Number(parsedUrl.port || 80),
            apiKey,
            tab: apiTab
        }).then(res => {
            if (cancelled || !active || !res.ok) return;
            const until = extractCooldownUntil(res.data);
            if (until != null) {
                cooldowns.set(key, until);
                setCooldownRemaining(getRemainingSeconds(key));
            } else {
                cooldowns.delete(key);
                setCooldownRemaining(0);
            }
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [apiHost, apiPort, apiKey, apiTab]);

    useEffect(() => {
        if (cooldownRemaining <= 0) return;
        const timer = setInterval(() => {
            setCooldownRemaining(getRemainingSeconds(cooldownKey));
        }, 1000);
        return () => clearInterval(timer);
    }, [cooldownKey, cooldownRemaining > 0]);

    function applyCooldownFromData(key: string, data: unknown): number {
        const until = extractCooldownUntil(data);
        if (until != null) {
            cooldowns.set(key, until);
            const remaining = getRemainingSeconds(key);
            setCooldownRemaining(remaining);
            return remaining;
        }
        return 0;
    }

    async function sendOpenRequest(apiUrl: URL, keyToken: string, tab: string, variables: Record<string, string>, apfel: string, birne: string) {
        if (!active || currentRequest || !Native?.openLink) return;
        const key = getCooldownKey(apiUrl.hostname, Number(apiUrl.port || 80), tab);
        if (getRemainingSeconds(key) > 0) return;
        const requestId = `${Date.now()}-${++requestCounter}`;
        currentRequest = requestId;
        setPending(true);

        try {
            const channelId = RTCConnectionStore.getChannelId() ?? SelectedChannelStore.getVoiceChannelId() ?? undefined;
            const meta = resolveChannelMeta(channelId);
            const response = await Native.openLink(requestId, {
                host: apiUrl.hostname,
                port: Number(apiUrl.port || 80),
                apiKey: keyToken,
                tab,
                user: resolveUserLabel(),
                channelId: meta.channelId,
                channelName: meta.channelName,
                guildName: meta.guildName,
                variables: {
                    ...variables,
                    apfel,
                    birne
                }
            });
            if (!active || currentRequest !== requestId) return;
            const remaining = applyCooldownFromData(key, response.data);
            if (!response.ok) {
                let message = "API request failed. Check host, port, connectivity, and your browser before clicking again.";
                if (response.status === 429)
                    message = remaining > 0 ? `Cooldown active (${remaining}s remaining).` : "Cooldown active. Wait before starting AIDS again.";
                else if (response.error === "timeout")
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
            showToast("AIDS started", Toasts.Type.SUCCESS);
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
        const currentRemaining = getRemainingSeconds(cooldownKey);
        if (currentRemaining > 0) {
            setCooldownRemaining(currentRemaining);
            showToast(`Cooldown active (${currentRemaining}s remaining).`, Toasts.Type.FAILURE);
            return;
        }
        if (!Native?.openLink || !Native.cancelOpen) {
            showToast("Native API module is missing. Restart Discord completely.", Toasts.Type.FAILURE);
            return;
        }
        if (!apiKey || !apiTab) {
            showToast("Enter an API key and tab in the AIDS settings.", Toasts.Type.FAILURE);
            return;
        }
        let apiUrl: URL;
        try {
            if (!apiHost || /[\s\\/?#@]/.test(apiHost) || !Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535)
                throw new Error("Invalid API host or port");
            const urlHost = apiHost.includes(":") && !apiHost.startsWith("[") ? `[${apiHost}]` : apiHost;
            apiUrl = new URL(`http://${urlHost}:${apiPort}/v1/open`);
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
        if (apiTab.toLowerCase() === "tab2") {
            openModal(modalProps => <Tab2EndpointModal
                modalProps={modalProps}
                initialIp={settings.store.customIp.trim()}
                initialPort={settings.store.customPort.trim()}
                onSubmit={(ip, port) => {
                    settings.store.customIp = ip;
                    settings.store.customPort = port;
                    void sendOpenRequest(apiUrl, apiKey, apiTab, variables, ip, port);
                }}
            />);
            return;
        }
        const snapshot = readSnapshot();
        if (snapshot.address == null || snapshot.port == null) {
            showToast(snapshot.status, Toasts.Type.FAILURE);
            return;
        }
        void sendOpenRequest(apiUrl, apiKey, apiTab, variables, snapshot.address, String(snapshot.port));
    }

    const label = pending ? "Starting AIDS..." : cooldownRemaining > 0 ? `Cooldown: ${cooldownRemaining}s` : "Start AIDS";

    return <UserAreaButton
        icon={<ApiIcon className={iconForeground} />}
        tooltipText={hideTooltips ? undefined : label}
        aria-label={pending ? "Starting AIDS" : cooldownRemaining > 0 ? `Cooldown ${cooldownRemaining} seconds` : "Start AIDS"}
        plated={nameplate != null}
        disabled={pending || cooldownRemaining > 0}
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
    flux: {
        RTC_CONNECTION_STATE() {
            if (active && settings.store.liveSync && settings.store.apiKey.trim()) {
                ensureLiveSyncTimer();
                void syncLiveState(false);
            }
        },
        VOICE_CHANNEL_SELECT() {
            if (active && settings.store.liveSync && settings.store.apiKey.trim()) {
                ensureLiveSyncTimer();
                void syncLiveState(false);
            }
        }
    },
    start() {
        active = true;
        lastLiveSignature = "";
        lastLiveSentAtMs = 0;
        Array.from(listeners).forEach(refresh => refresh());
        if (settings.store.liveSync && settings.store.apiKey.trim()) {
            ensureLiveSyncTimer();
            void syncLiveState(false);
        }
    },
    stop() {
        active = false;
        if (liveSyncTimer) {
            clearInterval(liveSyncTimer);
            liveSyncTimer = undefined;
        }
        const wasOnline = lastLiveSignature.startsWith("on|");
        lastLiveSignature = "";
        lastLiveSentAtMs = 0;
        if (wasOnline && Native?.sendLive && settings.store.apiKey.trim()) {
            void Native.sendLive({
                host: settings.store.apiHost.trim(),
                port: settings.store.apiPort,
                apiKey: settings.store.apiKey.trim(),
                active: false,
                user: resolveUserLabel()
            }).catch(() => {});
        }
        const requestId = currentRequest;
        currentRequest = undefined;
        Array.from(listeners).forEach(refresh => refresh());
        if (requestId && Native?.cancelOpen)
            void Native.cancelOpen(requestId).catch(() => logger.warn("Could not cancel the native API request."));
    }
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { HeaderBarButton } from "@api/HeaderBar";
import { DataStore } from "@api/index";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import { useTimer } from "@utils/react";
import definePlugin, { OptionType, type PluginNative } from "@utils/types";
import type { RenderModalProps } from "@vencord/discord-types";
import { findByCode, findByProps, findStoreLazy } from "@webpack";
import { Avatar, ContextMenuApi, Menu, Modal, openModal, React, showToast, TextInput, UserStore, useStateFromStores } from "@webpack/common";
import type { MouseEvent as ReactMouseEvent, SVGProps } from "react";

import type { InstanceMode, InstanceStatus, InstanceUser } from "./native";

const Native = VencordNative?.pluginHelpers?.MultiInstance as PluginNative<typeof import("./native")> | undefined;

const MultiAccountStore = findStoreLazy("MultiAccountStore");
const logger = new Logger("MultiInstance");
const cl = classNameFactory("vc-multi-instance-");

const TOKEN_IMPORTER_KEY = "TokenImporter_accounts";
const INVALID_TOKEN_STATUS = 0;
const ICON_SETTING_KEYS: Array<"showIcon"> = ["showIcon"];
const SESSION_SETTING_KEYS: Array<"blockExternalTokenAccess" | "performanceMode"> = ["blockExternalTokenAccess", "performanceMode"];
const DOMAINS = ["discord.com", "ptb.discord.com", "canary.discord.com"] as const;
const DOMAIN_LABELS: Record<DiscordDomain, string> = {
    "discord.com": "Discord",
    "ptb.discord.com": "PTB",
    "canary.discord.com": "Canary"
};
const DEFAULT_DOMAIN: DiscordDomain = "discord.com";
const DEFAULT_PROFILES: InstanceProfile[] = [{ id: "secondary", name: "Secondary Discord", domain: DEFAULT_DOMAIN }];
const ALL_INSTANCES_BUSY_ID = "__all__";

type DiscordDomain = typeof DOMAINS[number];

interface InstanceProfile {
    id: string;
    name: string;
    saveSession?: boolean;
    domain?: DiscordDomain;
    mode?: InstanceMode;
    user?: InstanceUser;
}

interface ImportedAccount {
    id: string;
    token: string;
    username: string;
    avatar: string;
}

interface SwitcherUser {
    id: string;
    username: string;
    globalName?: string | null;
    avatar?: string | null;
    discriminator?: string;
    tokenStatus?: number;
}

interface InstanceAccount {
    isNative: boolean;
    token: string;
    user: InstanceUser;
}

interface PrivateSettings {
    instances?: InstanceProfile[];
}

function getErrorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

function getAvatarUrl({ id, avatar, discriminator }: Pick<SwitcherUser, "id" | "avatar" | "discriminator">) {
    if (avatar) return `https://cdn.discordapp.com/avatars/${id}/${avatar}.webp?size=128`;

    const index = discriminator && discriminator !== "0"
        ? Number(discriminator) % 5
        : Number(BigInt(id) >> 22n) % 6;
    return `https://cdn.discordapp.com/embed/avatars/${index}.png`;
}

function discordToken(userId: string): string {
    return findByProps("getToken", "encryptAndStoreTokens")?.getToken?.(userId) ?? "";
}

export function getAccounts(imported: ImportedAccount[], currentUserId?: string) {
    const accounts = new Map<string, InstanceAccount>();

    for (const user of MultiAccountStore.getUsers() as SwitcherUser[]) {
        if (user.id === currentUserId) continue;

        accounts.set(user.id, {
            isNative: true,
            token: user.tokenStatus === INVALID_TOKEN_STATUS ? "" : discordToken(user.id),
            user: { id: user.id, username: user.username, globalName: user.globalName, avatarUrl: getAvatarUrl(user) }
        });
    }

    for (const { id, token, username, avatar } of imported) {
        if (id === currentUserId) continue;

        const known = accounts.get(id);
        if (known) known.token ||= token;
        else accounts.set(id, { isNative: false, token, user: { id, username, avatarUrl: avatar } });
    }

    return accounts;
}

export async function switchAccount({ isNative, token, user: { id } }: InstanceAccount): Promise<boolean> {
    try {
        if (isNative && discordToken(id)) {
            const discordSwitch = findByCode("MULTI_ACCOUNT_SWITCH_START", ".switchAccountToken(");
            if (typeof discordSwitch === "function") {
                await discordSwitch(id);
                return await waitForUserSwitch(id);
            }
        }

        const auth = findByProps("switchAccountToken", "loginToken");
        if (!token || typeof auth?.switchAccountToken !== "function") return false;

        await auth.switchAccountToken(token);
        return await waitForUserSwitch(id);
    } catch (error) {
        logger.error("Switching accounts failed", error);
        return false;
    }
}

async function waitForUserSwitch(userId: string) {
    for (let waited = 0; waited < 15000; waited += 100) {
        if (UserStore.getCurrentUser()?.id === userId) return true;
        await new Promise(resolve => setTimeout(resolve, 100));
    }

    return false;
}

function isDomain(value: unknown): value is DiscordDomain {
    return typeof value === "string" && DOMAINS.includes(value as DiscordDomain);
}

function getDomain(profile: InstanceProfile) {
    return profile.domain ?? DEFAULT_DOMAIN;
}

function isInstanceUser(value: unknown): value is InstanceUser {
    return typeof value === "object" &&
        value !== null &&
        "id" in value &&
        "username" in value &&
        "avatarUrl" in value &&
        typeof value.id === "string" &&
        typeof value.username === "string" &&
        typeof value.avatarUrl === "string" &&
        (!("globalName" in value) || typeof value.globalName === "string" || value.globalName == null);
}

function isProfile(value: unknown): value is InstanceProfile {
    return typeof value === "object" &&
        value !== null &&
        "id" in value &&
        "name" in value &&
        typeof value.id === "string" &&
        typeof value.name === "string" &&
        (!("saveSession" in value) || typeof value.saveSession === "boolean") &&
        (!("domain" in value) || isDomain(value.domain)) &&
        (!("mode" in value) || value.mode === "detached" || value.mode === "grouped") &&
        (!("user" in value) || isInstanceUser(value.user)) &&
        /^[a-z0-9_-]{1,32}$/i.test(value.id) &&
        value.name.trim().length > 0;
}

function getProfiles(value: unknown) {
    if (!Array.isArray(value)) return DEFAULT_PROFILES;

    const seen = new Set<string>();
    const profiles = value
        .filter(isProfile)
        .map(profile => ({
            id: profile.id.toLowerCase(),
            name: profile.name.trim(),
            saveSession: profile.saveSession,
            domain: getDomain(profile),
            mode: profile.mode ?? "detached",
            user: profile.user
        }))
        .filter(profile => {
            if (seen.has(profile.id)) return false;
            seen.add(profile.id);
            return true;
        });

    return profiles.length ? profiles : DEFAULT_PROFILES;
}

function shouldSaveSession(profile: InstanceProfile) {
    if (settings.store.blockExternalTokenAccess) return false;

    return profile.saveSession ?? settings.store.saveSessionsByDefault;
}

function makeProfileId(name: string, profiles: InstanceProfile[]) {
    const base = name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 24) || "instance";

    const used = new Set(profiles.map(profile => profile.id));
    let id = base;
    let suffix = 2;

    while (used.has(id)) {
        id = `${base}-${suffix}`.slice(0, 32);
        suffix++;
    }

    return id;
}

export function MultiInstanceIcon({ width = 20, height = 20, className }: SVGProps<SVGSVGElement> & { size?: string; }) {
    return (
        <svg className={className} width={width} height={height} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M4 5a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v1h-2V5a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h1v2H7a3 3 0 0 1-3-3V5Z" />
            <path d="M10 11a3 3 0 0 1 3-3h4a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-4a3 3 0 0 1-3-3v-6Zm3-1a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1h-4Z" />
            <path d="M7 18h2v2H7a5 5 0 0 1-5-5v-2h2v2a3 3 0 0 0 3 3ZM20 6h2v2h-2V6Zm0-2V2h-2v2h2Zm-4 0V2h-2v2h2Z" />
        </svg>
    );
}

function InstanceAvatar({ user }: { user?: InstanceUser; }) {
    if (user) {
        return <Avatar src={user.avatarUrl} size="SIZE_48" aria-label={user.username} />;
    }

    return (
        <div className={cl("avatar-placeholder")}>
            <MultiInstanceIcon width={24} height={24} />
        </div>
    );
}

async function reportCurrentInstanceUser() {
    if (!Native) return;

    const user = UserStore.getCurrentUser();
    await Native.reportInstanceUser(user ? {
        id: user.id,
        username: user.username,
        globalName: user.globalName,
        avatarUrl: getAvatarUrl(user)
    } : null);
}

function saveProfiles(profiles: InstanceProfile[]) {
    settings.store.instances = profiles;
}

function MultiInstanceSettingsButton() {
    return (
        <Button size="small" variant="secondary" onClick={openMultiInstanceModal}>
            {t("Open Multi Instance")}
        </Button>
    );
}

const settings = definePluginSettings({
    showIcon: {
        type: OptionType.BOOLEAN,
        description: "Show the Multi Instance icon in the header bar.",
        default: true
    },
    saveSessionsByDefault: {
        type: OptionType.BOOLEAN,
        description: "Save sessions for new instances by default.",
        default: true
    },
    blockExternalTokenAccess: {
        type: OptionType.BOOLEAN,
        description: "Use protected temporary sessions and clear saved login data before opening an instance.",
        default: false
    },
    performanceMode: {
        type: OptionType.BOOLEAN,
        description: "Throttle background instances to reduce CPU usage.",
        default: false
    },
    openManager: {
        type: OptionType.COMPONENT,
        component: MultiInstanceSettingsButton,
        default: null
    }
}).withPrivateSettings<PrivateSettings>();

function MultiInstanceModal({ rootProps }: { rootProps: RenderModalProps; }) {
    const currentUser = useStateFromStores([UserStore], () => UserStore.getCurrentUser());
    const { blockExternalTokenAccess, performanceMode } = settings.use(SESSION_SETTING_KEYS);
    const [profiles, setProfiles] = React.useState(() => getProfiles(settings.plain.instances));
    const [imported, setImported] = React.useState<ImportedAccount[]>([]);
    const profilesRef = React.useRef(profiles);
    const [instances, setInstances] = React.useState<InstanceStatus[]>([]);
    const [busyId, setBusyId] = React.useState<string | null>(null);
    const [newName, setNewName] = React.useState("");
    const [editingId, setEditingId] = React.useState<string | null>(null);
    const [editingName, setEditingName] = React.useState("");
    const refreshTick = useTimer({ interval: 1000 });

    const refreshInstances = React.useCallback(async () => {
        if (!Native) {
            setInstances([]);
            return;
        }

        const openInstances = await Native.getOpenInstances().catch((): InstanceStatus[] => []);
        setInstances(openInstances);

        let changed = false;
        const nextProfiles = profilesRef.current.map(profile => {
            const user = openInstances.find(instance => instance.id === profile.id)?.user;
            if (
                !user ||
                profile.user?.id === user.id &&
                profile.user.username === user.username &&
                profile.user.globalName === user.globalName &&
                profile.user.avatarUrl === user.avatarUrl
            ) return profile;

            changed = true;
            return { ...profile, user };
        });

        if (changed) {
            profilesRef.current = nextProfiles;
            setProfiles(nextProfiles);
            saveProfiles(nextProfiles);
        }
    }, []);

    React.useEffect(() => {
        void refreshInstances();
    }, [refreshInstances, refreshTick]);

    React.useEffect(() => {
        void DataStore.get<ImportedAccount[]>(TOKEN_IMPORTER_KEY).then(accounts => setImported(accounts ?? []));
    }, []);

    const accounts = getAccounts(imported, currentUser?.id);
    const rows: InstanceProfile[] = [
        ...[...accounts.values()].map(({ user }) => profiles.find(({ id }) => id === user.id) ?? { id: user.id, name: user.globalName ?? user.username }),
        ...profiles.filter(({ id }) => !accounts.has(id))
    ];

    function changeProfiles(change: (profiles: InstanceProfile[]) => InstanceProfile[]) {
        const nextProfiles = change(profilesRef.current);
        profilesRef.current = nextProfiles;
        setProfiles(nextProfiles);
        saveProfiles(nextProfiles);
    }

    function updateProfile(profile: InstanceProfile, patch: Partial<Pick<InstanceProfile, "name" | "saveSession" | "domain" | "mode" | "user">>) {
        changeProfiles(profiles => profiles.some(({ id }) => id === profile.id)
            ? profiles.map(current => current.id === profile.id ? { ...current, ...patch } : current)
            : [...profiles, { ...profile, ...patch }]);
    }

    async function openInstance(profile: InstanceProfile, mode: InstanceMode = profile.mode ?? "detached") {
        if (!Native) {
            showToast({ text: t("Multi Instance needs the Moggcord desktop app to open windows."), variant: "critical" });
            return;
        }

        setBusyId(profile.id);
        updateProfile(profile, { mode });

        const saveSession = shouldSaveSession(profile);
        const result = await Native.openInstance(profile.id, profile.name, saveSession, getDomain(profile), blockExternalTokenAccess, performanceMode, mode, accounts.get(profile.id)?.token)
            .catch(error => ({ ok: false, error: getErrorMessage(error) }));

        if (result.ok) {
            showToast({ text: t("{name} opened.", { name: profile.name }), variant: "success" });
        } else {
            showToast({ text: result.error ?? t("Couldn't open {name}.", { name: profile.name }), variant: "critical" });
        }

        await refreshInstances();
        setBusyId(null);
    }

    async function closeInstance(profile: InstanceProfile) {
        if (!Native) {
            showToast({ text: t("Multi Instance needs the Moggcord desktop app to open windows."), variant: "critical" });
            return;
        }

        setBusyId(profile.id);

        const result = await Native.closeInstance(profile.id)
            .catch(error => ({ ok: false, error: getErrorMessage(error) }));

        if (result.ok) {
            showToast({ text: t("{name} closed.", { name: profile.name }), variant: "success" });
        } else {
            showToast({ text: result.error ?? t("Couldn't close {name}.", { name: profile.name }), variant: "critical" });
        }

        await refreshInstances();
        setBusyId(null);
    }

    async function closeAllInstances() {
        if (!Native) {
            showToast({ text: t("Multi Instance needs the Moggcord desktop app to open windows."), variant: "critical" });
            return;
        }

        setBusyId(ALL_INSTANCES_BUSY_ID);

        const result = await Native.closeAllInstances()
            .catch(error => ({ ok: false, error: getErrorMessage(error) }));

        if (result.ok) {
            showToast({ text: t("All Multi Instance windows closed."), variant: "success" });
        } else {
            showToast({ text: result.error ?? t("Couldn't close all Multi Instance windows."), variant: "critical" });
        }

        await refreshInstances();
        setBusyId(null);
    }

    async function clearSavedSession(profile: InstanceProfile) {
        if (!Native) {
            showToast({ text: t("Multi Instance needs the Moggcord desktop app to open windows."), variant: "critical" });
            return;
        }

        if (instances.some(instance => instance.id === profile.id)) {
            showToast({ text: t("Close this instance before clearing its saved session."), variant: "critical" });
            return;
        }

        setBusyId(profile.id);

        const result = await Native.clearSavedSession(profile.id)
            .catch(error => ({ ok: false, error: getErrorMessage(error) }));

        if (result.ok) {
            updateProfile(profile, { user: undefined });
            showToast({ text: t("Saved session of {name} cleared.", { name: profile.name }), variant: "success" });
        } else {
            showToast({ text: result.error ?? t("Couldn't clear the saved session of {name}.", { name: profile.name }), variant: "critical" });
        }

        setBusyId(null);
    }

    function addInstance() {
        const requestedName = newName.trim();

        changeProfiles(profiles => {
            const name = requestedName || t("Discord instance {number}", { number: profiles.length + 1 });
            const id = makeProfileId(name, profiles);

            return [...profiles, { id, name, saveSession: settings.store.saveSessionsByDefault, domain: DEFAULT_DOMAIN, mode: "detached" }];
        });
        setNewName("");
    }

    function toggleSessionSaving(profile: InstanceProfile) {
        updateProfile(profile, { saveSession: !shouldSaveSession(profile) });
    }

    function cycleDomain(profile: InstanceProfile) {
        const currentIndex = DOMAINS.indexOf(getDomain(profile));
        const domain = DOMAINS[(currentIndex + 1) % DOMAINS.length];
        updateProfile(profile, { domain });
    }

    function startRename(profile: InstanceProfile) {
        setEditingId(profile.id);
        setEditingName(profile.name);
    }

    function saveRename(profile: InstanceProfile) {
        const name = editingName.trim();

        if (!name) {
            showToast({ text: t("Enter an instance name."), variant: "critical" });
            return;
        }

        updateProfile(profile, { name });
        setEditingId(null);
        setEditingName("");
    }

    async function quickSwitch(account: InstanceAccount) {
        setBusyId(account.user.id);

        if (await switchAccount(account)) {
            rootProps.onClose();
            return;
        }

        showToast({ text: t("Couldn't switch to {name}. Log in to that account again.", { name: account.user.username }), variant: "critical" });
        setBusyId(null);
    }

    async function removeInstance(profile: InstanceProfile) {
        if (instances.some(instance => instance.id === profile.id)) await closeInstance(profile);

        changeProfiles(profiles => profiles.filter(({ id }) => id !== profile.id));
    }

    function openInstanceMenu(event: ReactMouseEvent, profile: InstanceProfile, status?: InstanceStatus) {
        event.preventDefault();
        const isBusy = busyId === profile.id || busyId === ALL_INSTANCES_BUSY_ID;
        const account = accounts.get(profile.id);

        ContextMenuApi.openContextMenu(event, () => (
            <Menu.Menu
                navId="multi-instance-profile-menu"
                onClose={ContextMenuApi.closeContextMenu}
                aria-label={t("Options")}
            >
                <Menu.MenuItem
                    id="multi-instance-open-grouped"
                    label={t("Open grouped with Discord")}
                    disabled={!!status || isBusy}
                    action={() => void openInstance(profile, "grouped")}
                />
                <Menu.MenuItem
                    id="multi-instance-open-detached"
                    label={t("Open separate Moggcord window")}
                    disabled={!!status || isBusy}
                    action={() => void openInstance(profile, "detached")}
                />
                {status && (
                    <>
                        <Menu.MenuItem
                            id="multi-instance-focus"
                            label={t("Focus instance")}
                            disabled={isBusy}
                            action={() => void openInstance(profile, status.mode)}
                        />
                        <Menu.MenuItem
                            id="multi-instance-close"
                            label={t("Close instance")}
                            disabled={isBusy}
                            action={() => void closeInstance(profile)}
                        />
                    </>
                )}
                {account && (
                    <Menu.MenuItem
                        id="multi-instance-switch"
                        label={t("Quick switch")}
                        disabled={isBusy || !account.token}
                        action={() => void quickSwitch(account)}
                    />
                )}
                <Menu.MenuSeparator />
                <Menu.MenuItem
                    id="multi-instance-rename"
                    label={t("Rename profile")}
                    disabled={isBusy}
                    action={() => startRename(profile)}
                />
                <Menu.MenuItem
                    id="multi-instance-session"
                    label={shouldSaveSession(profile) ? t("Use a temporary session") : t("Save this session")}
                    disabled={isBusy || !!status || blockExternalTokenAccess}
                    action={() => toggleSessionSaving(profile)}
                />
                <Menu.MenuItem
                    id="multi-instance-domain"
                    label={t("Switch to {name}", { name: DOMAIN_LABELS[DOMAINS[(DOMAINS.indexOf(getDomain(profile)) + 1) % DOMAINS.length]] })}
                    disabled={isBusy || !!status}
                    action={() => cycleDomain(profile)}
                />
                <Menu.MenuItem
                    id="multi-instance-clear"
                    label={t("Clear saved session")}
                    disabled={isBusy || !!status}
                    action={() => void clearSavedSession(profile)}
                />
                <Menu.MenuItem
                    id="multi-instance-remove"
                    label={t("Remove profile")}
                    color="danger"
                    disabled={isBusy || profiles.length === 1 || !!account}
                    action={() => void removeInstance(profile)}
                />
            </Menu.Menu>
        ));
    }

    return (
        <Modal
            {...rootProps}
            size="xl"
            title={t("Multi Instance Studio")}
            subtitle={t("Click Open to start or focus a window. Right click a row for grouped, separate and more options.")}
        >
            <div className={cl("body")}>
                {!Native && (
                    <div className={cl("warning")}>
                        {t("Multi Instance needs the Moggcord desktop app to open windows.")}
                    </div>
                )}

                <div className={cl("hero")}>
                    <div className={cl("current")}>
                        {currentUser
                            ? <Avatar src={currentUser.getAvatarURL(null, 128, false)} size="SIZE_48" aria-label={currentUser.username} />
                            : <InstanceAvatar />}
                        <div>
                            <span className={cl("kicker")}>{t("Active account")}</span>
                            <strong>{currentUser?.globalName ?? currentUser?.username ?? t("Connecting...")}</strong>
                            <span className={cl("current-handle")}>{currentUser ? `@${currentUser.username}` : t("Waiting for Discord account")}</span>
                        </div>
                        <span className={cl("active-badge")}>{t("Active")}</span>
                    </div>
                    <div className={cl("stats")}>
                        <div><strong>{rows.length}</strong><span>{t("Profiles")}</span></div>
                        <div><strong>{instances.length}</strong><span>{t("Running")}</span></div>
                    </div>
                </div>

                <div className={cl("modes")}>
                    <div className={cl("mode-card")}>
                        <div className={cl("mode-icon")}><MultiInstanceIcon /></div>
                        <div className={cl("mode-copy")}>
                            <strong>{t("Grouped instance")}</strong>
                            <span>{t("Stays in Discord's taskbar group and still has its own login.")}</span>
                        </div>
                    </div>
                    <div className={cl("mode-card")}>
                        <div className={cl("mode-icon")}><MultiInstanceIcon /></div>
                        <div className={cl("mode-copy")}>
                            <strong>{t("Separate Moggcord window")}</strong>
                            <span>{t("Gets its own place in the taskbar and the Moggcord icon.")}</span>
                        </div>
                    </div>
                </div>

                {blockExternalTokenAccess && (
                    <div className={cl("warning")}>
                        {t("Token protection is enabled. Every alt will use a protected temporary session.")}
                    </div>
                )}

                <div className={cl("toolbar")}>
                    <div className={cl("toolbar-copy")}>
                        <strong>{t("Other accounts")}</strong>
                        <span>{t("Your accounts from Discord and TokenImporter open without logging in again.")}</span>
                    </div>
                    <div className={cl("toolbar-actions")}>
                        <Button size="small" variant="secondary" onClick={() => void refreshInstances()}>
                            {t("Refresh")}
                        </Button>
                        <Button
                            size="small"
                            variant="secondary"
                            disabled={!instances.length || busyId === ALL_INSTANCES_BUSY_ID}
                            onClick={() => void closeAllInstances()}
                        >
                            {t("Close all")}
                        </Button>
                    </div>
                </div>

                <div className={cl("list")}>
                    {rows.map(profile => {
                        const account = accounts.get(profile.id);
                        const status = instances.find(instance => instance.id === profile.id);
                        const isOpen = !!status;
                        const isBusy = busyId === profile.id || busyId === ALL_INSTANCES_BUSY_ID;
                        const saveSession = shouldSaveSession(profile);
                        const domain = getDomain(profile);
                        const isEditing = editingId === profile.id;
                        const sessionLabel = blockExternalTokenAccess ? t("Protected temporary session") : saveSession ? t("Saved session") : t("Temporary session");
                        const mode = status?.mode ?? profile.mode ?? "detached";
                        const user = status?.user ?? profile.user ?? account?.user;

                        return (
                            <div
                                className={cl("row", { "row-open": isOpen })}
                                key={profile.id}
                                onContextMenu={event => openInstanceMenu(event, profile, status)}
                            >
                                <div className={cl("row-info")}>
                                    <div className={cl("avatar")}>
                                        <InstanceAvatar user={user} />
                                        <span className={cl("dot", { "dot-open": isOpen })} />
                                    </div>
                                    <div className={cl("profile")}>
                                        {isEditing ? (
                                            <div className={cl("rename")}>
                                                <div className={cl("rename-input")}>
                                                    <TextInput
                                                        value={editingName}
                                                        placeholder={t("Instance name")}
                                                        onChange={setEditingName}
                                                    />
                                                </div>
                                                <Button size="small" variant="positive" disabled={isBusy} onClick={() => saveRename(profile)}>
                                                    {t("Save")}
                                                </Button>
                                                <Button size="small" variant="secondary" disabled={isBusy} onClick={() => setEditingId(null)}>
                                                    {t("Cancel")}
                                                </Button>
                                            </div>
                                        ) : (
                                            <>
                                                <span className={cl("kicker")}>{account && profile.name === (account.user.globalName ?? account.user.username) ? t("Your account") : profile.name}</span>
                                                <div className={cl("name")}>{user?.globalName ?? user?.username ?? t("Ready for login")}</div>
                                            </>
                                        )}
                                        <div className={cl("id")}>
                                            {user ? `@${user.username}` : t("Profile {name}", { name: profile.id })}
                                        </div>
                                        <div className={cl("tags")}>
                                            {account && <span>{account.token ? account.isNative ? t("From Discord") : t("From TokenImporter") : t("Login needed")}</span>}
                                            <span>{DOMAIN_LABELS[domain]}</span>
                                            <span>{sessionLabel}</span>
                                            <span>{mode === "grouped" ? t("Grouped") : t("Separate")}</span>
                                        </div>
                                    </div>
                                </div>
                                <div className={cl("actions")}>
                                    <Button size="small" variant="positive" disabled={isBusy || isEditing} onClick={() => void openInstance(profile, mode)}>
                                        {isOpen ? t("Focus") : t("Open")}
                                    </Button>
                                    <Button size="small" variant="secondary" disabled={isBusy} onClick={event => openInstanceMenu(event, profile, status)}>
                                        {t("Options")}
                                    </Button>
                                </div>
                            </div>
                        );
                    })}
                </div>

                <div className={cl("add")}>
                    <div>
                        <strong>{t("Create an alt profile")}</strong>
                        <span>{t("Log in once in its window. Its login stays separate from every other profile.")}</span>
                    </div>
                    <div className={cl("add-controls")}>
                        <div className={cl("add-input")}>
                            <TextInput
                                value={newName}
                                placeholder={t("Profile name")}
                                onChange={setNewName}
                            />
                        </div>
                        <Button size="small" variant="positive" onClick={addInstance}>
                            {t("Add profile")}
                        </Button>
                    </div>
                </div>
            </div>
        </Modal>
    );
}

export function openMultiInstanceModal() {
    openModal(props => <MultiInstanceModal rootProps={props} />);
}

function MultiInstanceButton() {
    const { showIcon } = settings.use(ICON_SETTING_KEYS);
    if (!showIcon) return null;

    return (
        <HeaderBarButton
            icon={MultiInstanceIcon}
            tooltip={t("Multi Instance")}
            onClick={openMultiInstanceModal}
        />
    );
}

const MultiInstanceButtonWithBoundary = ErrorBoundary.wrap(MultiInstanceButton, { noop: true });

export default definePlugin({
    name: "MultiInstance",
    description: "Opens more Discord windows, each with its own account.",
    authors: [{ name: "Moggcord", id: 0n }, { name: "irritably", id: 928787166916640838n }],
    dependencies: ["HeaderBarAPI"],
    enabledByDefault: true,
    settings,
    headerBarButton: {
        icon: MultiInstanceIcon,
        render: () => <MultiInstanceButtonWithBoundary />,
        priority: 9
    },
    start() {
        void reportCurrentInstanceUser();
    },
    flux: {
        async CONNECTION_OPEN() {
            await reportCurrentInstanceUser();
        },
        async CURRENT_USER_UPDATE() {
            await reportCurrentInstanceUser();
        }
    },
    toolboxActions: {
        "Open Multi Instance"() { openMultiInstanceModal(); }
    }
});

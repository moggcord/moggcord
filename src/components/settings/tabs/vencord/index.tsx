/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./VencordTab.css";

import { isStealthModeEnabled, toggleStealthMode } from "@api/HeaderBar";
import { openNotificationLogModal } from "@api/Notifications/notificationLog";
import { plugins } from "@api/PluginManager";
import { IS_SAFE_MODE, restartInSafeMode } from "@api/SafeMode";
import { useSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Divider } from "@components/Divider";
import { Flex } from "@components/Flex";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { LogIcon, OwnerCrownIcon, PaintbrushIcon, PlanetIcon, RestartIcon, SafetyIcon } from "@components/Icons";
import { Notice } from "@components/Notice";
import { Paragraph } from "@components/Paragraph";
import { restartNormally } from "@components/safeMode";
import { openPluginModal, SettingsTab, wrapTab } from "@components/settings";
import { QuickAction, QuickActionCard } from "@components/settings/QuickAction";
import { IS_MAC, IS_WINDOWS } from "@utils/constants";
import { classNameFactory } from "@utils/css";
import { t } from "@utils/i18n";
import { Margins } from "@utils/margins";
import { identity } from "@utils/misc";
import { relaunch } from "@utils/native";
import { React, Select, UserStore } from "@webpack/common";

import DeveloperTeam from "./DeveloperTeam";
import { openNotificationSettingsModal } from "./NotificationSettings";
import ServerBanner from "./ServerBanner";

const cl = classNameFactory("vc-vencord-tab-");

function DevTeamSection() {
    const [showDevs, setShowDevs] = React.useState(false);

    return (
        <>
            <QuickActionCard>
                <QuickAction
                    Icon={LogIcon}
                    text={t("Notification Log")}
                    action={openNotificationLogModal}
                />
                <QuickAction
                    Icon={PaintbrushIcon}
                    text={t("Edit QuickCSS")}
                    action={() => VencordNative.quickCss.openEditor()}
                />
                {!IS_WEB && (
                    <QuickAction
                        Icon={RestartIcon}
                        text={t("Relaunch Discord")}
                        action={relaunch}
                    />
                )}
                {!IS_WEB && (
                    <QuickAction
                        Icon={SafetyIcon}
                        text={IS_SAFE_MODE ? t("Restart normally") : t("Restart in safe mode")}
                        action={IS_SAFE_MODE ? restartNormally : restartInSafeMode}
                    />
                )}
                <QuickAction
                    Icon={OwnerCrownIcon}
                    text={t("Developer Team")}
                    action={() => setShowDevs(!showDevs)}
                />
                <QuickAction
                    Icon={PlanetIcon}
                    text={t("Mogged Site")}
                    action={() => window.open("https://moggcord.cc", "_blank")}
                />
            </QuickActionCard>

            {showDevs && <DeveloperTeam />}
        </>
    );
}

type KeysOfType<Object, Type> = {
    [K in keyof Object]: Object[K] extends Type ? K : never;
}[keyof Object];

function useStealthActive() {
    const [active, setActive] = React.useState(isStealthModeEnabled);
    React.useEffect(() => {
        const handler = () => setActive(isStealthModeEnabled());
        window.addEventListener("moggcord-stealth-change", handler);
        return () => window.removeEventListener("moggcord-stealth-change", handler);
    }, []);
    return active;
}

function StealthModeSection() {
    const enabled = useStealthActive();

    return (
        <>
            <Heading className={Margins.top20}>{t("Stealth Mode")}</Heading>
            <Paragraph className={Margins.bottom16}>
                {enabled
                    ? t("Stealth mode is enabled — all Moggcord visual elements are hidden. Shortcut: Ctrl+Shift+H")
                    : t("Hides all Moggcord visual elements (icons, buttons, context menus) without disabling plugins. Shortcut: Ctrl+Shift+H")}
            </Paragraph>
            <Button
                onClick={toggleStealthMode}
                variant={enabled ? "secondary" : "primary"}
            >
                {enabled ? t("Disable Stealth Mode") : t("Enable Stealth Mode")}
            </Button>
        </>
    );
}

function StealthModeButton() {
    const enabled = useStealthActive();

    return (
        <Button
            onClick={toggleStealthMode}
            variant={enabled ? "dangerPrimary" : "primary"}
        >
            {enabled ? t("✓ Stealth Mode Enabled — Click to disable") : t("Enable Stealth Mode")}
        </Button>
    );
}

function EquicordSettings() {
    const settings = useSettings();
    const stealthActive = useStealthActive();

    const needsVibrancySettings = IS_DISCORD_DESKTOP && IS_MAC;

    const user = UserStore?.getCurrentUser();

    const Switches: Array<false | {
        key: KeysOfType<typeof settings, boolean>;
        title: string;
        description?: string;
        restartRequired?: boolean;
        warning: { enabled: boolean; message?: string; };
    }>
        = [
            {
                key: "useQuickCss",
                title: t("Enable Custom CSS"),
                description: t("Load custom CSS from the QuickCSS editor. This allows you to customize Discord's appearance with your own styles."),
                restartRequired: true,
                warning: { enabled: false },
            },
            !IS_WEB && {
                key: "enableReactDevtools",
                title: t("Enable React Developer Tools"),
                description: t("Enable the React Developer Tools extension for debugging Discord's React components. Useful for plugin development."),
                restartRequired: true,
                warning: { enabled: false },
            },
            (!IS_WEB && !IS_DISCORD_DESKTOP || !IS_WINDOWS) && {
                key: "mainWindowFrameless",
                title: t("Disable the Main Window Frame"),
                description: t("Remove the native window frame for a cleaner look. You can still move the window by dragging the title bar area."),
                restartRequired: true,
                warning: { enabled: false },
            },
            !IS_WEB &&
            (!IS_DISCORD_DESKTOP || !IS_WINDOWS
                ? {
                    key: "frameless",
                    title: t("Disable All Window Frames"),
                    description: t("Remove the native window frame for a cleaner look. You can still move the window by dragging the title bar area."),
                    restartRequired: true,
                    warning: { enabled: false },
                }
                : {
                    key: "winNativeTitleBar",
                    title: t("Use Windows' native title bar instead of Discord's custom one"),
                    description: t("Replace Discord's custom title bar with the standard Windows title bar. This may improve compatibility with some window management tools."),
                    restartRequired: true,
                    warning: { enabled: false },
                }
            ),

            !IS_WEB && {
                key: "transparent",
                title: t("Enable Window Transparency"),
                description: t("Make the Discord window transparent. A theme that supports transparency is required or this will do nothing."),
                restartRequired: true,
                warning: {
                    enabled: true,
                    message: IS_WINDOWS
                        ? t("This will stop the window from being resizable and prevents you from snapping the window to screen edges.")
                        : t("This will stop the window from being resizable."),
                },
            },
            IS_DISCORD_DESKTOP && {
                key: "disableMinSize",
                title: t("Disable Minimum Window Size"),
                description: t("Allow the Discord window to be resized smaller than its default minimum size. Useful for tiling window managers or small screens."),
                restartRequired: true,
                warning: { enabled: false },
            },
            !IS_WEB &&
            IS_WINDOWS && {
                key: "winCtrlQ",
                title: t("Register Ctrl+Q as shortcut to close Discord"),
                description: t("Add Ctrl+Q as a keyboard shortcut to close Discord. This provides an alternative to Alt+F4 for quickly closing the application."),
                restartRequired: true,
                warning: { enabled: false },
            },
        ];

    return (
        <SettingsTab>

            {!stealthActive && (<>

                <ServerBanner />

                <Divider className={Margins.top20} />

                <Heading className={Margins.top16}>{t("Quick Actions")}</Heading>
                <Paragraph className={Margins.bottom16}>
                    {t("Common actions you might want to perform. These shortcuts give you quick access to frequently used features without navigating through menus.")}
                </Paragraph>

                <DevTeamSection />

                <Divider className={Margins.top20} />

                <Heading className={Margins.top20}>{t("Client Settings")}</Heading>
                <Paragraph className={Margins.bottom16}>
                    {t("Configure how Moggcord behaves and integrates with Discord. These settings affect the Discord client's appearance and behavior.")}
                </Paragraph>
                <Notice.Info className={Margins.bottom20} style={{ width: "100%" }}>
                    {t("You can customize where this settings section appears in Discord's settings menu by configuring the")}{" "}
                    <a
                        role="button"
                        onClick={() => openPluginModal(plugins.Settings)}
                        style={{ cursor: "pointer", color: "var(--text-link)" }}
                    >
                        {t("Settings Plugin")}
                    </a>.
                </Notice.Info>

                {Switches.filter((s): s is Exclude<typeof s, false> => !!s).map(
                    s => (
                        <FormSwitch
                            key={s.key}
                            value={settings[s.key]}
                            onChange={v => (settings[s.key] = v)}
                            title={s.title}
                            description={
                                s.warning.enabled ? (
                                    <>
                                        {s.description}
                                        <Notice.Warning className={Margins.top8} style={{ width: "100%" }}>
                                            {s.warning.message}
                                        </Notice.Warning>
                                    </>
                                ) : (
                                    s.description
                                )
                            }
                            hideBorder
                        />
                    ),
                )}

                {needsVibrancySettings && (
                    <>
                        <Divider className={Margins.top20} />

                        <Heading className={Margins.top20}>{t("Window Vibrancy")}</Heading>
                        <Paragraph className={Margins.bottom16}>
                            {t("Customize the macOS window vibrancy effect. This controls the blur and transparency style of the Discord window. Changes require a restart to take effect.")}
                        </Paragraph>
                        <Select
                            className={Margins.bottom20}
                            placeholder={t("Window vibrancy style")}
                            options={[
                                // Sorted from most opaque to most transparent
                                {
                                    label: t("No vibrancy"),
                                    value: undefined,
                                },
                                {
                                    label: t("Under Page (window tinting)"),
                                    value: "under-page",
                                },
                                {
                                    label: t("Content"),
                                    value: "content",
                                },
                                {
                                    label: t("Window"),
                                    value: "window",
                                },
                                {
                                    label: t("Selection"),
                                    value: "selection",
                                },
                                {
                                    label: t("Titlebar"),
                                    value: "titlebar",
                                },
                                {
                                    label: t("Header"),
                                    value: "header",
                                },
                                {
                                    label: t("Sidebar"),
                                    value: "sidebar",
                                },
                                {
                                    label: t("Tooltip"),
                                    value: "tooltip",
                                },
                                {
                                    label: t("Menu"),
                                    value: "menu",
                                },
                                {
                                    label: t("Popover"),
                                    value: "popover",
                                },
                                {
                                    label: t("Fullscreen UI (transparent but slightly muted)"),
                                    value: "fullscreen-ui",
                                },
                                {
                                    label: t("HUD (Most transparent)"),
                                    value: "hud",
                                },
                            ]}
                            select={v => (settings.macosVibrancyStyle = v)}
                            isSelected={v => settings.macosVibrancyStyle === v}
                            serialize={identity}
                        />
                    </>
                )}

                <Divider className={Margins.top20} />

                <Heading className={Margins.top20}>{t("Notifications")}</Heading>
                <Paragraph className={Margins.bottom16}>
                    {t("Configure how Moggcord handles notifications. You can customize when and how you receive alerts, or view a history of past notifications.")}
                </Paragraph>

                <Flex gap="16px">
                    <Button onClick={openNotificationSettingsModal}>
                        {t("Notification Settings")}
                    </Button>
                    <Button variant="secondary" onClick={openNotificationLogModal}>
                        {t("View Notification Log")}
                    </Button>
                </Flex>

            </>)}

            <Divider className={Margins.top20} />

            <Heading className={Margins.top20}>{t("Stealth Mode")}</Heading>
            <Paragraph className={Margins.bottom16}>
                {t("Hides all Moggcord visual elements without disabling plugins. Shortcut: Ctrl+Shift+H")}
            </Paragraph>
            <StealthModeButton />

        </SettingsTab>
    );
}

export default wrapTab(EquicordSettings, "Moggcord Settings");

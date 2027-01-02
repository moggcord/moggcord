/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { t } from "@utils/i18n";
import definePlugin from "@utils/types";
import { GuildFolder } from "@vencord/discord-types";
import { UserNotificationSetting } from "@vencord/discord-types/enums";
import { findByPropsLazy } from "@webpack";
import { Menu, showToast, SortedGuildStore, UserGuildSettingsStore, useStateFromStores } from "@webpack/common";

const { updateGuildNotificationSettings } = findByPropsLazy("updateGuildNotificationSettings");

const muteFolder = (muteValue: boolean, folder: GuildFolder) => {
    let guildsMuted = 0;
    folder.guildIds.forEach(guildId => {
        if (UserGuildSettingsStore.isMuted(guildId) !== muteValue) {
            updateGuildNotificationSettings(guildId, { muted: muteValue });
            guildsMuted += 1;
        }
    });
    showToast({
        text: muteValue ? t("Muted {count} servers.", { count: guildsMuted }) : t("Unmuted {count} servers.", { count: guildsMuted }),
        variant: guildsMuted > 0 ? "success" : "default"
    });
};

const notificationLabels = {
    [UserNotificationSetting.ALL_MESSAGES]: "All Messages",
    [UserNotificationSetting.ONLY_MENTIONS]: "Only @mentions",
    [UserNotificationSetting.NO_MESSAGES]: "Nothing"
};

const notificationSettingsContext: NavContextMenuPatchCallback = (children, { folderId }: { folderId?: number; }) => {
    if (folderId) {
        const folder: GuildFolder = SortedGuildStore.getGuildFolderById(folderId);

        children.push(
            <Menu.MenuSeparator />,
        );
        if (folder.guildIds.find(guildId => !UserGuildSettingsStore.isMuted(guildId))) {
            children.push(
                <Menu.MenuItem
                    id="vc-folderNotifications-muteFolder"
                    label={t("Mute Folder")}
                    action={() => { muteFolder(true, folder); }}
                />
            );
        }
        if (folder.guildIds.find(guildId => UserGuildSettingsStore.isMuted(guildId))) {
            children.push(
                <Menu.MenuItem
                    id="vc-folderNotifications-unmuteFolder"
                    label={t("Unmute Folder")}
                    action={() => { muteFolder(false, folder); }}
                />
            );
        }

        const folderSettings = useStateFromStores([SortedGuildStore, UserGuildSettingsStore], () => {
            const ids: string[] = SortedGuildStore.getGuildFolderById(folderId)?.guildIds;

            const first = {
                notifSetting: UserGuildSettingsStore.getMessageNotifications(ids[0]),
                suppressEveryone: UserGuildSettingsStore.isSuppressEveryoneEnabled(ids[0]),
                suppressRoles: UserGuildSettingsStore.isSuppressRolesEnabled(ids[0])
            };

            const notifSetting = ids.every(id => UserGuildSettingsStore.getMessageNotifications(id) === first.notifSetting)
                ? first.notifSetting
                : undefined;
            const suppressEveryone = ids.every(id => UserGuildSettingsStore.isSuppressEveryoneEnabled(id) === first.suppressEveryone)
                ? first.suppressEveryone
                : false;
            const suppressRoles = ids.every(id => UserGuildSettingsStore.isSuppressRolesEnabled(id) === first.suppressRoles)
                ? first.suppressRoles
                : false;

            return {
                notifSetting: notifSetting,
                suppressEveryone: suppressEveryone,
                suppressRoles: suppressRoles
            };
        },
            [folderId]
        );

        const changeNotifSetting = (target: UserNotificationSetting) => {
            let guildsChanged = 0;
            folder.guildIds.forEach(guildId => {
                if (UserGuildSettingsStore.getMessageNotifications(guildId) !== target) {
                    updateGuildNotificationSettings(guildId, { message_notifications: target });
                    guildsChanged += 1;
                }
            });
            showToast({
                text: t("Changed the notifications of {count} servers.", { count: guildsChanged }),
                variant: guildsChanged > 0 ? "success" : "default"
            });
        };

        const toggleSuppression = (type: "everyone" | "role") => {
            const toChange = folder.guildIds.filter(id => type === "everyone"
                ? UserGuildSettingsStore.isSuppressEveryoneEnabled(id) === folderSettings.suppressEveryone
                : UserGuildSettingsStore.isSuppressRolesEnabled(id) === folderSettings.suppressRoles
            );
            const update = type === "everyone"
                ? { suppress_everyone: !folderSettings.suppressEveryone }
                : { suppress_roles: !folderSettings.suppressRoles };

            toChange.forEach(id => { updateGuildNotificationSettings(id, update); });

            showToast({
                text: t("Changed the notifications of {count} servers.", { count: toChange.length }),
                variant: toChange.length > 0 ? "success" : "default"
            });
        };

        children.push(
            <Menu.MenuItem
                id="vc-folderNotifications-notificationSettings"
                label={t("Notification Settings")}
                subtext={folderSettings.notifSetting === undefined ? "Mixed" : notificationLabels[folderSettings.notifSetting]}>
                <Menu.MenuRadioItem
                    id="vc-folderNotifications-allMessages"
                    group="notificationType"
                    label={notificationLabels[0]}
                    checked={folderSettings.notifSetting === UserNotificationSetting.ALL_MESSAGES}
                    action={() => changeNotifSetting(UserNotificationSetting.ALL_MESSAGES)} />
                <Menu.MenuRadioItem
                    id="vc-folderNotifications-onlyMentions"
                    group="notificationType"
                    label={notificationLabels[1]}
                    checked={folderSettings.notifSetting === UserNotificationSetting.ONLY_MENTIONS}
                    action={() => changeNotifSetting(UserNotificationSetting.ONLY_MENTIONS)} />
                <Menu.MenuRadioItem
                    id="vc-folderNotifications-nothing"
                    group="notificationType"
                    label={notificationLabels[2]}
                    checked={folderSettings.notifSetting === UserNotificationSetting.NO_MESSAGES}
                    action={() => changeNotifSetting(UserNotificationSetting.NO_MESSAGES)} />

                <Menu.MenuSeparator />

                <Menu.MenuCheckboxItem
                    id="vc-folderNotifications-suppressEveryone"
                    label={t("Suppress @everyone and @here")}
                    checked={folderSettings.suppressEveryone}
                    action={() => toggleSuppression("everyone")}
                />
                <Menu.MenuCheckboxItem
                    id="vc-folderNotifications-suppressRoleMentions"
                    label={t("Suppress @role mentions")}
                    checked={folderSettings.suppressRoles}
                    action={() => toggleSuppression("role")}
                />
            </Menu.MenuItem>
        );
    }
};

export default definePlugin({
    name: "FolderNotificationSettings",
    description: "Adds notification settings to folders for bulk changes",
    authors: [{ name: "rusk", id: 1143039379317719121n }],

    contextMenus: {
        "guild-context": notificationSettingsContext,
    }
});

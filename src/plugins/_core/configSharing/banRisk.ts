/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t } from "@utils/i18n";

export function getBanRisk(plugin: string) {
    switch (plugin) {
        case "AutoReact":
            return t("It reacts to messages by itself.");
        case "AutoReply":
        case "AutoResponder":
        case "WSKUploader":
            return t("It sends messages by itself.");
        case "ScheduledMessages":
            return t("It sends messages by itself at the time you set.");
        case "AntiDeleteMessage":
            return t("It sends your messages again by itself when someone deletes them.");
        case "SelfDestruct":
            return t("It deletes your messages by itself after a delay.");
        case "ClearMyMessages":
        case "MessageCleaner":
            return t("It deletes many messages in a row.");
        case "SilentDelete":
            return t("It edits and deletes many of your messages in a row.");
        case "SilentEdit":
            return t("It sends a new message and deletes the old one by itself.");
        case "DMBomb":
        case "DontLimitMe":
        case "FloodPanel":
        case "MassDM":
        case "MassMention":
            return t("It sends many messages in a row.");
        case "FileSplitter":
        case "SplitLargeMessages":
            return t("It sends several messages in a row.");
        case "AntiNickname":
            return t("It changes your nickname back by itself.");
        case "ClanSwitcher":
            return t("It changes your server tag by itself, again and again.");
        case "SpotifyLyricsStatus":
        case "StatusCycler":
            return t("It changes your status every few seconds.");
        case "AntiMoveDeco":
        case "FollowUser":
        case "WaitForSlot":
            return t("It joins voice channels by itself.");
        case "FollowMe":
            return t("It moves someone between voice channels again and again.");
        case "AutoDisconnectAndAutoMute":
            return t("It disconnects and mutes people by itself, again and again.");
        case "VoiceChatUtilities":
            return t("It moves, mutes or disconnects a whole voice channel at once.");
        case "DisconnectAllVoice":
            return t("It disconnects many people in a row.");
        case "FakeDeafen":
            return t("It tells Discord's servers you're muted or deafened when you aren't.");
        case "DoubleCall":
            return t("It connects your account to Discord a second time.");
        case "GhostClient":
            return t("It runs other accounts by itself.");
        case "SharePerms":
            return t("It runs commands for other people with your account.");
        case "LockGroup":
            return t("It removes people from a group by itself.");
        case "BulkFriendRemove":
            return t("It removes many friends in a row.");
        case "LeaveAllServers":
            return t("It leaves many servers in a row.");
        case "MuteAllServers":
            return t("It changes the settings of all your servers in a row.");
        case "SearchEverywhere":
            return t("It searches all your servers in a row.");
        case "ServerBackup":
        case "ServerCloner":
            return t("It creates many channels and roles in a row.");
        case "ExportDM":
            return t("It loads a whole conversation's history in one go.");
        case "MutualServerMembers":
            return t("It asks Discord for whole member lists.");
        case "Questify":
            return t("It can complete Quests by itself.");
        case "Experiments":
            return t("It turns on features Discord hasn't released.");
    }
}

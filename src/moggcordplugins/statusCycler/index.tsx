/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { getUserSettingLazy } from "@api/UserSettings";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType } from "@utils/types";

interface CustomStatus {
    text: string;
    emojiId: string;
    emojiName: string;
    expiresAtMs: string;
    createdAtMs: string;
}

const MIN_SECONDS = 10;
const MAX_STATUS_LENGTH = 128;
const EMOJI_RE = /^(?:<a?:(\w+):(\d+)>|((?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F)?(?:\u200D\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\uFE0F)?)*)))\s*/u;

const logger = new Logger("StatusCycler");
const CustomStatusSetting = getUserSettingLazy<CustomStatus | undefined>("status", "customStatus")!;

const settings = definePluginSettings({
    statuses: {
        type: OptionType.STRING,
        description: "Your statuses, one per line. Start a line with an emoji to use it as the status emoji",
        default: "",
        multiline: true,
        onChange: restart
    },
    rotationInterval: {
        type: OptionType.NUMBER,
        description: "Seconds between two statuses (at least 10)",
        default: 60,
        isValid: (value: number) => value >= MIN_SECONDS || "Enter at least 10 seconds.",
        onChange: restart
    }
});

let timer: ReturnType<typeof setInterval> | undefined;
let nextIndex = 0;
let before: CustomStatus | undefined;
let started = false;

export function parseStatus(line: string) {
    const [match = "", customName, customId, emoji] = EMOJI_RE.exec(line) ?? [];
    return { text: line.slice(match.length).slice(0, MAX_STATUS_LENGTH), emojiId: customId ?? "0", emojiName: customName ?? emoji ?? "" };
}

const getStatuses = () => settings.store.statuses.split("\n").map(line => line.trim()).filter(Boolean);

const setStatus = (status?: CustomStatus) => CustomStatusSetting.updateSetting(status).catch(error => logger.error("Couldn't change the status", error));

function showNext() {
    const statuses = getStatuses();
    if (!statuses.length) return;

    setStatus({ ...parseStatus(statuses[nextIndex % statuses.length]), expiresAtMs: "0", createdAtMs: String(Date.now()) });
    nextIndex = (nextIndex + 1) % statuses.length;
}

function restart() {
    if (!started) return;
    clearInterval(timer);
    nextIndex = 0;
    showNext();
    timer = setInterval(showNext, Math.max(MIN_SECONDS, settings.store.rotationInterval) * 1000);
}

export default definePlugin({
    name: "StatusCycler",
    description: "Changes your custom status by itself, one line of your list after another. Your old status comes back when you turn it off.",
    tags: ["Activity", "Utility"],
    authors: [{ name: "irritably", id: 928787166916640838n }],
    dependencies: ["UserSettingsAPI"],
    settings,

    start() {
        started = true;
        before = CustomStatusSetting.getSetting();
        restart();
    },

    stop() {
        clearInterval(timer);
        if (started && getStatuses().length) setStatus(before);
        started = false;
    }
});

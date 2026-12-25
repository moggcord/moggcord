/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isStealthModeEnabled } from "@api/HeaderBar";
import { Button } from "@components/Button";
import { classNameFactory } from "@utils/css";
import { useI18n } from "@utils/i18n";
import { isObject } from "@utils/misc";
import definePlugin from "@utils/types";
import type { Message } from "@vencord/discord-types";
import { UserStore, useState } from "@webpack/common";

import { isShareablePlugin, sortForPost } from "./config";
import { loadConfigFile } from "./discord";
import { describeConfig, isConfigFile, isFromPhone, parseConfigMessage, POST_HINT, replaceConfigText } from "./format";
import { openConfig, readConfig, showError } from "./modals";

const cl = classNameFactory("vc-config-sharing-");
const ORIGINAL = Symbol("ConfigSharing.original");

type ShownMessage = Message & { [ORIGINAL]?: Message; };

const shownMessages = new WeakMap<Message, ShownMessage>();

function findConfig({ content, attachments }: Message) {
    const text = parseConfigMessage(content);
    if (text) return text.payload.app === "mobile" ? null : { text };

    const file = isFromPhone(content) ? undefined : attachments.find(({ filename }) => isConfigFile(filename));
    return file ? { file } : null;
}

function getShownParts({ content, attachments, author }: Message): Partial<Message> | null {
    const text = parseConfigMessage(content);
    if (text) {
        const { app, on, settings } = text.payload;
        const plugins = Array.isArray(on) ? on.filter(isShareablePlugin) : [];
        const isMine = author?.id === UserStore.getCurrentUser()?.id;
        if (app !== "pc" || !plugins.length || isMine) return null;

        const changed = isObject(settings) ? settings : {};
        return { content: replaceConfigText(content, describeConfig(text.name, sortForPost(plugins, changed), Object.keys(changed).length)) };
    }

    if (!content.includes(POST_HINT)) return null;

    const others = attachments.filter(({ filename }) => !isConfigFile(filename));
    return others.length < attachments.length ? { content: content.replace(POST_HINT, "").trim(), attachments: others } : null;
}

function UseConfigButton({ message }: { message: ShownMessage; }) {
    const { t } = useI18n();
    const [busy, setBusy] = useState(false);
    const config = findConfig(message[ORIGINAL] ?? message);
    if (!config) return null;

    const use = async () => {
        setBusy(true);
        try {
            openConfig(config.text ?? readConfig(await loadConfigFile(config.file)));
        } catch (err) {
            showError(err);
        } finally {
            setBusy(false);
        }
    };

    return <Button size="small" className={cl("use")} disabled={busy} onClick={use}>{t("Use this config")}</Button>;
}

export default definePlugin({
    name: "ConfigSharing",
    description: "Shows a button on configs shared in chat.",
    authors: [{ name: "Moggcord", id: 0n }],
    required: true,

    patches: [
        {
            find: '.CUSTOM_GIFT?""',
            replacement: {
                match: /\i\.memo\(function\((\i)\)\{(?=.{0,30}message:\i,message:\{id:\i\})/,
                replace: "$&$1.message=$self.hideConfig($1.message);"
            }
        }
    ],

    renderMessageAccessory: ({ message }) => <UseConfigButton message={message} />,

    hideConfig(message: Message) {
        if (!message?.content || isStealthModeEnabled()) return message;

        const existing = shownMessages.get(message);
        if (existing) return existing;

        const parts = getShownParts(message);
        if (!parts) return message;

        const shown: ShownMessage = Object.assign(Object.create(Object.getPrototypeOf(message)), message, parts, { [ORIGINAL]: message });
        shownMessages.set(message, shown);
        return shown;
    }
});

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Notice } from "@components/Notice";
import { Paragraph } from "@components/Paragraph";
import { classNameFactory } from "@utils/css";
import { copyWithToast } from "@utils/discord";
import { t, useI18n } from "@utils/i18n";
import { Margins } from "@utils/margins";
import { promptToRestart } from "@utils/promptToRestart";
import { wordsFromCamel, wordsToTitle } from "@utils/text";
import { OptionType } from "@utils/types";
import { chooseFile, saveFile } from "@utils/web";
import type { Channel, RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal, showToast, TextArea, TextInput, Toasts, useState } from "@webpack/common";

import { getBanRisk } from "./banRisk";
import { applyConfig, type ConfigPlan, draftConfig, getCurrentValue, getOption, planConfig } from "./config";
import { type ConfigMessage, describePostError, findConfigsChannel, openChannel, postConfig, writeMessage } from "./discord";
import { CONFIG_FILE_NAME, configFile, configText, MAX_CONFIG_SIZE, MAX_MESSAGE_LENGTH, MAX_NAME_LENGTH, parseConfig, type ParsedConfig, parseObject, type SharedSettings } from "./format";

const cl = classNameFactory("vc-config-sharing-");

export const showError = (err: unknown) => showToast(err instanceof Error ? err.message : String(err), Toasts.Type.FAILURE);

function PostPreview({ content, file }: ConfigMessage) {
    if (!file) return <pre className={cl("post", "file")}>{content}</pre>;

    const [title, ...lines] = content.split("\n");
    return (
        <div className={cl("post")}>
            <Heading>{title.replace("### ", "")}</Heading>
            {lines.map(line => <Paragraph key={line} className={line.startsWith("-# ") ? cl("hint") : undefined}>{line.replace("-# ", "")}</Paragraph>)}
            <Paragraph weight="medium" className={Margins.top8}>{CONFIG_FILE_NAME}</Paragraph>
            <pre className={cl("file")}>{file}</pre>
        </div>
    );
}

function ShareModal({ channel, onClose, transitionState }: RenderModalProps & { channel: Channel; }) {
    const { t } = useI18n();
    const [name, setName] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const draft = draftConfig(name);
    const message = writeMessage(draft, channel);
    const isTooLong = !message.file && message.content.length > MAX_MESSAGE_LENGTH;
    const problem = isTooLong ? t("Your config is too long for one message, and #{channel} doesn't take files", { channel: channel.name }) : error;

    const share = async () => {
        setBusy(true);
        setError("");
        try {
            await postConfig(channel, draft.config.name, message);
            showToast(t("Shared in #{channel}", { channel: channel.name }), Toasts.Type.SUCCESS);
            openChannel(channel.id);
        } catch (err) {
            setError(describePostError(err as Error, channel.name));
            setBusy(false);
        }
    };

    return (
        <Modal
            transitionState={transitionState}
            onClose={onClose}
            size="md"
            title={t("Share in #{channel}?", { channel: channel.name })}
            subtitle={t("This is posted from your account, and everyone in the Moggcord server can see it. Lists, keys and private text, like blocked words, stay on your PC.")}
            notice={problem ? { message: problem, type: "critical" } : undefined}
            actions={[
                { text: t("Cancel"), variant: "secondary", disabled: busy, onClick: onClose },
                { text: t("Share"), variant: "primary", disabled: busy || isTooLong || !draft.config.name, loading: busy, onClick: share }
            ]}
        >
            <Heading>{t("Name your config")}</Heading>
            <TextInput value={name} onChange={setName} placeholder={t("My daily setup")} maxLength={MAX_NAME_LENGTH} disabled={busy} autoFocus />
            <Heading className={Margins.top16}>{t("This is what everyone sees")}</Heading>
            <PostPreview {...message} />
            {message.settingsLeftOut && <Paragraph className={Margins.top8}>{t("Settings are left out because the message would be too long.")}</Paragraph>}
        </Modal>
    );
}

export function openShareModal() {
    const channel = findConfigsChannel(true);
    if (!channel) return;

    try {
        draftConfig("");
    } catch (err) {
        return showError(err);
    }

    openModal(props => <ShareModal {...props} channel={channel} />);
}

function KeepModal({ onClose, transitionState }: RenderModalProps) {
    const { t } = useI18n();

    const copy = () => {
        const { text, settingsLeftOut } = configText(draftConfig(t("My config")));
        onClose();
        copyWithToast(text, text.length > MAX_MESSAGE_LENGTH
            ? t("Copied, but it's too long for one message. Save a file to send it.")
            : settingsLeftOut
                ? t("Copied without settings, which don't fit in one message. Save a file to keep them.")
                : t("Config copied. Paste it in any chat or send it to a friend."));
    };

    const save = () => {
        const data = new TextEncoder().encode(configFile(draftConfig(t("My config"))));
        onClose();
        if (IS_DISCORD_DESKTOP) DiscordNative.fileManager.saveWithDialog(data, CONFIG_FILE_NAME);
        else saveFile(new File([data], CONFIG_FILE_NAME, { type: "application/json" }));
    };

    return (
        <Modal
            transitionState={transitionState}
            onClose={onClose}
            size="sm"
            title={t("Copy or save my config")}
            subtitle={t("The text fits in any chat. The file keeps the settings of every plugin.")}
            actions={[
                { text: t("Copy the text"), variant: "secondary", onClick: copy },
                { text: t("Save a file"), variant: "primary", onClick: save }
            ]}
        />
    );
}

export function openKeepModal() {
    try {
        draftConfig("");
    } catch (err) {
        return showError(err);
    }

    openModal(props => <KeepModal {...props} />);
}

export function readConfig(text: string) {
    const config = parseConfig(text);
    if (config) return config;

    throw new Error(parseObject(text)?.settings
        ? t("This is a backup, not a config. Use Import All Settings for it.")
        : t("This isn't a Moggcord config"));
}

async function chooseConfigFile() {
    if (IS_DISCORD_DESKTOP) {
        const [file] = await DiscordNative.fileManager.openFiles({ filters: [{ name: t("Moggcord config"), extensions: ["json", "txt"] }] });
        return file && new TextDecoder().decode(file.data);
    }

    const file = await chooseFile("application/json,.json,.txt");
    return file?.text();
}

function ImportModal({ onClose, transitionState }: RenderModalProps) {
    const { t } = useI18n();
    const [text, setText] = useState("");
    const [error, setError] = useState("");

    const next = (config: string) => {
        try {
            openConfig(readConfig(config));
            onClose();
        } catch (err) {
            setError((err as Error).message);
        }
    };

    const openFile = async () => {
        const config = await chooseConfigFile();
        if (config) next(config);
    };

    return (
        <Modal
            transitionState={transitionState}
            onClose={onClose}
            size="md"
            title={t("Import a config")}
            subtitle={t("Paste a config someone shared. You see what it changes before anything happens.")}
            notice={error ? { message: error, type: "critical" } : undefined}
            actions={[
                { text: t("Open a file"), variant: "secondary", onClick: openFile },
                { text: t("Next"), variant: "primary", disabled: !text.trim(), onClick: () => next(text) }
            ]}
        >
            <TextArea value={text} onChange={setText} placeholder="🧩 **Moggcord config: …**" maxLength={MAX_CONFIG_SIZE} rows={8} autoFocus />
        </Modal>
    );
}

export const openImportModal = () => void openModal(props => <ImportModal {...props} />);

function showValue(plugin: string, key: string, value: unknown) {
    const option = getOption(plugin, key);
    if (option.type === OptionType.SELECT) return t(option.options.find(choice => choice.value === value)?.label ?? String(value));
    if (typeof value === "boolean") return value ? t("On") : t("Off");
    return String(value).trim() || t("Empty");
}

function Names({ title, names }: { title: string; names: string[]; }) {
    if (!names.length) return null;

    return (
        <section>
            <Heading>{title} ({names.length})</Heading>
            <Paragraph>{names.toSorted((a, b) => a.localeCompare(b)).join(", ")}</Paragraph>
        </section>
    );
}

function BanRisks({ plugins }: { plugins: string[]; }) {
    const risky = plugins.filter(getBanRisk);
    if (!risky.length) return null;

    return (
        <Notice.Warning>
            <Heading>{t("Discord can suspend accounts for these")}</Heading>
            {risky.map(plugin => <Paragraph key={plugin}><b>{plugin}</b>: {getBanRisk(plugin)}</Paragraph>)}
        </Notice.Warning>
    );
}

function SettingChanges({ settings }: { settings: SharedSettings; }) {
    const plugins = Object.keys(settings);
    if (!plugins.length) return null;

    return (
        <section>
            <Heading>{t("Changes settings of")} ({plugins.length})</Heading>
            {plugins.map(plugin => (
                <details key={plugin} className={cl("changes")}>
                    <summary>{plugin}</summary>
                    {Object.entries(settings[plugin]).map(([key, value]) => (
                        <Paragraph key={key}>
                            {wordsToTitle(wordsFromCamel(key))}: {showValue(plugin, key, getCurrentValue(plugin, key))} → <b>{showValue(plugin, key, value)}</b>
                        </Paragraph>
                    ))}
                </details>
            ))}
        </section>
    );
}

function UseConfigModal({ name, plan, onClose, transitionState }: RenderModalProps & { name: string; plan: ConfigPlan; }) {
    const { t } = useI18n();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const { on, off, settings, missing, isFromNewer } = plan;
    const changed = Object.keys(settings);
    const adds = on.length > 0 || changed.length > 0;

    const use = async (onlyThis: boolean) => {
        setBusy(true);
        setError("");
        try {
            const restartNeeded = await applyConfig(plan, onlyThis);
            onClose();
            if (!restartNeeded) return showToast(t("Config applied"), Toasts.Type.SUCCESS);

            promptToRestart("relaunch", {
                title: t("Config applied"),
                subtitle: t("Restart Discord to use the new plugins and settings."),
                confirmText: t("Restart Discord"),
                cancelText: t("Later")
            });
        } catch (err) {
            setError((err as Error).message);
            setBusy(false);
        }
    };

    return (
        <Modal
            transitionState={transitionState}
            onClose={onClose}
            size="md"
            title={name ? t("Use {name}?", { name }) : t("Use this config?")}
            subtitle={t("Your current setup is saved first. You can go back to it with Snapshots under Backup & Restore.")}
            notice={error ? { message: error, type: "critical" } : undefined}
            actions={[
                { text: t("Cancel"), variant: "secondary", disabled: busy, onClick: onClose },
                ...off.length ? [{ text: t("Use only this (turns off {count})", { count: off.length }), variant: adds ? "secondary" : "primary", disabled: busy, onClick: () => use(true) }] : [],
                ...adds ? [{ text: off.length ? t("Add to my setup") : t("Use this config"), variant: "primary", disabled: busy, onClick: () => use(false) }] : []
            ]}
        >
            <Flex flexDirection="column" gap="16px">
                <Names title={t("Turns on")} names={on} />
                <BanRisks plugins={[...new Set([...on, ...changed])]} />
                <SettingChanges settings={settings} />
                <Names title={t("On now, but not in it")} names={off} />
                <Names title={isFromNewer ? t("Only in a newer Moggcord") : t("Not in your Moggcord")} names={missing} />
            </Flex>
        </Modal>
    );
}

export function openConfig({ name, payload }: ParsedConfig) {
    const plan = planConfig(payload);
    if (!plan.on.length && !plan.off.length && !Object.keys(plan.settings).length) return showToast(t("You already use this setup"), Toasts.Type.SUCCESS);

    openModal(props => <UseConfigModal {...props} name={name} plan={plan} />);
}

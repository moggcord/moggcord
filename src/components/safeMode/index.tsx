/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { showNotice } from "@api/Notices";
import { bootState, getPluginsChangedSinceGoodStart } from "@api/SafeMode";
import { Settings } from "@api/Settings";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { t, useI18n } from "@utils/i18n";
import { Margins } from "@utils/margins";
import { relaunch } from "@utils/native";
import { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal, useState } from "@webpack/common";

import Plugins from "~plugins";

function SafeModeModal({ onClose, transitionState }: RenderModalProps) {
    const { t } = useI18n();

    const fromCrash = bootState.suspects.filter(name => name in Plugins && Settings.plugins[name]?.enabled);
    const candidates = fromCrash.length ? fromCrash : getPluginsChangedSinceGoodStart().filter(name => name in Plugins);
    const [keepOn, setKeepOn] = useState(() => new Set<string>());

    const restart = () => {
        for (const name of candidates) Settings.plugins[name].enabled = keepOn.has(name);
        restartNormally();
    };

    const offCount = candidates.length - keepOn.size;

    return (
        <Modal
            transitionState={transitionState}
            onClose={onClose}
            size="md"
            title={t("Moggcord started in safe mode")}
            subtitle={bootState.reason === "manual"
                ? t("As you asked, Moggcord started with its plugins, themes and QuickCSS off. Nothing was changed: everything comes back when you restart.")
                : t("Discord didn't finish starting {count} times in a row, so this time Moggcord started with its plugins, themes and QuickCSS off. Nothing was changed.", { count: bootState.failedStarts })}
            actions={bootState.reason === "manual" || !candidates.length
                ? [
                    { text: t("Stay in safe mode"), variant: "secondary", onClick: onClose },
                    { text: t("Restart normally"), variant: "primary", onClick: restartNormally }
                ]
                : [
                    { text: t("Stay in safe mode"), variant: "secondary", onClick: onClose },
                    { text: offCount ? t("Turn off {count} and restart", { count: offCount }) : t("Restart normally"), variant: "primary", onClick: restart }
                ]}
        >
            {bootState.reason === "crashes" && (candidates.length
                ? (
                    <section>
                        <Heading>
                            {fromCrash.length ? t("These plugins changed the part of Discord that crashed") : t("These plugins were turned on since Discord last started fine")}
                        </Heading>
                        <Paragraph className={Margins.bottom16}>{t("They're set to stay off. Switch back on any you're sure about.")}</Paragraph>
                        {candidates.map(name => (
                            <FormSwitch
                                key={name}
                                title={name}
                                description={Plugins[name].description}
                                value={keepOn.has(name)}
                                onChange={on => setKeepOn(prev => new Set(on ? [...prev, name] : [...prev].filter(other => other !== name)))}
                                hideBorder
                            />
                        ))}
                    </section>
                )
                : (
                    <Paragraph>
                        {t("Moggcord couldn't tell which plugin it was. Turn off the ones you added most recently in the Plugins tab, then restart.")}
                    </Paragraph>
                )
            )}
        </Modal>
    );
}

export const restartNormally = () => void VencordNative.boot.confirm([]).finally(relaunch);

export function showSafeModeScreen() {
    showNotice(t("Safe mode: Moggcord's plugins, themes and QuickCSS are off until you restart."), t("Restart normally"), restartNormally);
    openModal(props => <SafeModeModal {...props} />);
}

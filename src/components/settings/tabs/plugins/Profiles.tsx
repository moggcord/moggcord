/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { deleteProfile, previewProfile, saveCurrentAsProfile, switchToProfile, updateProfile } from "@api/PluginProfiles";
import { getChosenPlugins } from "@api/SafeMode";
import { PluginProfile, useSettings } from "@api/Settings";
import { Button, TextButton } from "@components/Button";
import { Flex } from "@components/Flex";
import { HeadingTertiary } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { t, useI18n } from "@utils/i18n";
import { Margins } from "@utils/margins";
import { classes } from "@utils/misc";
import { RenderModalProps } from "@vencord/discord-types";
import { Modal, openModal, showToast, TextInput, Toasts, useState } from "@webpack/common";

interface ProfileProps {
    profile: PluginProfile;
}

interface RestartProps {
    onRestartNeeded(): void;
}

function NameProfileModal({ profile, onClose, transitionState }: RenderModalProps & Partial<ProfileProps>) {
    const { t } = useI18n();
    const [name, setName] = useState(profile?.name ?? "");
    const trimmed = name.trim();

    const save = () => {
        if (!trimmed) return;
        if (profile) updateProfile(profile.id, { name: trimmed });
        else saveCurrentAsProfile(trimmed);
        onClose();
    };

    return (
        <Modal
            transitionState={transitionState}
            onClose={onClose}
            size="sm"
            title={profile ? t("Rename profile") : t("Save as a profile")}
            subtitle={profile ? undefined : t("Keeps the {count} plugins that are on right now under one name.", { count: getChosenPlugins().length })}
            actions={[
                { text: t("Cancel"), variant: "secondary", onClick: onClose },
                { text: t("Save"), variant: "primary", disabled: !trimmed, onClick: save }
            ]}
        >
            <TextInput value={name} onChange={setName} placeholder={t("Gaming, Work, Streaming...")} maxLength={40} autoFocus />
        </Modal>
    );
}

function ProfileModal({ profile, onRestartNeeded, onClose, transitionState }: RenderModalProps & ProfileProps & RestartProps) {
    const { t } = useI18n();
    const [busy, setBusy] = useState(false);
    const { on, off } = previewProfile(profile);
    const isActive = !on.length && !off.length;

    const switchNow = async () => {
        setBusy(true);
        const restartNeeded = await switchToProfile(profile);
        onClose();

        if (restartNeeded) onRestartNeeded();
        else showToast(t("Switched to {name}", { name: profile.name }), Toasts.Type.SUCCESS);
    };

    return (
        <Modal
            transitionState={transitionState}
            onClose={onClose}
            size="md"
            title={profile.name}
            subtitle={isActive
                ? t("This is what's on right now.")
                : t("Your settings are saved as a snapshot before switching, so you can go back under Backup & Restore.")}
            actions={[
                { text: t("Cancel"), variant: "secondary", onClick: onClose },
                { text: t("Switch"), variant: "primary", disabled: busy || isActive, onClick: switchNow }
            ]}
        >
            {!!on.length && <Paragraph className={Margins.bottom8}><b>{t("Turns on:")}</b> {on.sort().join(", ")}</Paragraph>}
            {!!off.length && <Paragraph className={Margins.bottom8}><b>{t("Turns off:")}</b> {off.sort().join(", ")}</Paragraph>}
            <Flex gap="8px" flexWrap="wrap" className={Margins.top16}>
                <Button size="small" variant="secondary" onClick={() => { onClose(); openModal(props => <NameProfileModal {...props} profile={profile} />); }}>
                    {t("Rename")}
                </Button>
                <Button size="small" variant="secondary" disabled={isActive} onClick={() => { updateProfile(profile.id, { plugins: getChosenPlugins().sort() }); onClose(); }}>
                    {t("Replace with what's on now")}
                </Button>
                <Button size="small" variant="dangerSecondary" onClick={() => { deleteProfile(profile.id); onClose(); }}>
                    {t("Delete")}
                </Button>
            </Flex>
        </Modal>
    );
}

export function ProfilesBar({ onRestartNeeded }: RestartProps) {
    const { pluginProfiles } = useSettings(["pluginProfiles", "plugins.*"]);

    return (
        <>
            <HeadingTertiary className={classes(Margins.top20, Margins.bottom8)}>{t("Profiles")}</HeadingTertiary>
            <Paragraph className={Margins.bottom8}>
                {t("Save the plugins you have on now as a profile, like Gaming or Work, then switch between them.")}
            </Paragraph>
            <Flex gap="8px" flexWrap="wrap">
                {pluginProfiles.map(profile => {
                    const { on, off } = previewProfile(profile);

                    return (
                        <Button
                            key={profile.id}
                            size="small"
                            variant={on.length || off.length ? "secondary" : "primary"}
                            onClick={() => openModal(props => <ProfileModal {...props} profile={profile} onRestartNeeded={onRestartNeeded} />)}
                        >
                            {profile.name}
                        </Button>
                    );
                })}
                <TextButton variant="link" onClick={() => openModal(props => <NameProfileModal {...props} />)}>
                    {t("Save current as profile")}
                </TextButton>
            </Flex>
        </>
    );
}

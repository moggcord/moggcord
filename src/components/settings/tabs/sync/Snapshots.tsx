/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { deleteSnapshot, listSnapshots, restoreSnapshot, SnapshotInfo, SnapshotKind, takeSnapshot } from "@api/SettingsSnapshots";
import { Button } from "@components/Button";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { t } from "@utils/i18n";
import { Margins } from "@utils/margins";
import { relaunch } from "@utils/native";
import { Alerts, showToast, Toasts, useEffect, useState } from "@webpack/common";

function describe(kind: SnapshotKind) {
    if (kind === "daily") return t("Daily, after Discord started fine");
    if (kind === "manual") return t("Taken by you");
    if (kind === "profile") return t("Before switching to another profile");
    if (kind === "config") return t("Before using a config");
    return t("Before going back to a snapshot");
}

const formatDate = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

async function restore(id: string) {
    try {
        await restoreSnapshot(id);
        relaunch();
    } catch (err) {
        showToast(t("Couldn't go back: {error}", { error: String(err) }), Toasts.Type.FAILURE);
    }
}

function confirmRestore({ id, at }: SnapshotInfo) {
    Alerts.show({
        title: t("Go back to {date}?", { date: formatDate(at) }),
        body: t("Your plugins, their settings, themes and QuickCSS go back to how they were, and Discord restarts. What you have now is saved as a snapshot first."),
        confirmText: t("Go back and restart"),
        cancelText: t("Cancel"),
        onConfirm: () => void restore(id)
    });
}

export function SnapshotsSection() {
    const [snapshots, setSnapshots] = useState<SnapshotInfo[]>([]);
    const refresh = () => listSnapshots().then(setSnapshots);

    useEffect(() => { refresh(); }, []);

    return (
        <>
            <Heading>{t("Snapshots")}</Heading>
            <Paragraph className={Margins.bottom16}>
                {t("Moggcord keeps a copy of your settings once a day while Discord runs fine. The copies stay on this device and leave out keys and tokens.")}
            </Paragraph>

            {snapshots.map(snapshot => (
                <Flex key={snapshot.id} alignItems="center" gap="8px" className={Margins.bottom8}>
                    <div style={{ flex: 1 }}>
                        <Paragraph weight="medium">{formatDate(snapshot.at)}</Paragraph>
                        <Paragraph size="xs">{describe(snapshot.kind)} · {t("{count} plugins on", { count: snapshot.pluginsOn })}</Paragraph>
                    </div>
                    <Button size="small" variant="secondary" onClick={() => confirmRestore(snapshot)}>{t("Go back")}</Button>
                    <Button size="small" variant="dangerSecondary" onClick={() => deleteSnapshot(snapshot.id).then(refresh)}>{t("Delete")}</Button>
                </Flex>
            ))}

            <Button size="small" className={Margins.bottom20} onClick={() => takeSnapshot("manual").then(refresh)}>
                {t("Take one now")}
            </Button>
        </>
    );
}

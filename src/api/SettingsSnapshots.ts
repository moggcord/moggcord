/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { PlainSettings, type Settings } from "@api/Settings";
import { exportSettings, importSettings, stripSensitiveData } from "@api/SettingsSync/offline";
import { Logger } from "@utils/Logger";

const STORE_KEY = "Moggcord_settingsSnapshots";
const MAX_SNAPSHOTS = 14;
const MAX_DAILY = 7;
const DAILY_EVERY = 20 * 60 * 60_000;

const logger = new Logger("SettingsSnapshots", "#9ccbff");

export type SnapshotKind = "daily" | "manual" | "profile" | "config" | "restore";

export interface SnapshotInfo {
    id: string;
    at: number;
    kind: SnapshotKind;
    pluginsOn: number;
}

interface Snapshot extends SnapshotInfo {
    data: string;
}

const read = async () => await DataStore.get<Snapshot[]>(STORE_KEY) ?? [];

const countPluginsOn = () => Object.values(PlainSettings.plugins).filter(plugin => plugin?.enabled).length;

export async function createSnapshot(kind: SnapshotKind) {
    await VencordNative.settings.set(PlainSettings);
    const data = await exportSettings({ minify: true, syncDataStore: false });
    const snapshots = [{ id: crypto.randomUUID(), at: Date.now(), kind, pluginsOn: countPluginsOn(), data }, ...await read()];
    const oldDailies = new Set(snapshots.filter(snapshot => snapshot.kind === "daily").slice(MAX_DAILY));

    await DataStore.set(STORE_KEY, snapshots.filter(snapshot => !oldDailies.has(snapshot)).slice(0, MAX_SNAPSHOTS));
}

export async function takeSnapshot(kind: SnapshotKind) {
    try {
        await createSnapshot(kind);
    } catch (err) {
        logger.error("Couldn't take a snapshot", err);
    }
}

export async function listSnapshots(): Promise<SnapshotInfo[]> {
    return (await read()).map(({ data, ...info }) => info);
}

export async function maybeTakeDailySnapshot() {
    const latest = (await read()).find(snapshot => snapshot.kind === "daily");
    if (!latest || Date.now() - latest.at > DAILY_EVERY) await takeSnapshot("daily");
}

function resetNewerSettings({ plugins }: Settings) {
    const current = stripSensitiveData(PlainSettings).plugins;

    for (const name in plugins) {
        for (const key in current[name]) {
            if (!(key in plugins[name])) delete PlainSettings.plugins[name][key];
        }
    }
}

export async function restoreSnapshot(id: string) {
    const snapshot = (await read()).find(snapshot => snapshot.id === id);
    if (!snapshot) throw new Error("That snapshot is gone");

    await takeSnapshot("restore");
    resetNewerSettings(JSON.parse(snapshot.data).settings);
    await importSettings(snapshot.data);
}

export async function deleteSnapshot(id: string) {
    await DataStore.set(STORE_KEY, (await read()).filter(snapshot => snapshot.id !== id));
}

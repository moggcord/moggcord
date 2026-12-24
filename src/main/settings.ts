/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { Settings } from "@api/Settings";
import { IpcEvents } from "@shared/IpcEvents";
import { SettingsStore } from "@shared/SettingsStore";
import { mergeDefaults } from "@utils/mergeDefaults";
import { app, ipcMain } from "electron";

import { initializeClientSettings } from "../../scripts/lib/client-settings.mjs";
import { CLIENT_IDENTITY, DATA_DIR, NATIVE_SETTINGS_FILE, SETTINGS_DIR, SETTINGS_FILE } from "./utils/constants";
import { readJsonDurably, writeFileDurably } from "./utils/durableFile";

initializeClientSettings(DATA_DIR, CLIENT_IDENTITY);

function readSettings<T = object>(name: string, file: string): Partial<T> {
    try {
        return readJsonDurably<Partial<T>>(file) ?? {};
    } catch (err) {
        console.error(`Failed to read ${name} settings`, err);
        return {};
    }
}

import { debounce } from "@shared/debounce";

const pendingWrites = new Set<() => void>();

function createSaver(name: string, file: string, getData: () => unknown) {
    const write = () => {
        pendingWrites.delete(write);
        try {
            writeFileDurably(file, JSON.stringify(getData(), null, 4));
        } catch (e) {
            console.error(`Failed to write ${name} settings`, e);
        }
    };
    const writeSoon = debounce(write, 500);

    return () => {
        pendingWrites.add(write);
        writeSoon();
    };
}

app.on("quit", () => pendingWrites.forEach(write => write()));

export const RendererSettings = new SettingsStore(readSettings<Settings>("renderer", SETTINGS_FILE));

RendererSettings.addGlobalChangeListener(createSaver("renderer", SETTINGS_FILE, () => RendererSettings.plain));

ipcMain.handle(IpcEvents.GET_SETTINGS_DIR, () => SETTINGS_DIR);
ipcMain.on(IpcEvents.GET_SETTINGS, e => e.returnValue = RendererSettings.plain);

ipcMain.handle(IpcEvents.SET_SETTINGS, (_, data: Settings, pathToNotify?: string) => {
    RendererSettings.setData(data, pathToNotify);
});

export interface NativeSettings {
    plugins: {
        [plugin: string]: {
            [setting: string]: any;
        };
    };
    customCspRules: Record<string, string[]>;
}

const DefaultNativeSettings: NativeSettings = {
    plugins: {},
    customCspRules: {}
};

const nativeSettings = readSettings<NativeSettings>("native", NATIVE_SETTINGS_FILE);
mergeDefaults(nativeSettings, DefaultNativeSettings);

export const NativeSettings = new SettingsStore(nativeSettings as NativeSettings);

NativeSettings.addGlobalChangeListener(createSaver("native", NATIVE_SETTINGS_FILE, () => NativeSettings.plain));

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { IS_WINDOWS } from "@utils/constants";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { showToast, Toasts } from "@webpack/common";

const getNative = () => VencordNative.pluginHelpers.GpuBinder as PluginNative<typeof import("./native")> | undefined;

const settings = definePluginSettings({
    gpuPreference: {
        type: OptionType.SELECT,
        description: "Choose which GPU Discord should prioritize. This fixes the issue where Windows 'forgets' your settings after a Discord update.",
        default: 2,
        options: [
            { label: "High Performance (Discrete GPU)", value: 2 },
            { label: "Power Saving (Integrated GPU)", value: 1 },
            { label: "System Default (Let Windows decide)", value: 0 },
        ],
        onChange: async newValue => {
            const Native = getNative();
            if (!Native) return;

            try {
                const wasChanged = await Native.applyGpuPreference(Number(newValue));
                if (wasChanged) {
                    showToast("GPU preference updated in Windows Registry!", Toasts.Type.SUCCESS);
                }
            } catch (err) {
                console.error("[GpuBinder] Failed to update GPU preference:", err);
            }
        },
    },
});

export default definePlugin({
    name: "GpuBinder",
    description: "Forces Discord to stay bound to a specific GPU even after updates by managing Windows Registry keys.",
    tags: ["Utility", "Developers"],
    authors: [{ name: "rootpoi", id: 0n }, { name: "kraethis", id: 0n }, { name: "ewlle", id: 0n }],

    settings,

    async start() {
        // Only run on Windows
        if (!IS_WINDOWS) return;

        const Native = getNative();
        if (!Native) {
            console.warn("[GpuBinder] Native helper not found. Registry sync skipped.");
            return;
        }

        try {
            const currentPref = settings.store.gpuPreference;
            // Every Discord update runs from a new app-* folder, so apply it on every start
            const applied = await Native.applyGpuPreference(currentPref ?? 2);
            if (applied) {
                console.debug("[GpuBinder] New Discord version detected. Registry path updated.");
            }
        } catch (err) {
            console.error("[GpuBinder] Startup sync error:", err);
        }
    },
});

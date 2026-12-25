/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { SharedValue } from "./privacy";

export const CONFIG_FILE_NAME = "moggcord-config.json";
export const MAX_CONFIG_SIZE = 256 * 1024;
export const MAX_MESSAGE_LENGTH = 2000;
export const MAX_NAME_LENGTH = 48;
export const POST_HINT = "-# Open this in Moggcord PC and click \"Use this config\".";

const NAMES_IN_POST = 8;
const PHONE_HINT = "-# Open this in Moggcord Mobile";
const CONFIG_FILE = /^moggcord-config[\w .()-]{0,40}\.(?:json|txt)$/i;
const CONFIG_BLOCK = /```moggcord-config\n([\s\S]+?)\n?```/;
const CONFIG_TEXT = /(?:🧩 \*\*Moggcord config[^\n]*\n)?(?:-# [^\n]*\n)?```moggcord-config\n[\s\S]+?\n?```/;
const CONFIG_TITLE = /\*\*Moggcord config: ([^*\n]{1,60})\*\*/;

export type SharedSettings = Record<string, Record<string, SharedValue>>;

export interface SharedConfig {
    v: 1;
    app: "pc";
    name: string;
    moggcord: string;
    on: string[];
    settings: SharedSettings;
}

export interface ConfigDraft {
    config: SharedConfig;
    changed: SharedSettings;
    names: string[];
}

export interface ParsedConfig {
    name: string;
    payload: Record<string, unknown>;
}

export const isConfigFile = (filename: string) => CONFIG_FILE.test(filename);
export const isFromPhone = (content: string) => content.includes(PHONE_HINT);

export const cleanName = (name: unknown) => typeof name === "string"
    ? name.replace(/[`*_~|<>@#[\]\\:]/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH).trim()
    : "";

export function parseObject(text: string): Record<string, unknown> | null {
    try {
        const value = JSON.parse(text);
        return typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}

export function parseConfig(text: string): ParsedConfig | null {
    if (text.length > MAX_CONFIG_SIZE) return null;

    const block = CONFIG_BLOCK.exec(text);
    const payload = parseObject(block?.[1] ?? text.replace(/^\uFEFF/, ""));
    if (typeof payload?.v !== "number" || typeof payload.app !== "string") return null;

    return { name: cleanName(block ? CONFIG_TITLE.exec(text)?.[1] : payload.name), payload };
}

export const parseConfigMessage = (content: string) => CONFIG_BLOCK.test(content) ? parseConfig(content) : null;

export const replaceConfigText = (content: string, text: string) => content.replace(CONFIG_TEXT, () => text);

export function describeConfig(name: string, plugins: string[], withOwnSettings: number) {
    const more = plugins.length - NAMES_IN_POST;

    return [
        `### 🧩 ${name || "Untitled config"}`,
        `${plugins.length} ${plugins.length === 1 ? "plugin" : "plugins"} for Moggcord PC${withOwnSettings ? `, ${withOwnSettings} with their own settings` : ""}`,
        `${plugins.slice(0, NAMES_IN_POST).join(", ")}${more > 0 ? ` and ${more} more` : ""}`
    ].join("\n");
}

export const configPost = ({ config, changed, names }: ConfigDraft) => `${describeConfig(config.name, names, Object.keys(changed).length)}\n${POST_HINT}`;

export const configFile = ({ config }: ConfigDraft) => JSON.stringify(config, null, 2);

export function configText({ config: { name, ...config }, changed }: ConfigDraft) {
    const write = (settings?: SharedSettings) => [
        `🧩 **Moggcord config: ${name || "Untitled config"}**`,
        POST_HINT,
        "```moggcord-config",
        JSON.stringify({ ...config, settings }),
        "```"
    ].join("\n");

    const hasSettings = Object.keys(changed).length > 0;
    const text = write(hasSettings ? changed : undefined);
    return text.length <= MAX_MESSAGE_LENGTH
        ? { text, settingsLeftOut: false }
        : { text: write(), settingsLeftOut: hasSettings };
}

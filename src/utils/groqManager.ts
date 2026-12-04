/*
 * Moggcord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import { t } from "@utils/i18n";
import { OptionType } from "@utils/types";
const DS_API_KEY = "groq-shared-api-key";

const GROQ_MODELS = [
    "llama-3.3-70b-versatile",
    "llama3-70b-8192",
    "llama-3.1-8b-instant",
    "gemma2-9b-it",
];

let currentModelIdx = 0;
const modelCooldown: Record<string, number> = {};

let _settingsFallback: (() => string) | null = null;
export function registerSettingsFallback(fn: () => string) {
    _settingsFallback = fn;
}

export async function getGroqKey(): Promise<string> {
    const key = await DataStore.get(DS_API_KEY) as string | null;
    if (key?.trim()) return key.trim();
    if (_settingsFallback) {
        const fallback = _settingsFallback();
        if (fallback) return fallback;
    }
    return "";
}

export async function setGroqKey(key: string): Promise<void> {
    await DataStore.set(DS_API_KEY, key.trim());
}

export const groqApiKeySetting = {
    type: OptionType.STRING as const,
    description: "Groq API key. It is shared by AutoCorrect, AutoResponder, VoiceDictation and WordBomb.",
    default: "",
    onChange: (value: string) => void setGroqKey(value ?? "")
};

function getAvailableModel(): string {
    const now = Date.now();
    for (let i = 0; i < GROQ_MODELS.length; i++) {
        const idx = (currentModelIdx + i) % GROQ_MODELS.length;
        const model = GROQ_MODELS[idx];
        const cooldownUntil = modelCooldown[model] ?? 0;
        if (now >= cooldownUntil) {
            currentModelIdx = idx;
            return model;
        }
    }
    let minCooldown = Infinity;
    let bestIdx = 0;
    for (let i = 0; i < GROQ_MODELS.length; i++) {
        const cd = modelCooldown[GROQ_MODELS[i]] ?? 0;
        if (cd < minCooldown) { minCooldown = cd; bestIdx = i; }
    }
    currentModelIdx = bestIdx;
    return GROQ_MODELS[bestIdx];
}

function markModelRateLimited(model: string, retryAfterMs = 60_000): void {
    modelCooldown[model] = Date.now() + retryAfterMs;
    currentModelIdx = (currentModelIdx + 1) % GROQ_MODELS.length;
}

let queue = Promise.resolve();
const MIN_DELAY_MS = 200;

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = queue.then(() => fn());
    queue = result.then(
        () => new Promise(r => setTimeout(r, MIN_DELAY_MS)),
        () => new Promise(r => setTimeout(r, MIN_DELAY_MS)),
    );
    return result;
}

export interface GroqChatMessage {
    role: "system" | "user" | "assistant";
    content: string | unknown[];
}

export interface GroqCallOptions {
    messages: GroqChatMessage[];
    temperature?: number;
    maxTokens?: number;

    forceModel?: string;

    maxRetries?: number;
}

export async function groqChat(opts: GroqCallOptions): Promise<string> {
    return enqueue(() => _groqChat(opts));
}

async function _groqChat(opts: GroqCallOptions, attempt = 0): Promise<string> {
    const { messages, temperature = 0.7, maxTokens = 1000, forceModel, maxRetries = 3 } = opts;

    const apiKey = await getGroqKey();
    if (!apiKey) throw new Error(t("Groq API key missing."));

    const model = forceModel ?? getAvailableModel();

    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
            model,
            temperature,
            max_tokens: maxTokens,
            messages,
        }),
    });

    if (res.status === 429) {
        if (attempt >= maxRetries) throw new Error(t("Groq rate limit. Try again in a few moments."));

        const retryAfterSec = parseInt(res.headers.get("retry-after") ?? "60", 10);
        const retryAfterMs = (isNaN(retryAfterSec) ? 60 : retryAfterSec) * 1000;

        markModelRateLimited(model, retryAfterMs);

        return _groqChat({ ...opts, forceModel: undefined }, attempt + 1);
    }

    if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`Groq API ${res.status}: ${body.slice(0, 200)}`);
    }

    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() ?? "(empty response)";
}

export function getCurrentModel(): string {
    return GROQ_MODELS[currentModelIdx] ?? GROQ_MODELS[0];
}

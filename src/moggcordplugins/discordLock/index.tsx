/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { ApplicationCommandInputType, sendBotMessage } from "@api/Commands";
import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { classNameFactory } from "@utils/css";
import { t } from "@utils/i18n";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, createRoot, IconUtils, showToast, TextInput, Toasts, useEffect, useRef, UserStore, useState } from "@webpack/common";
import type { FormEvent } from "react";
import type { Root } from "react-dom/client";

interface SavedPassword {
    salt: Uint8Array<ArrayBuffer>;
    hash: Uint8Array;
}

const PASSWORD_KEY = "DiscordLock_password";
const HASH_ROUNDS = 300_000;
const MAX_ATTEMPTS = 5;
const WAIT_MS = 15_000;
const ACTIVITY_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;

const cl = classNameFactory("vc-discord-lock-");

const settings = definePluginSettings({
    password: {
        type: OptionType.COMPONENT,
        component: PasswordSetting
    },
    autoLockMinutes: {
        type: OptionType.NUMBER,
        description: "Lock after this many minutes without activity (0 turns it off)",
        default: 5,
        isValid: (value: number) => value >= 0 || "Enter 0 or more minutes.",
        onChange: onActivity
    },
    blurAmount: {
        type: OptionType.SLIDER,
        description: "How strongly Discord is blurred behind the lock",
        markers: [12, 16, 20, 24, 28],
        default: 20
    },
    hint: {
        type: OptionType.STRING,
        description: "Password hint on the lock screen (optional)",
        default: ""
    },
    lockedGuilds: {
        type: OptionType.STRING,
        description: "Also ask for the password in these servers (server IDs, separated by commas)",
        default: ""
    },
    lockedChannels: {
        type: OptionType.STRING,
        description: "Also ask for the password in these channels (channel IDs, separated by commas)",
        default: ""
    },
    lockedUsers: {
        type: OptionType.STRING,
        description: "Also ask for the password in DMs with these people (user IDs, separated by commas)",
        default: ""
    },
    lockOncePerGuild: {
        type: OptionType.BOOLEAN,
        description: "Ask only once for each of these places until Discord locks again",
        default: true
    }
});

const unlockedPlaces = new Set<string>();

let started = false;
let savedPassword: SavedPassword | undefined;
let lockedPlace: string | undefined;
let inactiveTimer: ReturnType<typeof setTimeout> | undefined;
let host: HTMLDivElement | null = null;
let root: Root | null = null;

async function hashPassword(password: string, salt: Uint8Array<ArrayBuffer>) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: HASH_ROUNDS }, key, 256));
}

async function isCorrect(password: string) {
    if (!savedPassword) return true;
    const hash = await hashPassword(password, savedPassword.salt);
    return hash.every((byte, i) => byte === savedPassword!.hash[i]);
}

function PasswordSetting() {
    const [isSet, setIsSet] = useState(savedPassword != null);
    const [current, setCurrent] = useState("");
    const [next, setNext] = useState("");

    useEffect(() => {
        DataStore.get(PASSWORD_KEY).then(saved => setIsSet(saved != null));
    }, []);

    async function save() {
        savedPassword = await DataStore.get<SavedPassword>(PASSWORD_KEY);
        if (!await isCorrect(current)) return showToast(t("The current password is wrong."), Toasts.Type.FAILURE);

        if (next) {
            const salt = crypto.getRandomValues(new Uint8Array(16));
            savedPassword = { salt, hash: await hashPassword(next, salt) };
            await DataStore.set(PASSWORD_KEY, savedPassword);
        } else {
            savedPassword = undefined;
            await DataStore.del(PASSWORD_KEY);
        }

        setIsSet(savedPassword != null);
        setCurrent("");
        setNext("");
        onActivity();
        showToast(next ? t("Password saved.") : t("Password removed."), Toasts.Type.SUCCESS);
    }

    return (
        <div className={cl("setting")}>
            <Heading>{t("Password")}</Heading>
            <Paragraph>{isSet
                ? t("Leave the new password empty to remove the lock. If you forget your password, start Discord in Moggcord's safe mode.")
                : t("Discord is only locked once you set a password.")}
            </Paragraph>
            {isSet && <TextInput type="password" placeholder={t("Current password")} value={current} onChange={setCurrent} />}
            <TextInput type="password" placeholder={t("New password")} value={next} onChange={setNext} />
            <Button disabled={!isSet && !next} onClick={save}>{isSet && !next ? t("Remove password") : t("Save password")}</Button>
        </div>
    );
}

function LockScreen() {
    const { hint } = settings.use(["hint"]);
    const [password, setPassword] = useState("");
    const [error, setError] = useState("");
    const attempts = useRef(0);
    const waitUntil = useRef(0);
    const user = UserStore.getCurrentUser();

    async function submit(event: FormEvent) {
        event.preventDefault();

        const seconds = Math.ceil((waitUntil.current - Date.now()) / 1000);
        if (seconds > 0) return setError(t("Too many attempts. Wait {seconds} seconds.", { seconds }));
        if (await isCorrect(password)) return unlock();

        setPassword("");
        if (++attempts.current % MAX_ATTEMPTS) return setError(t("Wrong password."));
        waitUntil.current = Date.now() + WAIT_MS;
        setError(t("Too many attempts. Wait {seconds} seconds.", { seconds: WAIT_MS / 1000 }));
    }

    return (
        <form className={cl("screen")} onSubmit={submit}>
            {user && <img className={cl("avatar")} src={IconUtils.getUserAvatarURL(user, false, 128)} alt="" />}
            <div className={cl("name")}>{user?.globalName ?? user?.username}</div>
            <input
                autoFocus
                className={cl("input")}
                type="password"
                placeholder={t("Password")}
                aria-label={t("Password")}
                value={password}
                onChange={event => setPassword(event.currentTarget.value)}
            />
            <button className={cl("button")} type="submit">{t("Unlock")}</button>
            <div className={cl("error")} role="alert">{error}</div>
            {hint && <div className={cl("hint")}>{t("Hint: {hint}", { hint })}</div>}
        </form>
    );
}

const focusInput = () => host?.querySelector("input")?.focus();

function onLockedKey(event: KeyboardEvent) {
    event.stopImmediatePropagation();
    if (host?.contains(event.target as Node)) return;
    event.preventDefault();
    focusInput();
}

function onLockedFocus({ target }: FocusEvent) {
    if (target instanceof Node && !host?.contains(target)) focusInput();
}

function lock(place?: string) {
    if (!savedPassword || host) return;
    clearTimeout(inactiveTimer);
    if (!place) unlockedPlaces.clear();
    lockedPlace = place;

    host = document.createElement("div");
    host.className = cl("host");
    document.body.appendChild(host);
    document.body.style.setProperty("--vc-discord-lock-blur", `${settings.store.blurAmount}px`);
    document.body.dataset.vcDiscordLock = "";
    root = createRoot(host);
    root.render(<LockScreen />);
    window.addEventListener("keydown", onLockedKey, true);
    window.addEventListener("focusin", onLockedFocus, true);
}

function removeLock() {
    window.removeEventListener("keydown", onLockedKey, true);
    window.removeEventListener("focusin", onLockedFocus, true);
    root?.unmount();
    host?.remove();
    root = host = null;
    delete document.body.dataset.vcDiscordLock;
}

function unlock() {
    if (lockedPlace) unlockedPlaces.add(lockedPlace);
    removeLock();
    onActivity();
}

function onActivity() {
    clearTimeout(inactiveTimer);
    const { autoLockMinutes } = settings.store;
    if (started && !host && savedPassword && autoLockMinutes > 0) inactiveTimer = setTimeout(lock, autoLockMinutes * 60_000);
}

const includesId = (list: string, id?: string | null) => id != null && list.split(",").some(entry => entry.trim() === id);

export default definePlugin({
    name: "DiscordLock",
    description: "Locks Discord with your own password when it starts, after a while without activity, with /lock, or in servers, channels and DMs you choose. It keeps curious people out, but it doesn't encrypt anything.",
    tags: ["Privacy", "Utility"],
    authors: [{ name: "vejcowski", id: 1375544683908042862n }],
    dependencies: ["CommandsAPI"],
    settings,

    commands: [
        {
            name: "lock",
            description: "Lock Discord now",
            inputType: ApplicationCommandInputType.BUILT_IN,
            execute(_, { channel }) {
                if (savedPassword) lock();
                else sendBotMessage(channel.id, { content: t("Set a password in the settings of DiscordLock first.") });
            }
        }
    ],

    flux: {
        CHANNEL_SELECT({ guildId, channelId }: { guildId?: string | null; channelId?: string | null; }) {
            const { lockedGuilds, lockedChannels, lockedUsers, lockOncePerGuild } = settings.store;
            const place = includesId(lockedChannels, channelId) ? channelId!
                : includesId(lockedGuilds, guildId) ? guildId!
                    : ChannelStore.getChannel(channelId!)?.recipients?.find(id => includesId(lockedUsers, id));

            if (place && !(lockOncePerGuild && unlockedPlaces.has(place))) lock(place);
        }
    },

    async start() {
        started = true;
        for (const event of ACTIVITY_EVENTS) window.addEventListener(event, onActivity, { capture: true, passive: true });
        savedPassword = await DataStore.get<SavedPassword>(PASSWORD_KEY);
        if (started) lock();
    },

    stop() {
        started = false;
        for (const event of ACTIVITY_EVENTS) window.removeEventListener(event, onActivity, { capture: true });
        clearTimeout(inactiveTimer);
        unlockedPlaces.clear();
        removeLock();
    }
});

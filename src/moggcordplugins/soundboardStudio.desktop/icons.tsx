/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { React } from "@webpack/common";

export type IconName = "mic" | "mute" | "headphones" | "wave" | "music" | "volume" | "layers" | "play" | "pause" | "stop" | "plus" | "close" | "search" | "star" | "folder" | "queue" | "previous" | "next" | "shuffle" | "repeat" | "shield" | "sliders" | "refresh";

const paths: Record<IconName, () => React.ReactNode> = {
    mic: () => <><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8" /></>,
    mute: () => <><path d="m3 3 18 18M9 9v3a3 3 0 0 0 5 2M9 5a3 3 0 0 1 6 0v4M5 10v2a7 7 0 0 0 12 5M19 10v2M12 19v3M8 22h8" /></>,
    headphones: () => <path d="M3 14v-3a9 9 0 0 1 18 0v3M3 13h3v8H4a1 1 0 0 1-1-1v-7Zm18 0h-3v8h2a1 1 0 0 0 1-1v-7Z" />,
    wave: () => <path d="M2 12h3l2-7 3 14 3-17 3 20 2-10h4" />,
    music: () => <><path d="M9 18V5l12-3v14M9 8l12-3" /><ellipse cx="6" cy="18" rx="3" ry="3" /><ellipse cx="18" cy="16" rx="3" ry="3" /></>,
    volume: () => <><path d="m11 4-6 5H2v6h3l6 5V4ZM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14" /></>,
    layers: () => <path d="m12 2 10 6-10 6L2 8l10-6ZM2 12l10 6 10-6M2 16l10 6 10-6" />,
    play: () => <path d="m7 3 15 9-15 9V3Z" />,
    pause: () => <><path d="M7 4v16M17 4v16" /></>,
    stop: () => <rect x="5" y="5" width="14" height="14" rx="1" />,
    plus: () => <path d="M12 4v16M4 12h16" />,
    close: () => <path d="m5 5 14 14M19 5 5 19" />,
    search: () => <><circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" /></>,
    star: () => <path d="m12 2 3 7 7 .5-5.3 4.7 1.7 7.3L12 18l-6.4 3.5 1.7-7.3L2 9.5 9 9l3-7Z" />,
    folder: () => <path d="M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v11H2V6Z" />,
    queue: () => <><path d="M8 5h14M8 12h14M8 19h14" /><path d="M2 5h1M2 12h1M2 19h1" /></>,
    previous: () => <><path d="M5 4v16M19 4 7 12l12 8V4Z" /></>,
    next: () => <><path d="M19 4v16M5 4l12 8-12 8V4Z" /></>,
    shuffle: () => <><path d="M2 5h3c5 0 9 14 14 14h3M18 15l4 4-4 4M2 19h3c2 0 4-2 6-6M14 7c2-2 3-2 5-2h3M18 1l4 4-4 4" /></>,
    repeat: () => <><path d="M4 7h15l-4-4M20 17H5l4 4M20 7v5M4 17v-5" /></>,
    shield: () => <><path d="m12 2 9 4v6c0 5-6 9-9 10-3-1-9-5-9-10V6l9-4Z" /><path d="m8 12 3 3 5-6" /></>,
    sliders: () => <><path d="M3 5h7M16 5h5M3 12h2M11 12h10M3 19h11M20 19h1" /><circle cx="13" cy="5" r="3" /><circle cx="8" cy="12" r="3" /><circle cx="17" cy="19" r="3" /></>,
    refresh: () => <><path d="M20 8A8 8 0 0 0 5 5L2 8M2 3v5h5M4 16a8 8 0 0 0 15 3l3-3M22 21v-5h-5" /></>
};

export function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string; }) {
    return <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]()}</svg>;
}

export function SoundboardIcon({ className }: { className?: string; }) {
    return <Icon name="wave" className={className} />;
}

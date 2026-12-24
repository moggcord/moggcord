/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./colorStyles.css";

import { classNameFactory } from "@utils/css";
import { ColorPicker, useMemo } from "@webpack/common";

const cl = classNameFactory("vc-usercss-settings-color-");

function parseColor(color: string) {
    const context = new OffscreenCanvas(1, 1).getContext("2d")!;
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);

    const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
    return red << 16 | green << 8 | blue;
}

interface Props {
    label: string;
    name: string;
    themeSettings: Record<string, string>;
}

export function SettingColorComponent({ label, name, themeSettings }: Props) {
    function handleChange(value: number) {
        const corrected = "#" + (value?.toString(16).padStart(6, "0") ?? "000000");

        themeSettings[name] = corrected;
    }

    const normalizedValue = useMemo(() => parseColor(themeSettings[name]), [themeSettings[name]]);

    return (
        <section>
            <div className={cl("swatch-row")}>
                <span>{label}</span>
                <ColorPicker
                    key={name}
                    color={normalizedValue}
                    onChange={handleChange}
                />
            </div>
        </section>
    );
}

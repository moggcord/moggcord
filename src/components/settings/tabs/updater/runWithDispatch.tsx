/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ErrorCard } from "@components/ErrorCard";
import { t } from "@utils/i18n";
import { UpdateLogger } from "@utils/updater";
import { Alerts, Parser } from "@webpack/common";

function getErrorMessage(e: any) {
    if (!e?.code || !e.cmd)
        return t("An unknown error occurred.\nPlease try again or see the console for more info.");

    const { code, path, cmd, stderr } = e;

    if (code === "ENOENT")
        return t("Command `{path}` not found.\nPlease install it and try again.", { path });

    const extra = stderr || t("Code `{code}`. See the console for more info.", { code });

    return t("An error occurred while running `{cmd}`:\n{extra}", { cmd, extra });
}

export function runWithDispatch(dispatch: React.Dispatch<React.SetStateAction<boolean>>, action: () => any) {
    return async () => {
        dispatch(true);

        try {
            await action();
        } catch (e: any) {
            UpdateLogger.error(e);

            const err = getErrorMessage(e);

            Alerts.show({
                title: t("Oops!"),
                body: (
                    <ErrorCard>
                        {err.split("\n").map((line, idx) =>
                            <div key={idx}>{Parser.parse(line)}</div>
                        )}
                    </ErrorCard>
                )
            });
        } finally {
            dispatch(false);
        }
    };
}

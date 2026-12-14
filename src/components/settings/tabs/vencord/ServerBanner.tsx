/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./ServerBanner.css";

import { useSettings } from "@api/Settings";
import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { classNameFactory } from "@utils/css";
import { openInviteModal } from "@utils/discord";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import { GuildStore, IconUtils, useStateFromStores } from "@webpack/common";

const cl = classNameFactory("vc-server-banner-");
const logger = new Logger("ServerBanner");
const MOGGCORD_GUILD_ID = "1508856416138694686";
const MOGGCORD_INVITE = "moggcord";
const MOGGCORD_ICON = "https://cdn.discordapp.com/icons/1508856416138694686/a_0574ac2d78f56341de55684d2d850c0a.gif?size=128";

function CloseIcon() {
    return (
        <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden="true">
            <path fill="currentColor" d="m6.7 5.3 5.3 5.29 5.3-5.3 1.4 1.42-5.29 5.3 5.3 5.29-1.42 1.4-5.3-5.29-5.29 5.3-1.4-1.42 5.29-5.3-5.3-5.29Z" />
        </svg>
    );
}

export default ErrorBoundary.wrap(function ServerBanner() {
    const settings = useSettings(["dismissedServerBanner"]);
    const guild = useStateFromStores([GuildStore], () => GuildStore.getGuild(MOGGCORD_GUILD_ID));

    if (settings.dismissedServerBanner) return null;

    const joined = guild != null;
    const icon = (guild && IconUtils.getGuildIconURL({ id: guild.id, icon: guild.icon, canAnimate: true, size: 128 })) || MOGGCORD_ICON;

    return (
        <div className={cl("root")}>
            <img className={cl("icon")} src={icon} alt="" />
            <div className={cl("text")}>
                <Heading tag="h3" className={cl("title")}>
                    {joined ? t("You're in the Moggcord server") : t("Join the Moggcord server")}
                </Heading>
                <Paragraph size="sm" className={cl("description")}>
                    {joined
                        ? t("Thanks for being part of the community. Updates, help and news are waiting for you there.")
                        : t("Get help, see updates first and talk to other Moggcord users.")}
                </Paragraph>
            </div>
            {!joined && (
                <Button
                    className={cl("join")}
                    variant="positive"
                    onClick={() => openInviteModal(MOGGCORD_INVITE).catch(err => {
                        logger.error("Couldn't open the invite", err);
                        window.open(`https://discord.gg/${MOGGCORD_INVITE}`, "_blank");
                    })}
                >
                    {t("Join the server")}
                </Button>
            )}
            <button
                className={cl("close")}
                aria-label={t("Close")}
                title={t("Close")}
                onClick={() => { settings.dismissedServerBanner = true; }}
            >
                <CloseIcon />
            </button>
        </div>
    );
}, { noop: true });

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChannelToolbarButton } from "@api/HeaderBar";
import { UpArrowIcon } from "@components/Icons";
import { Devs } from "@utils/constants";
import { t } from "@utils/i18n";
import definePlugin from "@utils/types";
import { ChannelStore, MessageActions, SelectedChannelStore, useStateFromStores } from "@webpack/common";

function JumpToTopButton() {
    const channel = useStateFromStores([SelectedChannelStore, ChannelStore], () => ChannelStore.getChannel(SelectedChannelStore.getChannelId()));
    if (!channel || channel.isForumPost()) return null;

    return (
        <ChannelToolbarButton
            icon={UpArrowIcon}
            tooltip={t("Jump to top")}
            onClick={() => MessageActions.jumpToMessage({
                channelId: channel.id,
                messageId: channel.id,
                flash: false,
                jumpType: "INSTANT"
            })}
        />
    );
}

export default definePlugin({
    name: "JumpToTop",
    description: "Adds a button to the channel toolbar that jumps to the first message.",
    authors: [Devs.Kaerion],
    tags: ["Chat", "Utility"],

    headerBarButton: {
        icon: UpArrowIcon,
        location: "channeltoolbar",
        render: () => <JumpToTopButton />
    }
});

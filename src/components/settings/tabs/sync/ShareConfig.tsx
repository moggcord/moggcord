/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Paragraph } from "@components/Paragraph";
import { openConfigs } from "@plugins/_core/configSharing/discord";
import { openImportModal, openKeepModal, openShareModal } from "@plugins/_core/configSharing/modals";
import { t } from "@utils/i18n";
import { Margins } from "@utils/margins";

export function ShareConfigSection() {
    return (
        <>
            <Heading className={Margins.top16}>{t("Share & import")}</Heading>
            <Paragraph className={Margins.bottom16}>
                {t("Show others your setup in #configs on the Moggcord server, or pick one up there.")}
            </Paragraph>

            <Flex gap="8px" flexWrap="wrap" className={Margins.bottom20}>
                <Button onClick={openShareModal} size="small">{t("Share my config")}</Button>
                <Button onClick={openConfigs} size="small" variant="secondary">{t("Browse configs")}</Button>
                <Button onClick={openImportModal} size="small" variant="secondary">{t("Import a config")}</Button>
                <Button onClick={openKeepModal} size="small" variant="secondary">{t("Copy or save my config")}</Button>
            </Flex>
        </>
    );
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { Margins } from "@components/margins";
import { Notice } from "@components/Notice";

function AutomationWarning() {
    return (
        <Notice.Warning className={Margins.bottom8}>
            <strong>Do not use this feature abusively.</strong>
            <p>You are responsible for every message or automated action produced by this plugin. Do not use it for spam, mass harassment, unwanted mentions, scraping, rate-limit evasion, or bypassing moderation and server rules. Use only where you have permission and where the action complies with applicable law and platform rules.</p>
            <p>Nothing in this notice excludes liability that cannot be excluded under applicable law.</p>
        </Notice.Warning>
    );
}

export const AutomationLegalWarning = ErrorBoundary.wrap(AutomationWarning, { noop: true });

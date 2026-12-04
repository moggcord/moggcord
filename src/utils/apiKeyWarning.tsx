/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t } from "@utils/i18n";
import { ModalContent, ModalFooter, type ModalProps,ModalRoot, ModalSize, openModal } from "@utils/modal";
import { React } from "@webpack/common";

function ApiKeyWarningModal({ pluginName, onClose, transitionState }: { pluginName: string; onClose: () => void; transitionState: ModalProps["transitionState"]; }) {
    return (
        <ModalRoot transitionState={transitionState} size={ModalSize.SMALL}>
            <ModalContent style={{ padding: "24px 20px 8px" }}>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, textAlign: "center" }}>
                    <svg width={40} height={40} viewBox="0 0 24 24" fill="none">
                        <path fill="var(--status-warning)" d="M12 2a10 10 0 1 0 0 20A10 10 0 0 0 12 2Zm1 15h-2v-2h2v2Zm0-4h-2V7h2v6Z" />
                    </svg>
                    <div style={{ fontSize: 16, fontWeight: 700, color: "#fff" }}>
                        {t("API key required")}
                    </div>
                    <div style={{ fontSize: 14, color: "#fff", lineHeight: 1.5 }}>
                        <strong style={{ color: "#fff" }}>{pluginName}</strong> {t("needs a Groq API key to work.")}
                        <br /><br />
                        {t("Add a Groq API key before using this feature.")}
                    </div>
                </div>
            </ModalContent>
            <ModalFooter>
                <div style={{ display: "flex", justifyContent: "center", gap: 8, padding: "12px 20px 20px", width: "100%" }}>
                    <button
                    style={{
                        background: "var(--brand-experiment)",
                        color: "#fff",
                        border: "none",
                        borderRadius: 4,
                        padding: "8px 20px",
                        fontSize: 14,
                        fontWeight: 600,
                        cursor: "pointer",
                    }}
                    onClick={onClose}
                    >
                        {t("OK")}
                    </button>
                </div>
            </ModalFooter>
        </ModalRoot>
    );
}

export function showApiKeyWarning(pluginName: string) {
    openModal(props => (
        <ApiKeyWarningModal pluginName={pluginName} onClose={props.onClose} transitionState={props.transitionState} />
    ));
}

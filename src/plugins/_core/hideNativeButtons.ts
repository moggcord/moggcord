/*
 * Moggcord — Injection CSS globale pour masquer les boutons natifs Discord
 */

import { Devs } from "@utils/constants";
import definePlugin from "@utils/types";

const STYLE_ID = "moggcord-hide-native-buttons";

const CSS = `
/* ── Moggcord : suppression boutons natifs Discord non désirés ── */
[aria-label="Open Logs"],
[aria-label="Help"],
[aria-label="Aide"],
[aria-label="DevTools"],
[aria-label="Last Meadow Online"] {
    display: none !important;
    width: 0 !important;
    min-width: 0 !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: hidden !important;
    flex: none !important;
}

/* Discord's inbox always stays, even when a theme hides it. The ID in :not() outweighs a theme's classes */
[data-moggcord-inbox]:not(#moggcord),
[data-moggcord-inbox]:not(#moggcord) > :first-child {
    display: inline-flex !important;
    visibility: visible !important;
}

[data-moggcord-inbox]:not(#moggcord) > :first-child > [role="button"] {
    display: flex !important;
    visibility: visible !important;
}
`;

export default definePlugin({
    name: "HideNativeButtons",
    description: "Hides unwanted native Discord buttons (Logs, Help, DevTools). The inbox always stays.",
    authors: [Devs.Ven],
    required: true,
    patches: [
        {
            // Marks the inbox in every language, for the CSS above
            find: 'location:"inbox-button"',
            replacement: {
                match: /(?<="div",\{)(?=className:\i\.\i,children:\[.{0,200}?icon:\i\.InboxIcon\b)/,
                replace: '"data-moggcord-inbox":"",'
            }
        }
    ],

    start() {
        const existing = document.getElementById(STYLE_ID);
        if (existing) return;
        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = CSS;
        document.head.appendChild(style);
    },

    stop() {
        document.getElementById(STYLE_ID)?.remove();
    },
});

import { find, filters, findByPropsLazy } from "@webpack";
import { MediaEngineStore } from "@webpack/common";
import definePlugin from "@utils/types";

const VoiceActions = findByPropsLazy("setNoiseCancellation", "setKrispModelOverride");

function getFluxDispatcher(): { subscribe?: (t: string, h: (e: unknown) => void) => void; unsubscribe?: (t: string, h: (e: unknown) => void) => void; } | null {
    return find(filters.byProps("dispatch", "subscribe"), { isIndirect: true }) as ReturnType<typeof getFluxDispatcher>;
}

function resetKrispPipeline() {
    if (!MediaEngineStore.getNoiseCancellation()) return;

    VoiceActions.setNoiseCancellation(false);
    VoiceActions.setNoiseCancellation(true);
}

export default definePlugin({
    name: "FixKrisp",
    description: "Forces Krisp (Noise Suppression) to be available and auto-resets the audio pipeline so only background noise is suppressed (not the whole voice).",
    authors: [{ name: "Moggcord", id: 0n }],
    enabledByDefault: true,

    _callCleanup: null as (() => void) | null,

    start() {
        console.log("[FixKrisp] Forcing Krisp eligibility...");
        // Inline <script> is blocked by Discord CSP — native hook runs via webpack patches only.

        const handler = (event: { type?: string; channelId?: string; }) => {
            if (event?.type === "VOICE_CHANNEL_SELECT" && event.channelId) {
                setTimeout(() => resetKrispPipeline(), 1200);
            }
        };

        const FD = getFluxDispatcher();
        FD?.subscribe?.("VOICE_CHANNEL_SELECT", handler);
        this._callCleanup = () => FD?.unsubscribe?.("VOICE_CHANNEL_SELECT", handler);

        setTimeout(() => resetKrispPipeline(), 2000);

        const style = document.createElement("style");
        style.textContent = `
            [aria-label*="Krisp"], [aria-label*="Noise"], [aria-label*="Bruit"], [aria-label*="Réduction"],
            button[class*="noiseCancellation"], div[class*="noiseCancellation"] {
                display: flex !important;
                visibility: visible !important;
                opacity: 1 !important;
                width: auto !important;
                height: auto !important;
            }
        `;
        document.head.appendChild(style);
    },

    patches: [
        {
            find: "getKrispExperiment",
            replacement: {
                match: /eligible:!?1/g,
                replace: "eligible:true"
            }
        },
        {
            find: "NoiseCancellationLocations",
            replacement: [
                {
                    match: /isEligible:!?1/g,
                    replace: "isEligible:true"
                },
                {
                    match: /isKrispAvailable:!?1/g,
                    replace: "isKrispAvailable:true"
                }
            ]
        }
    ],

    stop() {
        this._callCleanup?.();
        this._callCleanup = null;
    }
});

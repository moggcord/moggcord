/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./UserArea.css";

import ErrorBoundary from "@components/ErrorBoundary";
import { Logger } from "@utils/Logger";
import { classes } from "@utils/misc";
import { findComponentByCodeLazy } from "@webpack";
import { useEffect, useLayoutEffect, useRef, useState } from "@webpack/common";
import type { ComponentType, MouseEventHandler, ReactNode } from "react";

import { addStealthListener, isStealthModeEnabled, removeStealthListener } from "./HeaderBar";

const PanelButton = findComponentByCodeLazy("tooltipPositionKey", "positionKeyStemOverride") as ComponentType<UserAreaButtonProps>;

export interface UserAreaButtonProps {
    icon: ReactNode;
    tooltipText?: ReactNode;
    onClick?: MouseEventHandler<HTMLDivElement>;
    onContextMenu?: MouseEventHandler<HTMLDivElement>;
    className?: string;
    role?: string;
    "aria-label"?: string;
    "aria-checked"?: boolean;
    disabled?: boolean;
    plated?: boolean;
    redGlow?: boolean;
    orangeGlow?: boolean;
}

export interface UserAreaRenderProps {
    nameplate?: any;
    iconForeground?: string;
    hideTooltips?: boolean;
}

export type UserAreaButtonFactory = (props: UserAreaRenderProps) => ReactNode;

export interface UserAreaButtonData {
    render: UserAreaButtonFactory;
    icon: ComponentType<{ className?: string; }>;
    priority?: number;
}

interface ButtonEntry {
    render: UserAreaButtonFactory;
    priority: number;
}

// Fallback used when Discord's native panel button cannot be resolved on the
// current client version. Without this, rendering an unresolved PanelButton
// throws React error #130 inside the sidebar module and breaks interactivity.
function FallbackUserAreaButton(props: UserAreaButtonProps) {
    const { icon, tooltipText, onClick, onContextMenu, className, role, disabled } = props;
    return (
        <div
            className={className}
            role={role ?? "button"}
            tabIndex={0}
            aria-label={props["aria-label"] ?? (typeof tooltipText === "string" ? tooltipText : undefined)}
            aria-checked={props["aria-checked"]}
            title={typeof tooltipText === "string" ? tooltipText : undefined}
            onClick={disabled ? undefined : onClick}
            onContextMenu={onContextMenu}
            style={{ display: "flex", alignItems: "center", justifyContent: "center", width: 32, height: 32, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.5 : 1 }}
        >
            {icon}
        </div>
    );
}

// Wrap the native button so a resolution failure renders the fallback instead
// of throwing and taking down the surrounding sidebar subtree.
export const UserAreaButton = ErrorBoundary.wrap((props: UserAreaButtonProps) => <PanelButton {...props} />, {
    fallback: ({ wrappedProps }) => <FallbackUserAreaButton {...(wrappedProps as UserAreaButtonProps)} />
}) as ComponentType<UserAreaButtonProps>;

const logger = new Logger("UserArea");

export const buttons = new Map<string, ButtonEntry>();

export function addUserAreaButton(id: string, render: UserAreaButtonFactory, priority = 0) {
    if (typeof render !== "function") {
        logger.error(`addUserAreaButton(${id}): render must be a function, got ${typeof render}`);
        return;
    }
    buttons.set(id, { render, priority });
}

export function removeUserAreaButton(id: string) {
    buttons.delete(id);
}

// The name and avatar keep at least this much room beside the buttons, so the avatar is never covered
const MIN_ACCOUNT_WIDTH = 48;

const widthOf = (elements: Element[], gap: number) =>
    elements.reduce((sum, el) => sum + el.getBoundingClientRect().width, 0) + Math.max(0, elements.length - 1) * gap;

/**
 * Whether the plugin buttons need a row of their own in the account panel. Beside Discord's buttons they squeezed the
 * name below the room Discord keeps for it, and then pushed Discord's last button, settings, out of the panel.
 */
export function _needsOwnRow(row: HTMLElement) {
    const buttons = row.parentElement;
    const panel = buttons?.parentElement;
    const own = Array.from(row.children);
    if (!buttons || !panel || !own.length) return false;

    const gap = parseFloat(getComputedStyle(buttons).columnGap) || 0;
    const discordButtons = Array.from(buttons.children).filter(el => el !== row);
    const needed = widthOf(own, gap) + gap + widthOf(discordButtons, gap);

    const style = getComputedStyle(panel);
    const account = Array.from(panel.children).find(el => el !== buttons);
    const accountWidth = Math.max(parseFloat(account ? getComputedStyle(account).minWidth : "") || 0, MIN_ACCOUNT_WIDTH);
    const room = panel.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
        - accountWidth - (parseFloat(style.columnGap) || 0);
    return needed > room;
}

// UserArea.css finds Discord's button row and the panel by these marks
const BUTTONS_MARK = "data-vc-user-area-buttons";
const PANEL_MARK = "data-vc-user-area-panel";

/** Marks Discord's button row, and the panel while the plugin buttons have a row of their own. Returns the unmarking */
export function _markPanel(row: HTMLElement, ownRow: boolean) {
    const buttons = row.parentElement;
    const panel = buttons?.parentElement;
    if (!buttons || !panel) return () => { };
    buttons.setAttribute(BUTTONS_MARK, ownRow ? "row" : "");
    if (ownRow) panel.setAttribute(PANEL_MARK, "row");
    else panel.removeAttribute(PANEL_MARK);
    return () => {
        buttons.removeAttribute(BUTTONS_MARK);
        panel.removeAttribute(PANEL_MARK);
    };
}

function UserAreaButtons({ props }: { props: UserAreaRenderProps; }) {
    const [, forceUpdate] = useState(0);
    const [ownRow, setOwnRow] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const hidden = isStealthModeEnabled();

    useEffect(() => {
        const listener = () => forceUpdate(n => n + 1);
        addStealthListener(listener);
        window.addEventListener("moggcord-stealth-change", listener);
        return () => {
            removeStealthListener(listener);
            window.removeEventListener("moggcord-stealth-change", listener);
        };
    }, []);

    // Measured again when the panel is resized and when buttons come or go
    useLayoutEffect(() => {
        const row = ref.current;
        const panel = row?.parentElement?.parentElement;
        if (!row || !panel) return;

        let frame = 0;
        const check = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => setOwnRow(_needsOwnRow(row)));
        };
        const resize = new ResizeObserver(check);
        resize.observe(panel);
        const mutation = new MutationObserver(check);
        mutation.observe(row, { childList: true });
        setOwnRow(_needsOwnRow(row));
        return () => {
            cancelAnimationFrame(frame);
            resize.disconnect();
            mutation.disconnect();
        };
    }, [hidden]);

    useLayoutEffect(() => {
        const row = ref.current;
        return row ? _markPanel(row, ownRow) : undefined;
    }, [ownRow, hidden]);

    if (hidden) return null;

    return (
        <div ref={ref} className={classes("vc-user-area-btns", ownRow && "vc-user-area-row")}>
            {Array.from(buttons)
                .sort(([, a], [, b]) => a.priority - b.priority)
                .map(([id, { render: Button }]) => (
                    <ErrorBoundary noop key={id} onError={e => logger.error(`Failed to render ${id}`, e.error)}>
                        <Button {...props} />
                    </ErrorBoundary>
                ))}
        </div>
    );
}

export function _renderButtons(props: UserAreaRenderProps) {
    return [<UserAreaButtons key="vc-user-area-buttons" props={props} />];
}

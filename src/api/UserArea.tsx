/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./UserArea.css";

import ErrorBoundary from "@components/ErrorBoundary";
import { Logger } from "@utils/Logger";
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

// UserArea.css finds Discord's button row and the panel by these marks
const BUTTONS_MARK = "data-vc-user-area-buttons";
const PANEL_MARK = "data-vc-user-area-panel";

/** Whether the buttons in one row cover the avatar, or push Discord's last one, settings, out of the panel */
function runOver(row: HTMLElement, buttons: HTMLElement, panel: HTMLElement) {
    const rects = [...row.children, ...buttons.children].map(el => el.getBoundingClientRect()).filter(rect => rect.width);
    const { left, right } = panel.getBoundingClientRect();
    const { paddingLeft, paddingRight, columnGap } = getComputedStyle(panel);
    const accountEnd = Math.min(...rects.map(rect => rect.left)) - (parseFloat(columnGap) || 0);
    const buttonsEnd = Math.max(...rects.map(rect => rect.right));
    return accountEnd - left - parseFloat(paddingLeft) < MIN_ACCOUNT_WIDTH || buttonsEnd - right + parseFloat(paddingRight) >= 1;
}

/** Gives the plugin buttons a row of their own in the account panel unless they fit beside Discord's */
function layOut(row: HTMLElement, buttons: HTMLElement, panel: HTMLElement) {
    // Tried in one row first, as only the browser knows what takes room there. The nameplate, behind the name, doesn't
    buttons.setAttribute(BUTTONS_MARK, "");
    panel.removeAttribute(PANEL_MARK);
    if (!row.children.length || !runOver(row, buttons, panel)) return;
    buttons.setAttribute(BUTTONS_MARK, "row");
    panel.setAttribute(PANEL_MARK, "row");
}

function UserAreaButtons({ props }: { props: UserAreaRenderProps; }) {
    const [, forceUpdate] = useState(0);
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

    // Laid out again when the panel or a button changes size, and when buttons come or go
    useLayoutEffect(() => {
        const row = ref.current;
        const buttons = row?.parentElement;
        const panel = buttons?.parentElement;
        if (!row || !buttons || !panel) return;

        let frame = 0;
        const resize = new ResizeObserver(() => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => layOut(row, buttons, panel));
        });
        const update = () => {
            resize.disconnect();
            for (const el of [panel, ...buttons.children, ...row.children]) resize.observe(el);
            layOut(row, buttons, panel);
        };
        const mutation = new MutationObserver(update);
        mutation.observe(buttons, { childList: true });
        mutation.observe(row, { childList: true });
        update();
        return () => {
            cancelAnimationFrame(frame);
            resize.disconnect();
            mutation.disconnect();
            buttons.removeAttribute(BUTTONS_MARK);
            panel.removeAttribute(PANEL_MARK);
        };
    }, [hidden]);

    if (hidden) return null;

    return (
        <div ref={ref} className="vc-user-area-btns">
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

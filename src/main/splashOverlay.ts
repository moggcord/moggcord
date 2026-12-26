/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { StartAction, StartWindow } from "@shared/startView";
import type { BrowserWindow } from "electron";

import { bindWindowInject, isLiveWindow } from "./safeWebContents";
import { MOGGCORD_AVATAR_DATA_URL as DATA_URL } from "./splashAssets";

const OVERLAY_ID = "moggcord-splash-overlay";
const BRIDGE = "moggcordStart";

const CSS = `
#${OVERLAY_ID} {
    position: fixed;
    inset: 0;
    z-index: 2147483647;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 0 20px;
    background: radial-gradient(circle at 50% 38%, #1d1b2e 0%, #0c0b14 72%);
    color: #fff;
    font-family: "gg sans", "Segoe UI", system-ui, sans-serif;
    text-align: center;
    text-wrap: balance;
    user-select: none;
    pointer-events: none;
    animation: mgSplashFade .35s ease both;
}
#${OVERLAY_ID} .mg-ring {
    position: relative;
    flex: none;
    width: 108px;
    height: 108px;
    margin-bottom: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: width .25s ease, height .25s ease, margin .25s ease;
}
#${OVERLAY_ID} .mg-ring::before {
    content: "";
    position: absolute;
    inset: -7px;
    border-radius: 50%;
    background: conic-gradient(from 0deg, #a855f7, #6366f1, #ec4899, #a855f7);
    animation: mgSpin 1.6s linear infinite;
    filter: blur(3px);
}
#${OVERLAY_ID} .mg-avatar {
    position: relative;
    width: 89%;
    height: 89%;
    border-radius: 50%;
    background-image: url(${DATA_URL});
    background-size: cover;
    background-position: center;
    box-shadow: 0 0 0 4px #0c0b14, 0 8px 26px rgba(0, 0, 0, .55);
    animation: mgPulse 2s ease-in-out infinite;
}
#${OVERLAY_ID} .mg-title {
    font-size: 17px;
    font-weight: 600;
    letter-spacing: .3px;
}
#${OVERLAY_ID} .mg-title b {
    color: #c4b5fd;
}
#${OVERLAY_ID} .mg-title::after {
    content: "";
    animation: mgDots 1.4s steps(1, end) infinite;
}
#${OVERLAY_ID} .mg-status {
    min-height: 17px;
    margin-top: 6px;
    color: #aaa6c3;
    font-size: 13px;
    line-height: 17px;
}
#${OVERLAY_ID} .mg-bar {
    width: 180px;
    height: 4px;
    margin-top: 12px;
    border-radius: 2px;
    background: rgba(255, 255, 255, .1);
    overflow: hidden;
    visibility: hidden;
}
#${OVERLAY_ID} .mg-bar[aria-valuenow] {
    visibility: visible;
}
#${OVERLAY_ID} .mg-bar i {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: inherit;
    background: linear-gradient(90deg, #6366f1, #a855f7);
    transform: translateX(-100%);
    transition: transform .3s ease;
}
#${OVERLAY_ID} .mg-hint,
#${OVERLAY_ID} .mg-buttons {
    display: none;
}
#${OVERLAY_ID}.mg-trouble .mg-ring {
    width: 64px;
    height: 64px;
    margin-bottom: 16px;
}
#${OVERLAY_ID}.mg-trouble .mg-title::after,
#${OVERLAY_ID}.mg-trouble .mg-status:empty,
#${OVERLAY_ID}.mg-trouble .mg-bar:not([aria-valuenow]) {
    display: none;
}
#${OVERLAY_ID}.mg-trouble .mg-hint {
    display: block;
    margin: 12px 0 0;
    color: #e6e3f5;
    font-size: 13px;
    line-height: 18px;
}
#${OVERLAY_ID}.mg-trouble .mg-buttons {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
    margin-top: 14px;
}
#${OVERLAY_ID} button {
    padding: 8px 12px;
    border: 0;
    border-radius: 8px;
    background: rgba(255, 255, 255, .1);
    color: #fff;
    font: 600 13px/18px "gg sans", "Segoe UI", system-ui, sans-serif;
    cursor: pointer;
    pointer-events: auto;
    -webkit-app-region: no-drag;
}
#${OVERLAY_ID} button:first-child {
    background: #7c3aed;
}
#${OVERLAY_ID} button:hover {
    filter: brightness(1.15);
}
#${OVERLAY_ID} button:focus-visible {
    outline: 2px solid #c4b5fd;
    outline-offset: 2px;
}
#${OVERLAY_ID} button:disabled {
    opacity: .5;
    cursor: default;
    filter: none;
}
@keyframes mgSpin { to { transform: rotate(360deg); } }
@keyframes mgPulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.06); } }
@keyframes mgSplashFade { from { opacity: 0; } to { opacity: 1; } }
@keyframes mgDots {
    0% { content: ""; }
    25% { content: "."; }
    50% { content: ".."; }
    75% { content: "..."; }
}
@media (prefers-reduced-motion: reduce) {
    #${OVERLAY_ID}, #${OVERLAY_ID} * { transition: none; }
    #${OVERLAY_ID} .mg-ring::before, #${OVERLAY_ID} .mg-avatar { animation: none; }
}
`;

const BUILD_DOM = `(function () {
    if (document.getElementById(${JSON.stringify(OVERLAY_ID)})) return;
    function add(tag, name, parent) {
        var element = document.createElement(tag);
        if (name) element.className = name;
        parent.appendChild(element);
        return element;
    }
    var root = document.createElement("div");
    root.id = ${JSON.stringify(OVERLAY_ID)};
    add("div", "mg-avatar", add("div", "mg-ring", root));
    var title = add("div", "mg-title", root);
    var status = add("div", "mg-status", root);
    var bar = add("div", "mg-bar", root), fill = add("i", "", bar);
    var hint = add("p", "mg-hint", root);
    var buttons = add("div", "mg-buttons", root);
    var clicked = function () { }, shown = "";
    status.setAttribute("role", "status");
    hint.setAttribute("role", "alert");
    bar.setAttribute("role", "progressbar");
    window.${BRIDGE} = {
        nextClick: function () { return new Promise(function (done) { clicked = done; }); },
        render: function (view) {
            var parts = view.title.split("{name}");
            title.textContent = parts[0];
            add("b", "", title).textContent = "Moggcord";
            title.appendChild(document.createTextNode(parts[1] || ""));
            if (status.textContent !== view.status) status.textContent = view.status;
            if (view.percent === null) bar.removeAttribute("aria-valuenow");
            else bar.setAttribute("aria-valuenow", view.percent);
            fill.style.transform = "translateX(" + ((view.percent || 0) - 100) + "%)";
            root.classList.toggle("mg-trouble", !!view.hint);
            if (hint.textContent !== view.hint) hint.textContent = view.hint;
            var wanted = JSON.stringify(view.buttons);
            if (wanted === shown) return;
            shown = wanted;
            buttons.textContent = "";
            view.buttons.forEach(function (item) {
                var button = add("button", "", buttons);
                button.textContent = item.label;
                button.onclick = function () {
                    buttons.querySelectorAll("button").forEach(function (other) { other.disabled = true; });
                    shown = "";
                    clicked(item.action);
                };
            });
        }
    };
    (document.body || document.documentElement).appendChild(root);
})();`;

const installed = new WeakSet<BrowserWindow>();
const contents = new WeakMap<BrowserWindow, StartWindow>();

function run(win: BrowserWindow, code: string) {
    return isLiveWindow(win) ? win.webContents.executeJavaScript(code, true) : Promise.reject(new Error("The start window is gone"));
}

/** Shows the state of the start in Discord's start window */
export function renderSplash(win: BrowserWindow, content: StartWindow) {
    contents.set(win, content);
    if (installed.has(win)) run(win, `window.${BRIDGE} && ${BRIDGE}.render(${JSON.stringify(content)})`).catch(() => { });
}

async function listenForClicks(win: BrowserWindow, onAction: (action: StartAction) => void) {
    while (isLiveWindow(win)) onAction(await run(win, `${BRIDGE}.nextClick()`));
}

/**
 * Visually overlays Discord's own splash window with Moggcord branding.
 * Only paints on top of the existing splash; the underlying window keeps
 * Discord's startup IPC intact so the main window still opens normally.
 */
export function installMoggcordSplashOverlay(win: BrowserWindow, onAction: (action: StartAction) => void) {
    if (installed.has(win)) return;
    installed.add(win);

    let listening = false;
    bindWindowInject(win, () => {
        win.webContents.insertCSS(CSS).catch(() => { });
        run(win, BUILD_DOM).then(() => {
            const content = contents.get(win);
            if (content) renderSplash(win, content);
            if (listening) return;
            listening = true;
            return listenForClicks(win, onAction);
        }).catch(() => { });
    });
}

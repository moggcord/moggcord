/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import type { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Link } from "@components/Link";
import { Paragraph } from "@components/Paragraph";
import { copyToClipboard } from "@utils/clipboard";
import { classNameFactory } from "@utils/css";
import { ModalCloseButton, ModalContent, ModalHeader, ModalRoot, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import type { Message, RenderModalProps, User } from "@vencord/discord-types";
import { ChannelStore, Menu, React, UserStore } from "@webpack/common";

import { AUTO_TAG, DEFAULT_COLOR, shouldMark } from "./core";
import { changeMember, createInvite, disconnect, editTag, initialize, joinList, leaveList, markContact, type Member, members, report, startPairing, state, status, subscribe, sync } from "./store";

const cl = classNameFactory("vc-shared-user-tags-");
const POLL_MS = 15_000;
let timer: ReturnType<typeof setInterval> | undefined;
const settings = definePluginSettings({
    automatic: { type: OptionType.BOOLEAN, description: "Nach erfolgreich gesendeten Einzel-DMs automatisch „bereits angeschrieben“ setzen.", default: true }
});

function useTags() {
    const [, refresh] = React.useReducer(n => n + 1, 0);
    React.useEffect(() => subscribe(refresh), []);
}
function Tags({ userId }: { userId: string; }) {
    useTags();
    const entries = [
        ...Object.entries(state.tags[userId] ?? {}).map(([label, color]) => ({ label, color, source: "Von dir" })),
        ...state.subscriptions.flatMap(list => Object.entries(list.tags[userId] ?? {}).map(([label, color]) => ({ label, color, source: `Von @${list.ownerName ?? list.name}` })))
    ];
    if (!entries.length) return null;
    return <span className={cl("badges")}>{entries.map(({ label, color, source }, index) => <span key={index}
        className={cl("badge")} style={{ borderColor: color }} title={`${label} · ${source}`} aria-label={`${label} · ${source}`}>{label}</span>)}</span>;
}
const SafeTags = ErrorBoundary.wrap(Tags, { noop: true });

function TagEditor({ user, rootProps }: { user: User; rootProps: RenderModalProps; }) {
    useTags();
    const [label, setLabel] = React.useState("");
    const [color, setColor] = React.useState(DEFAULT_COLOR);
    const [error, setError] = React.useState("");
    async function action(label: string, kind: "add" | "remove" = "add") {
        try { await editTag(user.id, label, color, kind); setLabel(""); setError(""); }
        catch (error) { setError(String(error)); }
    }
    return <ModalRoot {...rootProps}>
        <ModalHeader><h2>ClientTags für {user.username}</h2><ModalCloseButton onClick={rootProps.onClose} /></ModalHeader>
        <ModalContent><div className={cl("panel")}>
            <SafeTags userId={user.id} />
            <label>Eigener Tag<input value={label} maxLength={40} onChange={event => setLabel(event.currentTarget.value)} /></label>
            <label>Farbe<input type="color" value={color} onChange={event => setColor(event.currentTarget.value)} /></label>
            <button disabled={!label.trim()} onClick={() => void action(label)}>Tag hinzufügen</button>
            <div className={cl("row")}>{["Staff", "Bestie", AUTO_TAG].map(tag => <button key={tag} onClick={() => void action(tag)}>{tag}</button>)}</div>
            {Object.keys(state.tags[user.id] ?? {}).map(tag => <button key={tag} onClick={() => void action(tag, "remove")}>„{tag}“ entfernen</button>)}
            {error && <p role="alert">{error}</p>}
            <Paragraph>Eigene Tags stehen zuerst. Die Herkunft geteilter Tags siehst du beim Darüberfahren. Geteilte Tags ändert der Besitzer.</Paragraph>
        </div></ModalContent>
    </ModalRoot>;
}

function Connections() {
    useTags();
    const [code, setCode] = React.useState("");
    const [roster, setRoster] = React.useState<Member[] | undefined>();
    const [message, setMessage] = React.useState("");
    const [busy, setBusy] = React.useState(false);
    async function act(callback: () => Promise<unknown>) {
        setBusy(true); setMessage("");
        try { await callback(); setMessage("Fertig."); }
        catch (error) { setMessage(String(error)); }
        finally { setBusy(false); }
    }
    async function manage(userId: string, action: "remove" | "ban" | "unban") {
        await changeMember(userId, action); setRoster(await members());
    }
    return <div className={cl("panel")}>
        <Paragraph>Eigene Tags funktionieren lokal. Verbinde dein Moggcord-Konto für den Abgleich zwischen Desktop und Web und um Listen mit Freunden zu teilen. Dabei werden User-IDs, Tagtexte und Farben auf moggcord.cc gespeichert. Nachrichteninhalte werden nicht übertragen. Bestehende lokale Tags werden mit deiner Kontoliste zusammengeführt.</Paragraph>
        <p role="status">{status} {state.pending.length > 0 && `${state.pending.length} Änderungen warten auf Synchronisierung.`}</p>
        {!state.token && <button disabled={busy} onClick={() => void act(startPairing)}>Moggcord-Konto verbinden</button>}
        {state.pairing && <>
            <label>Verbindungscode<input readOnly value={state.pairing.userCode} /></label>
            <Link href={state.pairing.verificationUrl}>Auf moggcord.cc mit deinem Konto bestätigen</Link>
            <Paragraph>Bestätige diesen Code nur in deinem eigenen Moggcord-Konto. Er gilt zehn Minuten.</Paragraph>
        </>}
        {state.token && <>
            <Paragraph>Verbunden als {state.user ? `@${state.user.username}` : "Moggcord-Mitglied"}.</Paragraph>
            <button disabled={busy} onClick={() => void act(startPairing)}>Anmeldung erneuern</button>
            <button disabled={busy} onClick={() => void act(disconnect)}>Konto trennen</button>
            <h3>Deine Liste teilen</h3>
            <Paragraph>Einladungen geben angemeldeten Moggcord-Mitgliedern Lesezugriff auf alle Tags deiner Kontoliste. Mitglieder können deine Tags nicht ändern. Ein neuer Code ersetzt den bisherigen Einladungscode; bestehende Mitglieder bleiben verbunden.</Paragraph>
            <button disabled={busy} onClick={() => void act(createInvite)}>Neuen Einladungscode erstellen</button>
            {state.invite && <label>Einladungscode<input readOnly value={state.invite} /><button onClick={() => { if (state.invite) void copyToClipboard(state.invite); }}>Code kopieren</button></label>}
            <h3>Liste eines Freundes einbinden</h3>
            <label>Einladungscode<input value={code} autoComplete="off" placeholder="MCT-…" onChange={event => setCode(event.currentTarget.value)} /></label>
            <button disabled={busy || !code.trim()} onClick={() => void act(async () => { await joinList(code); setCode(""); })}>Liste beitreten</button>
            {state.subscriptions.map(list => <div className={cl("row")} key={list.id}>
                <span>{list.name} · @{list.ownerName}</span>
                <button disabled={busy} onClick={() => void act(() => leaveList(list.id))}>Liste verlassen</button>
            </div>)}
            <h3>Mitglieder deiner Liste</h3>
            <button disabled={busy} onClick={() => void act(async () => { setRoster(await members()); })}>Mitglieder laden / aktualisieren</button>
            <Paragraph>Entfernte Mitglieder können mit einem gültigen Code erneut beitreten. Gebannte Konten bleiben bis zum Entbannen gesperrt. Entbannen erlaubt einen erneuten Beitritt; es verbindet das Mitglied nicht automatisch. Bereits kopierte Tags lassen sich nicht zurückholen.</Paragraph>
            {roster?.length === 0 && <Paragraph>Noch keine Mitglieder.</Paragraph>}
            {roster?.map(member => <div className={cl("row")} key={member.id}>
                <Link href={`https://moggcord.cc/profile/@${encodeURIComponent(member.username)}`}>@{member.username}</Link>
                <span>{member.status === "active" ? "Verbunden" : member.status === "banned" ? "Gebannt" : "Entfernt"}</span>
                {member.status === "active" && <button disabled={busy} onClick={() => void act(() => manage(member.id, "remove"))}>Entfernen</button>}
                {member.status !== "banned" && <button disabled={busy} onClick={() => void act(() => manage(member.id, "ban"))}>Bannen</button>}
                {member.status === "banned" && <button disabled={busy} onClick={() => void act(() => manage(member.id, "unban"))}>Entbannen</button>}
            </div>)}
        </>}
        <button disabled={busy} onClick={() => void act(sync)}>Jetzt synchronisieren</button>
        <Paragraph>Der automatische Abgleich läuft alle 15 Sekunden. Persönliche Anfragen sind nicht Bestandteil dieser Version.</Paragraph>
        {message && <p role="status">{message}</p>}
    </div>;
}
const userMenu: NavContextMenuPatchCallback = (children, { user }: { user?: User; }) => {
    if (user) children.push(<Menu.MenuItem id="moggcord-client-tags" label="ClientTags verwalten" action={() => openModal(rootProps => <TagEditor user={user} rootProps={rootProps} />)} />);
};
export default definePlugin({
    name: "ClientTags",
    description: "Eigene User-Tags, Live-Freigaben per Einladung und Mitgliederverwaltung über dein Moggcord-Konto.",
    authors: [{ name: "Moggcord contributors", id: 0n }],
    dependencies: ["MessageDecorationsAPI", "MemberListDecoratorsAPI"],
    settings,
    settingsAboutComponent: ErrorBoundary.wrap(Connections, { noop: true }),
    contextMenus: { "user-context": userMenu },
    start() { void initialize().then(sync).catch(report); timer = setInterval(() => { void sync(); }, POLL_MS); },
    stop() { clearInterval(timer); timer = undefined; },
    flux: {
        MESSAGE_CREATE(event: { optimistic?: boolean; message: Message; channelId?: string; }) {
            if (!settings.store.automatic || !event.message) return;
            const userId = shouldMark(event, UserStore.getCurrentUser()?.id, ChannelStore.getChannel(event.channelId ?? event.message.channel_id));
            if (userId) void markContact(userId).catch(report);
        },
        CONNECTION_OPEN() { void sync(); }
    },
    renderMessageDecoration: ({ message }: { message: Message; }) => <SafeTags userId={message.author.id} />,
    renderMemberListDecorator: ({ user }: { user: User; }) => user ? <SafeTags userId={user.id} /> : null
});

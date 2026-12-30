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

import { AUTO_TAG, DEFAULT_COLOR, MAX_BULK_USERS, parseUserIds, shouldMark } from "./core";
import { changeMember, createInvite, disconnect, editTag, editTags, initialize, joinList, leaveList, markContact, type Member, members, report, startPairing, state, status, subscribe, sync } from "./store";

const cl = classNameFactory("vc-client-tags-");
const POLL_MS = 15_000;
const MAX_IMPORT_BYTES = 256 * 1024;
let timer: ReturnType<typeof setInterval> | undefined;
const settings = definePluginSettings({
    manager: { type: OptionType.COMPONENT, component: ErrorBoundary.wrap(Connections, { noop: true }) },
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
    const [listId, setListId] = React.useState("");
    const selected = listId ? state.subscriptions.find(list => list.id === listId) : undefined;
    const canEdit = !listId || selected?.canEdit;
    const currentTags = listId ? selected?.tags[user.id] ?? {} : state.tags[user.id] ?? {};
    async function action(label: string, kind: "add" | "remove" = "add") {
        try { await editTag(user.id, label, color, kind, listId || undefined); setLabel(""); setError(""); }
        catch (error) { setError(String(error)); }
    }
    return <ModalRoot {...rootProps}>
        <ModalHeader><h2>ClientTags für {user.username}</h2><ModalCloseButton onClick={rootProps.onClose} /></ModalHeader>
        <ModalContent><div className={cl("panel")}>
            <SafeTags userId={user.id} />
            <label>Speichern in<select value={listId} onChange={event => setListId(event.currentTarget.value)}>
                <option value="">Meine Tags</option>
                {state.subscriptions.filter(list => list.canEdit).map(list => <option value={list.id} key={list.id}>{list.name} · gemeinsam</option>)}
                {listId && !canEdit && <option value={listId}>Liste nicht mehr bearbeitbar</option>}
            </select></label>
            {listId && <Paragraph>Änderungen in dieser Liste werden für alle verbundenen Mitglieder sichtbar.</Paragraph>}
            {!canEdit && <p role="alert">Für diese Liste fehlen dir die Schreibrechte. Wähle eine andere Liste.</p>}
            <label>Tagtext<input value={label} maxLength={40} onChange={event => setLabel(event.currentTarget.value)} /></label>
            <label>Farbe<input type="color" value={color} onChange={event => setColor(event.currentTarget.value)} /></label>
            <button disabled={!canEdit || !label.trim()} onClick={() => void action(label)}>Tag hinzufügen</button>
            <div className={cl("row")}>{["Staff", "Bestie", AUTO_TAG].map(tag => <button disabled={!canEdit} key={tag} onClick={() => void action(tag)}>{tag}</button>)}</div>
            {Object.keys(currentTags).map(tag => <button disabled={!canEdit} key={tag} onClick={() => void action(tag, "remove")}>„{tag}“ entfernen</button>)}
            {error && <p role="alert">{error}</p>}
            <p role="status">{status}</p>
            <Paragraph>Eigene Tags stehen zuerst. Die Herkunft siehst du beim Darüberfahren. Gemeinsame Listen können der Besitzer und freigeschaltete Bearbeiter ändern.</Paragraph>
        </div></ModalContent>
    </ModalRoot>;
}

function BulkEditor() {
    useTags();
    const [text, setText] = React.useState("");
    const [label, setLabel] = React.useState("");
    const [color, setColor] = React.useState(DEFAULT_COLOR);
    const [listId, setListId] = React.useState("");
    const [message, setMessage] = React.useState("");
    const [error, setError] = React.useState("");
    const [busy, setBusy] = React.useState(false);
    const canEdit = !listId || state.subscriptions.some(list => list.id === listId && list.canEdit);
    let count = 0;
    let preview = "";
    let invalid = "";
    if (text.trim()) {
        try {
            const result = parseUserIds(text);
            count = result.userIds.length;
            preview = `${count} eindeutige User-IDs${result.duplicates ? `, ${result.duplicates} doppelte Einträge werden ausgelassen` : ""}.`;
        } catch (error) { invalid = error instanceof Error ? error.message : String(error); }
    }
    async function loadFile(file?: File) {
        if (!file) return;
        setBusy(true); setError(""); setMessage("");
        try {
            if (file.size > MAX_IMPORT_BYTES) throw new Error("Die Textdatei darf höchstens 256 KiB groß sein.");
            setText(await file.text());
            setMessage(`„${file.name}“ geladen. Prüfe die User-IDs und wähle anschließend eine Aktion.`);
        } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
        finally { setBusy(false); }
    }
    async function apply(kind: "add" | "remove") {
        setBusy(true); setError(""); setMessage("");
        try {
            const { userIds } = parseUserIds(text);
            const changed = await editTags(userIds, label, color, kind, listId || undefined);
            setMessage(changed ? `„${label.trim()}“ für ${changed} User ${kind === "add" ? "gesetzt" : "entfernt"}. ${state.token ? "Der Serverabgleich läuft. Beachte den Synchronisierungsstatus." : "Lokal gespeichert."}`
                : "Keine Änderungen nötig. Der Tag hat bei diesen Usern bereits den gewünschten Zustand.");
        } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
        finally { setBusy(false); }
    }
    return <>
        <h3>Mehrere User gleichzeitig markieren</h3>
        <Paragraph>Füge User-IDs untereinander ein oder lade eine Textdatei. Leerzeichen, Kommas und Semikolons sind ebenfalls erlaubt. Höchstens {MAX_BULK_USERS} verschiedene IDs pro Aktion.</Paragraph>
        <label>User-IDs<textarea rows={6} maxLength={MAX_IMPORT_BYTES} value={text} disabled={busy}
            placeholder={"123456789012345678\n234567890123456789"} onChange={event => { setText(event.currentTarget.value); setMessage(""); setError(""); }} /></label>
        <label>Textdatei laden (.txt oder .csv)<input type="file" accept=".txt,.csv,text/plain,text/csv" disabled={busy}
            onChange={event => void loadFile(event.currentTarget.files?.[0])} /></label>
        {preview && <p role="status">{preview}</p>}
        {invalid && <p role="alert">{invalid} Es wird keine Änderung ausgeführt.</p>}
        <label>Speichern in<select value={listId} disabled={busy} onChange={event => { setListId(event.currentTarget.value); setMessage(""); }}>
            <option value="">Meine Tags</option>
            {state.subscriptions.filter(list => list.canEdit).map(list => <option value={list.id} key={list.id}>{list.name} · gemeinsam</option>)}
            {listId && !canEdit && <option value={listId}>Liste nicht mehr bearbeitbar</option>}
        </select></label>
        {listId && <Paragraph>Die Aktion ändert die gemeinsame Liste für alle verbundenen Mitglieder.</Paragraph>}
        {!canEdit && <p role="alert">Für diese Liste fehlen dir die Schreibrechte. Wähle eine andere Liste.</p>}
        <label>Tagtext<input value={label} maxLength={40} disabled={busy} onChange={event => { setLabel(event.currentTarget.value); setMessage(""); }} /></label>
        <label>Farbe beim Hinzufügen<input type="color" value={color} disabled={busy} onChange={event => setColor(event.currentTarget.value)} /></label>
        <div className={cl("row")}>
            <button disabled={busy || !canEdit || !count || !!invalid || !label.trim()} onClick={() => void apply("add")}>Tag für {count} User hinzufügen</button>
            <button disabled={busy || !canEdit || !count || !!invalid || !label.trim()} onClick={() => void apply("remove")}>Tag für {count} User entfernen</button>
        </div>
        <Paragraph>Entfernen löscht nur den angegebenen Tag bei diesen IDs. Andere Tags bleiben erhalten. Es werden keine Discord-Nachrichten versendet.</Paragraph>
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
    </>;
}

function Connections() {
    useTags();
    const [code, setCode] = React.useState("");
    const [roster, setRoster] = React.useState<Member[] | undefined>();
    const [message, setMessage] = React.useState("");
    const [busy, setBusy] = React.useState(false);
    const [tab, setTab] = React.useState<"account" | "lists" | "members" | "bulk">("account");
    async function act(callback: () => Promise<unknown>) {
        setBusy(true); setMessage("");
        try { await callback(); setMessage("Fertig."); }
        catch (error) { setMessage(String(error)); }
        finally { setBusy(false); }
    }
    async function manage(userId: string, action: "remove" | "ban" | "unban" | "editor" | "viewer") {
        await changeMember(userId, action); setRoster(await members());
    }
    return <div className={cl("settings")}>
        <div className={cl("tabs")} role="group" aria-label="ClientTags-Bereiche">
            {([["account", "Konto"], ["lists", "Listen"], ["members", "Mitglieder"], ["bulk", "Sammelaktion"]] as const).map(([id, title]) => <button key={id}
                disabled={busy} aria-pressed={tab === id} onClick={() => {
                    setTab(id); setMessage("");
                    if (id === "members" && state.token) void act(async () => { setRoster(await members()); });
                }}>{title}</button>)}
        </div>
        <div className={cl("panel")}>
        <p role="status">{status} {state.pending.length > 0 && `${state.pending.length} Änderungen warten auf Synchronisierung.`}</p>
        {tab === "account" && <>
        <Paragraph>Eigene Tags funktionieren lokal. Verbinde dein Moggcord-Konto, um sie zwischen Desktop und Web abzugleichen und mit Freunden zu teilen.</Paragraph>
        {!state.token && <button disabled={busy} onClick={() => void act(startPairing)}>Moggcord-Konto verbinden</button>}
        {state.pairing && <>
            <label>Verbindungscode<input readOnly value={state.pairing.userCode} /></label>
            <Link href={state.pairing.verificationUrl}>Auf moggcord.cc mit deinem Konto bestätigen</Link>
            <Paragraph>Bestätige diesen Code nur in deinem eigenen Moggcord-Konto. Er gilt zehn Minuten.</Paragraph>
        </>}
        {state.token && <>
            <Paragraph>Verbunden als {state.user ? `@${state.user.username}` : "Moggcord-Mitglied"}.</Paragraph>
            <button disabled={busy} onClick={() => void act(startPairing)}>Anmeldung erneuern</button>
            <button disabled={busy} onClick={() => void act(async () => { await disconnect(); setRoster(undefined); })}>Konto trennen</button>
        </>}
        <details><summary>Synchronisierung und Datenschutz</summary>
            <Paragraph>Beim Verbinden werden User-IDs, Tagtexte und Farben auf moggcord.cc gespeichert und bestehende lokale Tags mit deiner Kontoliste zusammengeführt. Nachrichteninhalte werden nicht übertragen. Automatische DM-Markierungen werden immer in deinen eigenen Tags gespeichert.</Paragraph>
        </details>
        </>}
        {tab !== "account" && tab !== "bulk" && !state.token && <Paragraph>Verbinde zuerst unter „Konto“ dein Moggcord-Konto.</Paragraph>}
        {tab === "bulk" && <BulkEditor />}
        {tab === "lists" && state.token && <>
            <h3>Deine Liste teilen</h3>
            <Paragraph>Neue Mitglieder dürfen zunächst nur lesen. Unter „Mitglieder“ kannst du Schreibrechte vergeben. Ein neuer Code ersetzt den alten; bestehende Mitglieder bleiben verbunden.</Paragraph>
            <button disabled={busy} onClick={() => void act(createInvite)}>Neuen Einladungscode erstellen</button>
            {state.invite && <label>Einladungscode<input readOnly value={state.invite} /><button onClick={() => { if (state.invite) void copyToClipboard(state.invite); }}>Code kopieren</button></label>}
            <h3>Liste eines Freundes einbinden</h3>
            <label>Einladungscode<input value={code} autoComplete="off" placeholder="MCT-…" onChange={event => setCode(event.currentTarget.value)} /></label>
            <button disabled={busy || !code.trim()} onClick={() => void act(async () => { await joinList(code); setCode(""); })}>Liste beitreten</button>
            {state.subscriptions.map(list => <div className={cl("row")} key={list.id}>
                <span>{list.name} · @{list.ownerName}</span>
                <span className={cl("role")}>{list.canEdit ? "Bearbeiter" : "Nur lesen"}</span>
                <button disabled={busy} onClick={() => void act(() => leaveList(list.id))}>Liste verlassen</button>
            </div>)}
        </>}
        {tab === "members" && state.token && <>
            <h3>Mitglieder deiner Liste</h3>
            <button disabled={busy} onClick={() => void act(async () => { setRoster(await members()); })}>Mitglieder laden / aktualisieren</button>
            <Paragraph>Bearbeiter dürfen gemeinsame Tags hinzufügen, ändern und entfernen. Einladungen und die Mitgliederverwaltung bleiben beim Besitzer. Schreibrechte können jederzeit entzogen werden.</Paragraph>
            <details><summary>Entfernen, Bannen und Entbannen</summary><Paragraph>Entfernte Mitglieder können mit einem gültigen Code wieder beitreten. Gebannte Konten bleiben bis zum Entbannen gesperrt. Ein erneuter Beitritt beginnt mit Leserechten. Bereits kopierte Tags lassen sich nicht zurückholen.</Paragraph></details>
            {roster?.length === 0 && <Paragraph>Noch keine Mitglieder.</Paragraph>}
            {roster?.map(member => <div className={cl("row")} key={member.id}>
                <Link href={`https://moggcord.cc/profile/@${encodeURIComponent(member.username)}`}>@{member.username}</Link>
                <span>{member.status === "active" ? "Verbunden" : member.status === "banned" ? "Gebannt" : "Entfernt"}</span>
                {member.status === "active" && <span className={cl("role")}>{member.role === "editor" ? "Bearbeiter" : "Nur lesen"}</span>}
                {member.status === "active" && <button disabled={busy} onClick={() => void act(() => manage(member.id, member.role === "editor" ? "viewer" : "editor"))}>{member.role === "editor" ? "Schreibrechte entziehen" : "Schreibrechte geben"}</button>}
                {member.status === "active" && <button disabled={busy} onClick={() => void act(() => manage(member.id, "remove"))}>Entfernen</button>}
                {member.status !== "banned" && <button disabled={busy} onClick={() => void act(() => manage(member.id, "ban"))}>Bannen</button>}
                {member.status === "banned" && <button disabled={busy} onClick={() => void act(() => manage(member.id, "unban"))}>Entbannen</button>}
            </div>)}
        </>}
        <button disabled={busy} onClick={() => void act(sync)}>Jetzt synchronisieren</button>
        <Paragraph>Automatischer Abgleich alle 15 Sekunden.</Paragraph>
        {message && <p role="status">{message}</p>}
        </div>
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

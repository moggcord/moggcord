/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { Button } from "@components/Button";
import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { React, useEffect, useRef, useState } from "@webpack/common";

import type { VoiceStereoDiagnostics } from "./driverless";
import { EQ_FREQUENCIES, MAX_EQ_GAIN, MAX_INPUT_GAIN, MAX_MICROPHONE_OUTPUT_BOOST, MAX_MUSIC_VOLUME } from "./dsp";
import { Icon, type IconName } from "./icons";
import type { OnlineSound } from "./online";
import type { AudioDevice, SoundboardController, SoundboardSettings, SoundboardSnapshot } from "./types";

const cl = classNameFactory("sbst-");
const SLOT_COUNT = 12;
const SLOT_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "="];
const MICROPHONE_PRESETS = [{ name: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, { name: "Clear voice", gains: [-6, -4, -2, 0, 1, 2, 3, 2, 0, -2] }, { name: "Warm", gains: [2, 3, 2, 1, 0, -1, 0, 0, -1, -2] }];
const MUSIC_PRESETS = [{ name: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, { name: "Bass", gains: [6, 5, 3, 1, 0, -1, 0, 1, 1, 0] }, { name: "Vocal", gains: [-2, -1, 0, 2, 3, 2, 1, 0, 0, -1] }];
const MICROPHONE_TABS = [{ id: "voice", name: "Voice" }, { id: "equalizer", name: "Equalizer" }, { id: "spatial", name: "8D" }] as const;
const PITCH_PRESETS = [{ name: "Deep", value: -4 }, { name: "Natural", value: 0 }, { name: "Bright", value: 4 }];
const SPATIAL_MODES = [{ id: "orbit", name: "Orbit" }, { id: "sweep", name: "Sweep" }, { id: "ping-pong", name: "Ping-pong" }] as const;
const SPATIAL_PRESETS = [{ name: "Slow", value: 0.25 }, { name: "Quick", value: 2 }, { name: "Fast", value: 6 }];
const PAGES = [
    { id: "soundboard", name: "Soundboard", icon: "wave", description: "Your pads, sound library and online sounds." },
    { id: "music", name: "Music", icon: "music", description: "Play music into voice with its own EQ and queue." },
    { id: "microphone", name: "Microphone", icon: "mic", description: "Input device, levels, processing and monitoring." },
    { id: "effects", name: "Effects", icon: "sliders", description: "Pitch, stereo, equalizer and 8D for your microphone." },
    { id: "voice", name: "Voice", icon: "headphones", description: "What is sent to Discord and a check of the connection." }
] as const satisfies readonly { id: string; name: string; icon: IconName; description: string; }[];
const GAUGE_TICKS = Array.from({ length: 44 }, (_, index) => -135 + index * 270 / 43);
const METER_TICKS = 48;
const VOICE_STATES = { live: "Live in voice", waiting: "Waiting for a call", off: "Not sending" };
const fill = (value: number, min: number, max: number) => ({ "--sbst-fill": `${Math.max(0, Math.min(100, (value - min) / (max - min || 1) * 100))}%` }) as React.CSSProperties;
const decibels = (value: number) => `${value > 0 ? "+" : ""}${value} dB`;
const time = (value: number) => {
    const seconds = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

function Level({ label, value }: { label: string; value: number; }) {
    return <meter className={cl("level")} aria-label={label} min={0} max={1} value={Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0} />;
}

function Slider({ label, value, min = 0, max = 100, step = 1, unit = "%", icon, disabled, formatValue, onChange }: { label: string; value: number; min?: number; max?: number; step?: number; unit?: string; icon?: IconName; disabled?: boolean; formatValue?(value: number): string; onChange(value: number): void; }) {
    const [draft, setDraft] = useState<string | null>(null);
    const readout = formatValue ? formatValue(value) : unit === "dB" ? decibels(value) : `${Number(value.toFixed(10))}${unit}`;
    const commit = () => {
        if (draft === null) return;
        const parsed = draft.trim() ? Number(draft) : NaN;
        setDraft(null);
        if (!Number.isFinite(parsed)) return;
        const bounded = Math.min(max, Math.max(min, parsed));
        const ticks = Math.round(Number(((bounded - min) / step).toFixed(10)));
        const next = Math.min(max, Math.max(min, Number((min + ticks * step).toFixed(10))));
        if (next !== value) onChange(next);
    };
    return <div className={cl("slider-row")}>
        <span className={cl("slider-caption")}><span>{icon && <Icon name={icon} />} {label}</span><span className={cl("slider-value")} title={readout}><input type="number" min={min} max={max} step={step} value={draft ?? value} disabled={disabled} aria-label={`${label} value`} aria-valuetext={readout} onFocus={() => setDraft(String(value))} onChange={event => setDraft(event.currentTarget.value)} onBlur={commit} onKeyDownCapture={event => {
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Escape") setDraft(null);
            else commit();
        }} /><span aria-hidden="true">{unit}</span></span></span>
        <input type="range" style={fill(value, min, max)} min={min} max={max} step={step} value={value} disabled={disabled} onChange={event => { setDraft(null); onChange(Number(event.currentTarget.value)); }} aria-label={label} aria-valuetext={readout} />
    </div>;
}

function Switch({ label, value, onChange, disabled, children }: { label: string; value: boolean; onChange(value: boolean): void; disabled?: boolean; children?: React.ReactNode; }) {
    return <Button variant="none" className={cl("switch", { checked: value })} role="switch" aria-checked={value} aria-label={label} disabled={disabled} onClick={() => onChange(!value)}>
        <span className={cl("switch-label")}>{children ?? label}</span><span className={cl("switch-track")}><span /></span>
    </Button>;
}

function DeviceSelect({ label, value, devices, placeholder, onChange, disabled }: { label: string; value: string; devices: AudioDevice[]; placeholder: string; onChange(value: string): void; disabled?: boolean; }) {
    return <label className={cl("device")}><span>{label}</span><select value={value} onChange={event => onChange(event.currentTarget.value)} disabled={disabled}>
        <option value="">{placeholder}</option>
        {devices.map(device => <option value={device.id} key={device.id}>{device.label}</option>)}
    </select></label>;
}

function Equalizer({ label, enabled, gains, presets, compact = false, disabled, onEnabledChange, onChange, onPreset }: { label: "Microphone" | "Music"; enabled: boolean; gains: number[]; presets: { name: string; gains: number[]; }[]; compact?: boolean; disabled?: boolean; onEnabledChange(value: boolean): void; onChange(values: number[]): void; onPreset(values: number[]): void; }) {
    const values = EQ_FREQUENCIES.map((_, index) => Number.isFinite(gains[index]) ? gains[index] : 0);
    return <section className={cl("equalizer", { compact })} aria-label={`${label} equalizer`}>
        <div className={cl("eq-heading")}><h3>{label} EQ</h3><Switch label={`${label} EQ enabled`} value={enabled} disabled={disabled} onChange={onEnabledChange}>Enabled</Switch></div>
        <div className={cl("eq-presets")} aria-label={`${label} EQ presets`}>{presets.map(preset => <Button key={preset.name} variant="none" className={cl("eq-preset", { selected: preset.gains.every((gain, index) => gain === values[index]) })} disabled={disabled} aria-label={`${label} EQ ${preset.name} preset`} onClick={() => onPreset([...preset.gains])}>{preset.name}</Button>)}<Button variant="none" className={cl("eq-preset")} disabled={disabled} onClick={() => onChange(EQ_FREQUENCIES.map(() => 0))} aria-label={`Reset ${label.toLowerCase()} EQ`}>Reset</Button></div>
        <div className={cl("eq-bands")}>{EQ_FREQUENCIES.map((frequency, index) => <label key={frequency} className={cl("eq-band")}>
            <span className={cl("eq-gain")}>{values[index] > 0 ? "+" : ""}{values[index]}</span>
            <input type="range" className={cl("eq-fader")} min={-MAX_EQ_GAIN} max={MAX_EQ_GAIN} step={1} value={values[index]} disabled={disabled || !enabled} aria-label={`${label} EQ ${frequency} Hz`} aria-valuetext={decibels(values[index])} aria-orientation="vertical" onChange={event => onChange(values.map((value, band) => band === index ? Number(event.currentTarget.value) : value))} />
            <span>{frequency >= 1000 ? `${frequency / 1000}k` : frequency}</span>
        </label>)}</div>
        <span className={cl("eq-caption")}>Frequency in Hz · Gain in dB</span>
    </section>;
}

function PanelView({ engine, onClose, diagnoseVoice, searchOnline, fetchOnline }: { engine: SoundboardController; onClose?: () => void; diagnoseVoice?: () => Promise<VoiceStereoDiagnostics>; searchOnline?: (query: string, page?: number) => Promise<OnlineSound[]>; fetchOnline?: (sound: OnlineSound) => Promise<Blob>; }) {
    const [snapshot, setSnapshot] = useState<SoundboardSnapshot>(() => engine.getSnapshot());
    const [query, setQuery] = useState("");
    const [favoritesOnly, setFavoritesOnly] = useState(false);
    const [assigningSlot, setAssigningSlot] = useState<number | null>(null);
    const [page, setPage] = useState<typeof PAGES[number]["id"]>("soundboard");
    const [microphoneTab, setMicrophoneTab] = useState<typeof MICROPHONE_TABS[number]["id"]>("voice");
    const microphoneTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const [actionError, setActionError] = useState<string | null>(null);
    const [checkingStereo, setCheckingStereo] = useState(false);
    const [stereoDiagnostics, setStereoDiagnostics] = useState<VoiceStereoDiagnostics | null>(null);
    const [libraryMode, setLibraryMode] = useState<"local" | "online">("local");
    const [onlineQuery, setOnlineQuery] = useState("");
    const [onlineSearchedQuery, setOnlineSearchedQuery] = useState("");
    const [onlineResults, setOnlineResults] = useState<OnlineSound[]>([]);
    const [onlineSearching, setOnlineSearching] = useState(false);
    const [onlineFetching, setOnlineFetching] = useState<Set<string>>(() => new Set());
    const [onlineError, setOnlineError] = useState("");
    const [onlineNotice, setOnlineNotice] = useState("");
    const onlineGeneration = useRef(0);
    const onlineSearchingGeneration = useRef<number | null>(null);
    const onlineMounted = useRef(true);
    const onlineMode = useRef<"local" | "online">("local");
    const onlineClipRequests = useRef(new Set<string>());
    const onlinePreviewGeneration = useRef(0);
    useEffect(() => {
        const unsubscribe = engine.subscribe(() => setSnapshot(engine.getSnapshot()));
        setSnapshot(engine.getSnapshot());
        return unsubscribe;
    }, [engine]);
    useEffect(() => {
        onlineMounted.current = true;
        return () => {
            onlineMounted.current = false;
            onlineGeneration.current++;
            onlineClipRequests.current.clear();
        };
    }, []);

    const { settings, busy } = snapshot;
    const currentTrack = snapshot.tracks.find(track => track.id === snapshot.currentTrackId);
    const results = snapshot.sounds.filter(sound => (!favoritesOnly || sound.favorite) && sound.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    const error = actionError ?? snapshot.error;
    const voiceState = snapshot.sending ? "live" : settings.sendToVoice ? "waiting" : "off";

    async function run(action: () => void | Promise<void>) {
        setActionError(null);
        try { await action(); }
        catch (error) { setActionError(error instanceof Error ? error.message : "The action could not be completed."); }
    }

    const changeSettings = (patch: Partial<SoundboardSettings>) => { void run(() => engine.updateSettings(patch)); };

    function selectLibraryMode(mode: "local" | "online") {
        if (mode === onlineMode.current) return;
        onlineMode.current = mode;
        onlineGeneration.current++;
        setOnlineSearching(false);
        setOnlineError("");
        setOnlineNotice("");
        setLibraryMode(mode);
        if (mode === "online") setAssigningSlot(null);
    }

    function changeOnlineQuery(value: string) {
        onlineGeneration.current++;
        setOnlineQuery(value);
        setOnlineSearching(false);
        setOnlineResults([]);
        setOnlineSearchedQuery("");
        setOnlineError("");
        setOnlineNotice("");
    }

    async function searchOnlineLibrary() {
        const search = onlineQuery.trim();
        if (!search || search.length > 100) {
            setOnlineError("Enter between 1 and 100 characters to search.");
            return;
        }
        if (!searchOnline) {
            setOnlineError("Online search is unavailable in this client.");
            return;
        }
        if (onlineSearchingGeneration.current === onlineGeneration.current) return;
        const generation = ++onlineGeneration.current;
        onlineSearchingGeneration.current = generation;
        setOnlineSearching(true);
        setOnlineResults([]);
        setOnlineSearchedQuery("");
        setOnlineError("");
        setOnlineNotice("");
        try {
            const sounds = await searchOnline(search);
            if (!onlineMounted.current || generation !== onlineGeneration.current || onlineMode.current !== "online") return;
            setOnlineResults(sounds);
            setOnlineSearchedQuery(search);
        } catch (error) {
            if (!onlineMounted.current || generation !== onlineGeneration.current || onlineMode.current !== "online") return;
            setOnlineError(error instanceof Error ? error.message : "The online search failed. Try again.");
        } finally {
            if (onlineMounted.current && generation === onlineGeneration.current) {
                onlineSearchingGeneration.current = null;
                setOnlineSearching(false);
            }
        }
    }

    async function loadOnlineClip(sound: OnlineSound, preview: boolean) {
        if (!fetchOnline || onlineClipRequests.current.has(sound.id)) return;
        const generation = onlineGeneration.current;
        const previewGeneration = onlinePreviewGeneration.current;
        onlineClipRequests.current.add(sound.id);
        setOnlineFetching(current => new Set(current).add(sound.id));
        setOnlineError("");
        setOnlineNotice("");
        try {
            const blob = await fetchOnline(sound);
            if (!onlineMounted.current || generation !== onlineGeneration.current || onlineMode.current !== "online") return;
            if (preview && previewGeneration !== onlinePreviewGeneration.current) return;
            if (preview) await engine.previewOnlineSound(sound.name, blob);
            else await engine.importOnlineSound(sound.name, blob);
            if (onlineMounted.current && generation === onlineGeneration.current && (!preview || previewGeneration === onlinePreviewGeneration.current)) setOnlineNotice(preview ? "Preview sent to your monitor output." : `${sound.name} was added to your local library.`);
        } catch (error) {
            if (!onlineMounted.current || generation !== onlineGeneration.current || onlineMode.current !== "online") return;
            setOnlineError(error instanceof Error ? error.message : "This sound could not be loaded. Try again.");
        } finally {
            onlineClipRequests.current.delete(sound.id);
            if (onlineMounted.current) setOnlineFetching(current => { const next = new Set(current); next.delete(sound.id); return next; });
        }
    }

    async function checkVoiceStereo() {
        if (!diagnoseVoice || checkingStereo) return;
        setCheckingStereo(true);
        try { setStereoDiagnostics(await diagnoseVoice()); }
        catch {
            setStereoDiagnostics({ checkedAt: new Date().toISOString(), status: "unverified", summary: "Voice stereo could not be verified.", details: ["The current voice state could not be inspected. Try the check again after joining voice."] });
        } finally { setCheckingStereo(false); }
    }

    function moveMicrophoneTab(event: React.KeyboardEvent, index: number) {
        const next = event.key === "Home" ? 0 : event.key === "End" ? MICROPHONE_TABS.length - 1 : event.key === "ArrowRight" ? (index + 1) % MICROPHONE_TABS.length : event.key === "ArrowLeft" ? (index + MICROPHONE_TABS.length - 1) % MICROPHONE_TABS.length : -1;
        if (next < 0) return;
        event.preventDefault();
        event.stopPropagation();
        setMicrophoneTab(MICROPHONE_TABS[next].id);
        microphoneTabRefs.current[next]?.focus();
    }

    function assignSound(id: string) {
        const slot = assigningSlot ?? Array.from({ length: SLOT_COUNT }, (_, index) => snapshot.slots[index] ?? null).findIndex(value => value === null);
        if (slot < 0) {
            setActionError("All pads are assigned. Use a pad's folder button to choose a replacement.");
            return;
        }
        engine.assignSlot(slot, id);
        setAssigningSlot(null);
        setActionError(null);
    }

    function stopAll() {
        onlinePreviewGeneration.current++;
        void run(() => engine.stopAll());
    }

    const currentPage = PAGES.find(item => item.id === page) ?? PAGES[0];
    const assignedPads = snapshot.slots.filter(Boolean).length;
    const favorites = snapshot.sounds.filter(sound => sound.favorite).length;
    const level = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
    const outputLevel = level(snapshot.outputLevel);
    const inputLevel = level(snapshot.inputLevel);

    return <section className={cl("studio")} aria-label="Soundboard Studio">
        <nav className={cl("sidebar")} aria-label="Soundboard Studio sections">
            <div className={cl("brand")}><strong>moggcord<span>.</span></strong><small>Soundboard Studio</small></div>
            <span className={cl("nav-label")}>Studio</span>
            <div className={cl("nav")}>
                {PAGES.map(item => <Button key={item.id} variant="none" className={cl("nav-item", { selected: page === item.id })} aria-current={page === item.id ? "page" : undefined} onClick={() => setPage(item.id)}><Icon name={item.icon} size={18} />{item.name}</Button>)}
            </div>
            <div className={cl("sidebar-footer")}>
                <div className={cl("voice-card", voiceState)}>
                    <span className={cl("voice-state")} role="status"><span className={cl("voice-dot")} aria-hidden="true" />{VOICE_STATES[voiceState]}</span>
                    <Switch label="Send to voice" value={settings.sendToVoice} disabled={busy} onChange={sendToVoice => changeSettings({ sendToVoice })}>Send to voice</Switch>
                </div>
                <Level label="Microphone level" value={snapshot.inputLevel} />
                <div className={cl("mic-actions")}>
                    <Button variant="secondary" size="small" className={cl("button", { selected: snapshot.microphoneMuted })} aria-pressed={snapshot.microphoneMuted} disabled={!snapshot.microphoneReady} onClick={() => engine.setMicrophoneMuted(!snapshot.microphoneMuted)}><Icon name={snapshot.microphoneMuted ? "mute" : "mic"} size={16} />{snapshot.microphoneMuted ? "Unmute" : "Mute"}</Button>
                    <Button variant="secondary" size="iconOnly" className={cl("button", "mic-settings-button", { selected: page === "effects" })} aria-label="Microphone settings and equalizer" title="Microphone settings and equalizer" onClick={() => setPage("effects")}><Icon name="sliders" size={17} /></Button>
                </div>
            </div>
        </nav>

        <div className={cl("main")}>
            <header className={cl("topbar")}>
                <div><h1>{currentPage.name}</h1><p>{currentPage.description}</p></div>
                {onClose && <Button variant="none" className={cl("icon-button")} aria-label="Close soundboard" onClick={onClose}><Icon name="close" size={22} /></Button>}
            </header>
            {error && <div className={cl("error")} role="alert">{error}</div>}

            {page === "soundboard" && <div className={cl("content")}>
                <div className={cl("board")}>
                    <div className={cl("board-main")}>
                        <div className={cl("stats")}>
                            <div className={cl("stat")}><span>Pads assigned</span><strong>{assignedPads}<small>/{SLOT_COUNT}</small></strong><em>Alt+1 to Alt+=</em></div>
                            <div className={cl("stat")}><span>Sounds</span><strong>{snapshot.sounds.length}</strong><em>{favorites} {favorites === 1 ? "favorite" : "favorites"}</em></div>
                            <div className={cl("stat")}><span>Music</span><strong>{snapshot.tracks.length}</strong><em>{snapshot.musicPlaying ? "Playing now" : "Tracks in queue"}</em></div>
                        </div>
                        <section className={cl("block", "pads-panel")} aria-labelledby="sbst-pads-title">
                        <div className={cl("section-heading")}><h2 id="sbst-pads-title"><Icon name="wave" size={26} />My sounds</h2><div className={cl("toolbar")}>
                            <Button size="small" className={cl("button", "primary")} disabled={busy} onClick={() => { void run(() => engine.importSounds()); }}><Icon name="plus" />Add sound</Button>
                            <Button variant="secondary" size="small" className={cl("button")} onClick={stopAll} title="Stop all sound pads and music"><Icon name="stop" size={16} />Stop all</Button>
                        </div></div>
                        <div className={cl("pads")}>
                            {Array.from({ length: SLOT_COUNT }, (_, index) => {
                                const sound = snapshot.sounds.find(sound => sound.id === snapshot.slots[index]);
                                const playing = sound != null && snapshot.activeSoundIds.includes(sound.id);
                                return <article key={index} data-tone={index % 6} className={cl("pad", { playing, assigning: assigningSlot === index, empty: !sound })}>
                                    {sound ? <>
                                        <Button variant="none" className={cl("pad-play")} disabled={busy} onClick={() => { void run(() => engine.playSound(sound.id)); }} aria-label={`Play ${sound.name}`} title={`Play ${sound.name} (Alt+${SLOT_KEYS[index]})`}>
                                            <span className={cl("pad-art")} aria-hidden="true"><Icon name={index % 3 === 0 ? "wave" : index % 3 === 1 ? "music" : "play"} size={30} /><span className={cl("waveform")}>{Array.from({ length: 10 }, (_, bar) => <i key={bar} />)}</span></span>
                                            <strong>{sound.name}</strong><span className={cl("pad-duration")}>{time(sound.duration)}</span>
                                        </Button>
                                        <div className={cl("pad-tools")}><Button variant="none" className={cl("tiny-button")} onClick={() => { selectLibraryMode("local"); setAssigningSlot(index); }} aria-label={`Replace sound in pad ${index + 1}`}><Icon name="folder" size={14} /></Button><Button variant="none" className={cl("tiny-button")} onClick={() => engine.assignSlot(index, null)} aria-label={`Clear pad ${index + 1}`}><Icon name="close" size={14} /></Button></div>
                                    </> : <Button variant="none" className={cl("empty-pad")} disabled={busy} onClick={() => { selectLibraryMode("local"); setAssigningSlot(index); }} aria-label={`Assign sound to pad ${index + 1}`}><Icon name="plus" size={32} /><span>Add sound</span></Button>}
                                    <kbd className={cl("pad-number")}>Alt+{SLOT_KEYS[index]}</kbd>
                                </article>;
                            })}
                        </div>
                        </section>
                        <section className={cl("block", "library")} aria-labelledby="sbst-library-title">
                        <div className={cl("section-heading")}><h2 id="sbst-library-title"><Icon name="search" size={26} />Sound library</h2><div className={cl("library-modes")} aria-label="Sound library source"><Button variant="none" className={cl("tab", { selected: libraryMode === "local" })} aria-pressed={libraryMode === "local"} onClick={() => selectLibraryMode("local")}>Local</Button><Button variant="none" className={cl("tab", { selected: libraryMode === "online" })} aria-pressed={libraryMode === "online"} onClick={() => selectLibraryMode("online")}>Online</Button></div></div>
                        {libraryMode === "local" ? <>
                        <label className={cl("search")}><Icon name="search" /><input type="search" value={query} onChange={event => setQuery(event.currentTarget.value)} placeholder="Search your sounds..." aria-label="Search your sounds" /></label>
                        <div className={cl("tabs")} aria-label="Sound filters"><Button variant="none" className={cl("tab", { selected: !favoritesOnly })} aria-pressed={!favoritesOnly} onClick={() => setFavoritesOnly(false)}>All</Button><Button variant="none" className={cl("tab", { selected: favoritesOnly })} aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(true)}><Icon name="star" size={16} />Favorites</Button><Button variant="none" className={cl("tab")} disabled={busy} onClick={() => { void run(() => engine.importSounds()); }}><Icon name="folder" size={16} />Import files</Button><span className={cl("muted", "library-count")}>{snapshot.sounds.length} local {snapshot.sounds.length === 1 ? "sound" : "sounds"}</span></div>
                        {assigningSlot != null && <div className={cl("assignment")} role="status">Choose a sound below for pad {assigningSlot + 1}.<Button variant="none" className={cl("tiny-button")} onClick={() => setAssigningSlot(null)} aria-label="Cancel pad assignment"><Icon name="close" size={16} /></Button></div>}
                        <div className={cl("results")}>
                            {results.map(sound => <div key={sound.id} className={cl("sound-result")}>
                                <Button variant="none" className={cl("preview-button")} disabled={busy} onClick={() => { void run(() => engine.playSound(sound.id, true)); }} aria-label={`Preview ${sound.name} in headphones`}><Icon name="play" size={15} /></Button>
                                <span className={cl("result-name")} title={sound.name}>{sound.name}</span><span className={cl("duration")}>{time(sound.duration)}</span>
                                <Button variant="none" className={cl("tiny-button", { favorite: sound.favorite })} aria-label={sound.favorite ? `Unfavorite ${sound.name}` : `Favorite ${sound.name}`} aria-pressed={sound.favorite} onClick={() => engine.toggleFavorite(sound.id)}><Icon name="star" size={16} /></Button>
                                <Button variant="none" className={cl("add-button")} onClick={() => assignSound(sound.id)} aria-label={`Assign ${sound.name} to a pad`}><Icon name="plus" size={20} /></Button>
                            </div>)}
                            {results.length === 0 && <div className={cl("empty-library")}><Icon name="folder" size={30} /><strong>{snapshot.sounds.length ? "No matching sounds" : "Your sound library is empty"}</strong><span>{snapshot.sounds.length ? "Try a different search or filter." : "Import audio files, then use + to assign them to sound pads."}</span></div>}
                        </div>
                        </> : <>
                            <div className={cl("online-search")}><label className={cl("search")}><Icon name="search" /><input type="search" value={onlineQuery} maxLength={100} autoComplete="off" spellCheck={false} onChange={event => changeOnlineQuery(event.currentTarget.value)} onKeyDownCapture={event => { if (event.key !== "Enter") return; event.preventDefault(); event.stopPropagation(); if (!event.repeat) void searchOnlineLibrary(); }} placeholder="Search Myinstants..." aria-label="Search online sounds" /></label><Button size="small" className={cl("button", "primary")} disabled={onlineSearching || !searchOnline} onClick={() => { void searchOnlineLibrary(); }}>{onlineSearching ? "Searching..." : "Search"}</Button></div>
                            <p className={cl("provider-note")}>Searches <a className={cl("provider-link")} href="https://www.myinstants.com/" target="_blank" rel="noreferrer noopener">Myinstants</a>. Audio is fetched when you preview or add a sound.</p>
                            {onlineError && <div className={cl("online-error")} role="alert">{onlineError}</div>}
                            {onlineNotice && <div className={cl("online-notice")} role="status">{onlineNotice}</div>}
                            {onlineSearching ? <div className={cl("empty-library")} role="status"><Icon name="search" size={28} /><strong>Searching Myinstants...</strong></div> : <div className={cl("results")} aria-label="Online sound results">
                                {onlineResults.map(sound => <div key={sound.id} className={cl("sound-result")} aria-busy={onlineFetching.has(sound.id)}><Button variant="none" className={cl("preview-button")} disabled={busy || onlineFetching.has(sound.id) || !fetchOnline} onClick={() => { void loadOnlineClip(sound, true); }} aria-label={`Preview ${sound.name} in headphones`} title="Preview without saving to your library"><Icon name="play" size={15} /></Button><span className={cl("result-name")} title={sound.name}>{sound.name}</span>{onlineFetching.has(sound.id) && <span className={cl("duration")} role="status">Loading...</span>}<Button variant="none" className={cl("add-button")} disabled={busy || onlineFetching.has(sound.id) || !fetchOnline} onClick={() => { void loadOnlineClip(sound, false); }} aria-label={`Add ${sound.name} to soundboard`} title="Add to your library and the first empty pad"><Icon name="plus" size={20} /></Button></div>)}
                                {onlineResults.length === 0 && <div className={cl("empty-library")}><Icon name="search" size={28} /><strong>{onlineSearchedQuery ? "No sounds found" : "Search online sounds"}</strong><span>{!searchOnline ? "Online search is unavailable in this view." : onlineSearchedQuery ? `No results for “${onlineSearchedQuery}”. Try another search.` : "Enter a sound name and choose Search. Nothing is searched automatically."}</span></div>}
                            </div>}
                        </>}
                        </section>
                    </div>
                    <aside className={cl("board-side")} aria-label="Mix overview">
                        <div className={cl("side-block", "gauge-block")}>
                            <div className={cl("gauge")} aria-hidden="true">
                                {GAUGE_TICKS.map((angle, index) => <i key={index} className={cl("tick", { lit: index < Math.round(outputLevel * GAUGE_TICKS.length) })} style={{ transform: `rotate(${angle}deg)` }} />)}
                                <div className={cl("gauge-center")}><span className={cl("gauge-icon")}><Icon name="wave" size={18} /></span><span>Mix level</span><strong>{Math.round(outputLevel * 100)}%</strong></div>
                            </div>
                            <div className={cl("legend")}><span><i className={cl("dot", voiceState)} />{VOICE_STATES[voiceState]}</span></div>
                            <Button variant="none" className={cl("button", "wide-button")} onClick={() => setPage("voice")}>Voice details<Icon name="next" size={14} /></Button>
                        </div>
                        <div className={cl("side-block")}>
                            <span className={cl("side-label")}>Microphone input</span>
                            <div className={cl("meter-row")}>
                                <strong className={cl("side-value")}>{Math.round(inputLevel * 100)}%</strong>
                                <div className={cl("ticks")} aria-hidden="true">{Array.from({ length: METER_TICKS }, (_, index) => <i key={index} className={cl("tick", { lit: index < Math.round(inputLevel * METER_TICKS) })} />)}</div>
                            </div>
                            <div className={cl("legend")}><span><i className={cl("dot", { off: snapshot.microphoneMuted || !snapshot.microphoneReady })} />{!snapshot.microphoneReady ? "Not started" : snapshot.microphoneMuted ? "Muted" : "Open"}</span></div>
                        </div>
                        <div className={cl("side-block")}>
                            <span className={cl("side-label")}>Signal chain</span>
                            <dl className={cl("details")}>
                                <div><dt>Input</dt><dd title={snapshot.devices.find(device => device.id === settings.microphoneId)?.label}>{snapshot.devices.find(device => device.id === settings.microphoneId)?.label ?? "Default"}</dd></div>
                                <div><dt>Noise filter</dt><dd>{settings.noiseFilter ? "On" : "Off"}</dd></div>
                                <div><dt>Compressor</dt><dd>{settings.compressor ? "On" : "Off"}</dd></div>
                                <div><dt>Limiter</dt><dd>{settings.limiter ? "On" : "Off"}</dd></div>
                                <div><dt>Pitch</dt><dd>{settings.microphonePitchEnabled ? `${settings.microphonePitchSemitones > 0 ? "+" : ""}${settings.microphonePitchSemitones} st` : "Off"}</dd></div>
                            </dl>
                        </div>
                    </aside>
                </div>
            </div>}

            {page === "music" && <div className={cl("content")}>
                <section className={cl("card", "music")} aria-labelledby="sbst-music-title">
                <div className={cl("section-heading")}><h2 id="sbst-music-title"><Icon name="music" size={26} />Music</h2><div className={cl("toolbar")}>
                    <Button variant="secondary" size="small" className={cl("button")} disabled={busy} onClick={() => { void run(() => engine.importMusic()); }}><Icon name="folder" size={17} />Open file</Button>
                </div></div>
                <div className={cl("music-player")}>
                    <div className={cl("cover")} aria-hidden="true"><Icon name="music" size={35} /></div>
                    <div className={cl("track")}><strong title={currentTrack?.name}>{currentTrack?.name ?? "No track selected"}</strong><span>{currentTrack ? "Local audio file" : "Open an audio file to start your queue"}</span></div>
                    <div className={cl("transport")}>
                        <Button variant="none" className={cl("icon-button")} disabled={busy || !snapshot.tracks.length} onClick={() => { void run(() => engine.previousTrack()); }} aria-label="Previous track"><Icon name="previous" /></Button>
                        <Button variant="none" className={cl("play-button")} disabled={busy || !snapshot.tracks.length} onClick={() => { void run(() => engine.toggleMusic()); }} aria-label={snapshot.musicPlaying ? "Pause music" : "Play music"}><Icon name={snapshot.musicPlaying ? "pause" : "play"} size={24} /></Button>
                        <Button variant="none" className={cl("icon-button")} disabled={busy || !snapshot.tracks.length} onClick={() => { void run(() => engine.nextTrack()); }} aria-label="Next track"><Icon name="next" /></Button>
                        <Button variant="none" className={cl("icon-button", { selected: settings.shuffleMusic })} aria-label="Shuffle music" aria-pressed={settings.shuffleMusic} onClick={() => changeSettings({ shuffleMusic: !settings.shuffleMusic })}><Icon name="shuffle" /></Button>
                        <Button variant="none" className={cl("icon-button", { selected: settings.repeatMusic })} aria-label="Repeat music" aria-pressed={settings.repeatMusic} onClick={() => changeSettings({ repeatMusic: !settings.repeatMusic })}><Icon name="repeat" /></Button>
                    </div>
                    <div className={cl("music-volume")}><Slider label="Music" value={settings.musicVolume} max={MAX_MUSIC_VOLUME} onChange={musicVolume => changeSettings({ musicVolume })} /></div>
                    <div className={cl("timeline")}><input type="range" style={fill(snapshot.musicTime, 0, Math.max(1, currentTrack?.duration ?? 1))} aria-label="Music position" min={0} max={Math.max(1, currentTrack?.duration ?? 1)} step={0.1} value={Math.min(snapshot.musicTime, currentTrack?.duration ?? 0)} disabled={!currentTrack} onChange={event => engine.seekMusic(Number(event.currentTarget.value))} /><span>{time(snapshot.musicTime)} / {time(currentTrack?.duration ?? 0)}</span></div>
                </div>
                </section>
                <div className={cl("card-grid")}>
                <section className={cl("card")} id="sbst-music-eq">
                    <Equalizer label="Music" enabled={settings.musicEqEnabled} gains={settings.musicEq} presets={MUSIC_PRESETS} disabled={busy} onEnabledChange={musicEqEnabled => changeSettings({ musicEqEnabled })} onChange={musicEq => changeSettings({ musicEq })} onPreset={musicEq => changeSettings({ musicEq, musicEqEnabled: true })} />
                </section>
                <section className={cl("card")} aria-labelledby="sbst-queue-title">
                    <h2 id="sbst-queue-title"><Icon name="queue" />Queue<span className={cl("count")}>{snapshot.tracks.length}</span></h2>
                    <div className={cl("queue")} aria-label="Music queue">{snapshot.tracks.map((track, index) => <Button variant="none" key={track.id} className={cl("queue-track", { selected: track.id === currentTrack?.id })} disabled={busy} onClick={() => { void run(() => engine.selectTrack(track.id)); }}><span>{index + 1}</span><strong>{track.name}</strong><span>{time(track.duration)}</span></Button>)}{snapshot.tracks.length === 0 && <span className={cl("muted")}>Your queue is empty. Open one or more local audio files.</span>}</div>
                </section>
                </div>
            </div>}

            {page === "microphone" && <div className={cl("content", "card-grid")}>
                <section className={cl("card", "wide")} aria-labelledby="sbst-input-title">
                    <h2 id="sbst-input-title"><Icon name="mic" />Input</h2>
                    <div className={cl("input-row")}>
                    <DeviceSelect label="Input device" value={settings.microphoneId} devices={snapshot.devices} placeholder="Choose your microphone" disabled={busy} onChange={id => { void run(() => engine.selectMicrophone(id)); }} />
                    <div className={cl("mic-actions")}>
                        <Button variant="secondary" size="small" className={cl("button")} disabled={busy} onClick={() => { void run(() => engine.refreshDevices()); }} title="Refresh audio devices" aria-label="Refresh audio devices"><Icon name="refresh" size={16} /><span className={cl("refresh-label")}>Refresh</span></Button>
                        {!snapshot.microphoneReady
                            ? <Button size="small" className={cl("button", "primary")} disabled={busy || !settings.microphoneId} aria-label="Start microphone" onClick={() => { void run(() => engine.startMicrophone()); }}>Start mic</Button>
                            : <Button variant="secondary" size="small" className={cl("button", { selected: snapshot.microphoneMuted })} aria-pressed={snapshot.microphoneMuted} onClick={() => engine.setMicrophoneMuted(!snapshot.microphoneMuted)}><Icon name={snapshot.microphoneMuted ? "mute" : "mic"} size={16} />{snapshot.microphoneMuted ? "Unmute" : "Mute"}</Button>}
                    </div>
                    </div>
                    <Level label="Microphone input level" value={snapshot.inputLevel} />
                </section>
                <section className={cl("card")} aria-labelledby="sbst-levels-title">
                    <h2 id="sbst-levels-title"><Icon name="volume" />Levels</h2>
                    <Slider label="Microphone" value={settings.microphoneVolume} icon="mic" onChange={microphoneVolume => changeSettings({ microphoneVolume })} />
                    <Slider label="Sounds" value={settings.soundsVolume} icon="volume" onChange={soundsVolume => changeSettings({ soundsVolume })} />
                    <Slider label="Master" value={settings.masterVolume} icon="layers" onChange={masterVolume => changeSettings({ masterVolume })} />
                </section>
                <section className={cl("card")} aria-labelledby="sbst-processing-title">
                    <h2 id="sbst-processing-title"><Icon name="shield" />Processing</h2>
                    <Switch label="Noise filter" value={settings.noiseFilter} onChange={noiseFilter => changeSettings({ noiseFilter })}><span className={cl("with-icon")}><Icon name="wave" />Noise filter</span></Switch>
                    <Switch label="Gate" value={settings.gate} onChange={gate => changeSettings({ gate })}><span className={cl("with-icon")}><Icon name="headphones" />Gate</span></Switch>
                    <Switch label="Compressor" value={settings.compressor} onChange={compressor => changeSettings({ compressor })}><span className={cl("with-icon")}><Icon name="sliders" />Compressor</span></Switch>
                    <Switch label="Master limiter" value={settings.limiter} disabled={busy} onChange={limiter => changeSettings({ limiter })}><span className={cl("with-icon")}><Icon name="shield" />Limiter</span></Switch>
                </section>
                <section className={cl("card")} aria-labelledby="sbst-boost-title">
                    <h2 id="sbst-boost-title"><Icon name="layers" />Boost</h2>
                    <Switch label="Loud boost" value={settings.loud} onChange={loud => changeSettings({ loud })}><span className={cl("switch-text")}>Loud<small>Before compression</small></span></Switch>
                    <Slider label="Input gain" value={settings.inputGain} max={MAX_INPUT_GAIN} unit="dB" onChange={inputGain => changeSettings({ inputGain })} />
                    <Slider label="Output boost" value={settings.microphoneOutputBoost} max={MAX_MICROPHONE_OUTPUT_BOOST} unit="dB" onChange={microphoneOutputBoost => changeSettings({ microphoneOutputBoost })} />
                </section>
                <section className={cl("card")} aria-labelledby="sbst-monitor-title">
                    <h2 id="sbst-monitor-title"><Icon name="headphones" />Monitor</h2>
                    <DeviceSelect label="Monitor output" value={settings.monitorDeviceId} devices={snapshot.outputDevices} placeholder="Choose headphones or speakers" disabled={busy} onChange={monitorDeviceId => changeSettings({ monitorDeviceId })} />
                    <Switch label="Hear myself" value={settings.monitor} disabled={busy || !snapshot.microphoneReady || !settings.monitorDeviceId} onChange={monitor => changeSettings({ monitor })}><span className={cl("with-icon")}><Icon name="headphones" />Hear myself</span></Switch>
                </section>
            </div>}

            {page === "effects" && <div className={cl("content")}>
                <section className={cl("card", "effects")} aria-label="Microphone effects">
                    <div className={cl("mic-tabs")} role="tablist" aria-label="Microphone settings pages">{MICROPHONE_TABS.map((tab, index) => <button key={tab.id} ref={element => { microphoneTabRefs.current[index] = element; }} type="button" className={cl("mic-tab", { selected: microphoneTab === tab.id })} role="tab" id={`sbst-mic-tab-${tab.id}`} aria-selected={microphoneTab === tab.id} aria-controls={`sbst-mic-page-${tab.id}`} tabIndex={microphoneTab === tab.id ? 0 : -1} onClick={() => setMicrophoneTab(tab.id)} onKeyDown={event => moveMicrophoneTab(event, index)}>{tab.name}</button>)}</div>
                    {microphoneTab === "voice" && <div className={cl("mic-tabpanel")} role="tabpanel" id="sbst-mic-page-voice" aria-labelledby="sbst-mic-tab-voice" tabIndex={0}>
                        <div className={cl("mic-effect")}><Switch label="Microphone pitch" value={settings.microphonePitchEnabled} disabled={busy} onChange={microphonePitchEnabled => changeSettings({ microphonePitchEnabled })}>Pitch shift</Switch><span className={cl("setting-note")}>Changes microphone pitch. Music and sound pads are not affected.</span>
                            <Slider label="Pitch shift" min={-12} max={12} step={0.1} unit="st" value={settings.microphonePitchSemitones} disabled={busy || !settings.microphonePitchEnabled} formatValue={value => `${value > 0 ? "+" : ""}${Number(value.toFixed(1))} semitones`} onChange={microphonePitchSemitones => changeSettings({ microphonePitchSemitones })} />
                            <div className={cl("effect-presets")} aria-label="Microphone pitch presets">{PITCH_PRESETS.map(preset => <Button key={preset.name} variant="none" className={cl("eq-preset", { selected: settings.microphonePitchEnabled && settings.microphonePitchSemitones === preset.value })} disabled={busy} onClick={() => changeSettings({ microphonePitchSemitones: preset.value, microphonePitchEnabled: true })}>{preset.name}<span>{preset.value > 0 ? "+" : ""}{preset.value}</span></Button>)}<Button variant="none" className={cl("eq-preset")} disabled={busy} aria-label="Reset microphone pitch" onClick={() => changeSettings({ microphonePitchEnabled: false, microphonePitchSemitones: 0 })}>Reset</Button></div>
                            <span className={cl("setting-note")}>Pitch processing adds a delay. Use 0 st for your original voice.</span>
                        </div>
                        <div className={cl("stereo-settings")}><Switch label="Stereo microphone" value={settings.microphoneStereo} disabled={busy} onChange={microphoneStereo => changeSettings({ microphoneStereo })}>Stereo microphone</Switch><span className={cl("setting-note")}>Requests two input channels when available. Left/right voice playback requires a stereo-capable connection.</span>
                            <Slider label="Microphone pan" min={-100} max={100} value={settings.microphonePan} disabled={busy || settings.microphoneSpatialEnabled} formatValue={value => value === 0 ? "Center" : `${Math.abs(value)}% ${value < 0 ? "left" : "right"}`} onChange={microphonePan => changeSettings({ microphonePan })} />
                            <div className={cl("pan-labels")} aria-hidden="true"><span>Left</span><span>Center</span><span>Right</span></div>
                            {settings.microphoneSpatialEnabled && <span className={cl("setting-note")}>8D movement is on. Turning it off restores your saved pan position.</span>}
                            <div className={cl("effect-actions")}><Button variant="secondary" size="small" className={cl("button")} disabled={busy || settings.microphoneSpatialEnabled} onClick={() => changeSettings({ microphonePan: 0 })} aria-label="Center microphone pan">Center pan</Button><Button variant="none" size="small" className={cl("button")} disabled={busy || settings.microphoneSpatialEnabled} onClick={() => changeSettings({ microphoneStereo: false, microphonePan: 0 })} aria-label="Reset microphone stereo and pan">Reset stereo &amp; pan</Button></div>
                        </div>
                    </div>}
                    {microphoneTab === "equalizer" && <div className={cl("mic-tabpanel")} role="tabpanel" id="sbst-mic-page-equalizer" aria-labelledby="sbst-mic-tab-equalizer" tabIndex={0}><Equalizer label="Microphone" enabled={settings.microphoneEqEnabled} gains={settings.microphoneEq} presets={MICROPHONE_PRESETS} compact disabled={busy} onEnabledChange={microphoneEqEnabled => changeSettings({ microphoneEqEnabled })} onChange={microphoneEq => changeSettings({ microphoneEq })} onPreset={microphoneEq => changeSettings({ microphoneEq, microphoneEqEnabled: true })} /></div>}
                    {microphoneTab === "spatial" && <div className={cl("mic-tabpanel")} role="tabpanel" id="sbst-mic-page-spatial" aria-labelledby="sbst-mic-tab-spatial" tabIndex={0}>
                        <div className={cl("mic-effect")}><Switch label="8D microphone" value={settings.microphoneSpatialEnabled} disabled={busy} onChange={microphoneSpatialEnabled => changeSettings({ microphoneSpatialEnabled })}>8D movement</Switch><span className={cl("setting-note")}>Moves the microphone through stereo space. Music and sound pads are not affected.</span>
                            <div className={cl("effect-modes")} role="group" aria-label="8D movement mode">{SPATIAL_MODES.map(mode => <Button key={mode.id} variant="none" className={cl("eq-preset", { selected: settings.microphoneSpatialMode === mode.id })} disabled={busy || !settings.microphoneSpatialEnabled} aria-pressed={settings.microphoneSpatialMode === mode.id} onClick={() => changeSettings({ microphoneSpatialMode: mode.id })}>{mode.name}</Button>)}</div>
                            <Slider label="8D speed" min={0.05} max={8} step={0.05} unit="Hz" value={settings.microphoneSpatialSpeed} disabled={busy || !settings.microphoneSpatialEnabled} onChange={microphoneSpatialSpeed => changeSettings({ microphoneSpatialSpeed })} />
                            <div className={cl("effect-presets")} aria-label="8D speed presets">{SPATIAL_PRESETS.map(preset => <Button key={preset.name} variant="none" className={cl("eq-preset", { selected: settings.microphoneSpatialEnabled && settings.microphoneSpatialSpeed === preset.value })} disabled={busy} onClick={() => changeSettings({ microphoneSpatialSpeed: preset.value, microphoneSpatialEnabled: true })}>{preset.name}<span>{preset.value} Hz</span></Button>)}</div>
                            <Slider label="8D width" value={settings.microphoneSpatialWidth} disabled={busy || !settings.microphoneSpatialEnabled} onChange={microphoneSpatialWidth => changeSettings({ microphoneSpatialWidth })} />
                            <Slider label="8D tilt" min={-90} max={90} unit="°" value={settings.microphoneSpatialTilt} disabled={busy || !settings.microphoneSpatialEnabled || settings.microphoneSpatialMode !== "orbit"} onChange={microphoneSpatialTilt => changeSettings({ microphoneSpatialTilt })} />
                            <span className={cl("setting-note")}>{settings.microphoneSpatialMode === "orbit" ? "Tilt changes the orbit angle." : "Tilt is available in Orbit mode."} Turning 8D off restores your saved manual pan.</span>
                        </div>
                    </div>}
                </section>
            </div>}

            {page === "voice" && <div className={cl("content")}>
                <section className={cl("card", "output")} aria-labelledby="sbst-output-title">
                    <h2 id="sbst-output-title"><Icon name="headphones" />Voice output</h2>
                <div className={cl("output-controls")}>{snapshot.voiceTransport === "stream" ? null : <DeviceSelect label="Mixed output" value={settings.outputDeviceId} devices={snapshot.outputDevices} placeholder="Default output" disabled={busy || snapshot.sending} onChange={outputDeviceId => changeSettings({ outputDeviceId })} />}<div className={cl("output-description")}><strong>Mix output</strong><span>Microphone, sounds and music</span></div><Level label="Mixed output level" value={snapshot.outputLevel} /></div>
                <div className={cl("status")} role="status" aria-live="polite">{snapshot.status}</div>
                <div className={cl("stereo-check")}><Button variant="secondary" size="small" className={cl("button")} disabled={busy || checkingStereo || !diagnoseVoice} onClick={() => { void checkVoiceStereo(); }} title="Read the existing voice connection without changing audio or starting transmission"><Icon name="headphones" size={17} />{checkingStereo ? "Checking..." : "Check voice audio"}</Button><span className={cl("setting-note")}>Read-only connection and latency check</span></div>
                {stereoDiagnostics && <section className={cl("stereo-result")} data-status={stereoDiagnostics.status} role="status" aria-live="polite" aria-label="Voice stereo diagnostic result"><div className={cl("stereo-result-heading")}><strong>Voice stereo check</strong><time dateTime={stereoDiagnostics.checkedAt}>{Number.isNaN(Date.parse(stereoDiagnostics.checkedAt)) ? "Check completed" : new Date(stereoDiagnostics.checkedAt).toLocaleTimeString("en-GB")}</time></div><p>{stereoDiagnostics.summary}</p>{stereoDiagnostics.details.length > 0 && <ul>{stereoDiagnostics.details.map((detail, index) => <li key={index}>{detail}</li>)}</ul>}<span className={cl("setting-note")}>This local check cannot confirm what another participant hears.</span></section>}
                </section>
            </div>}
        </div>
    </section>;
}

export const Panel = ErrorBoundary.wrap(PanelView, { noop: false });

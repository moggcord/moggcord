/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export type StartStep = "checking" | "downloading" | "installing" | "retrying" | "starting";
export type StartTrouble = "blocked" | "stuck" | "update" | "page" | "damaged" | "slow";
export type StartAction = "closeOther" | "restart" | "safeMode" | "vanilla";

export interface StartView {
    step: StartStep;
    current: number;
    total: number;
    percent: number | null;
    seconds: number;
}

export interface StartClock {
    view: StartView;
    /** Milliseconds since the view last changed */
    unchanged: number;
    /** Updates of Discord that failed one after the other */
    failures: number;
    page: "none" | "loading" | "loaded";
    /** Another Discord uses the same folder: found, or found and couldn't be closed */
    other: "none" | "found" | "stuck";
    damaged: boolean;
}

export interface StartWindow {
    title: string;
    status: string;
    percent: number | null;
    hint: string;
    buttons: { action: StartAction; label: string; }[];
}

const SECOND = 1000;
const FAILURES_BEFORE_HINT = 3;

/** How long nothing may change before the start window says so. A start takes 5 to 15 seconds, a slow PC a minute. */
export const QUIET_LIMITS = {
    checking: 30 * SECOND,
    downloading: 60 * SECOND,
    installing: 120 * SECOND,
    starting: 45 * SECOND,
    page: 45 * SECOND
};

/** When a start this quiet is worth asking whether another Discord blocks it */
export const LOOK_FOR_OTHER_AFTER = 12 * SECOND;

const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

function viewOf(step: StartStep, phase: Record<string, unknown> = {}): StartView {
    const percent = phase.progress;
    return {
        step,
        current: Math.round(count(phase.current)),
        total: Math.round(count(phase.total)),
        percent: typeof percent === "number" && Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : null,
        seconds: Math.round(count(phase.seconds))
    };
}

export const FIRST_VIEW = viewOf("checking");

/** Reads what Discord tells its own start window, the same way that window does */
export function readSplashState(raw: unknown): StartView {
    const state = raw !== null && typeof raw === "object" ? raw as Record<string, any> : {};

    switch (state.status) {
        case "downloading-updates":
        case "installing-updates": {
            const { downloads, installs } = state;
            if (!downloads || !installs) return viewOf(state.status === "downloading-updates" ? "downloading" : "installing", state);
            return downloads.total > 0 && !downloads.complete ? viewOf("downloading", downloads) : viewOf("installing", installs);
        }
        case "update-failure":
            return viewOf("retrying", { seconds: state.seconds });
        case "launching":
            return viewOf("starting");
        default:
            return FIRST_VIEW;
    }
}

export const isSameView = (a: StartView, b: StartView) =>
    a.step === b.step && a.current === b.current && a.total === b.total && a.percent === b.percent && a.seconds === b.seconds;

export function troubleOf({ view, unchanged, failures, page, other, damaged }: StartClock): StartTrouble | null {
    if (damaged) return "damaged";
    if (other !== "none") return other === "found" ? "blocked" : "stuck";
    if (page === "loaded") return unchanged >= QUIET_LIMITS.page ? "page" : null;

    switch (view.step) {
        case "retrying":
            return failures >= FAILURES_BEFORE_HINT ? "update" : null;
        case "starting":
            return unchanged >= QUIET_LIMITS.starting ? "slow" : null;
        case "checking":
            return failures >= FAILURES_BEFORE_HINT || unchanged >= QUIET_LIMITS.checking ? "update" : null;
        default:
            return unchanged >= QUIET_LIMITS[view.step] ? "update" : null;
    }
}

const ACTIONS: Record<StartTrouble, StartAction[]> = {
    blocked: ["closeOther"],
    stuck: ["restart"],
    update: ["restart"],
    page: ["safeMode", "vanilla"],
    damaged: ["vanilla"],
    slow: ["restart", "vanilla"]
};

type Texts = Record<"title" | StartStep | "downloadingOne" | "installingOne" | StartTrouble | StartAction, string>;

const en: Texts = {
    title: "Loading {name}",
    checking: "Checking for Discord updates",
    downloading: "Downloading Discord update {current} of {total}",
    downloadingOne: "Downloading a Discord update",
    installing: "Installing Discord update {current} of {total}",
    installingOne: "Installing a Discord update",
    retrying: "Update failed, trying again in {seconds} s",
    starting: "Starting Discord",
    blocked: "Another Discord is still running in the background and blocks the start.",
    stuck: "The other Discord can't be closed. End Discord in the Task Manager or restart your PC.",
    update: "Discord can't get its update. Check your internet connection. If it works, restart your PC.",
    page: "Discord is loaded, but Moggcord doesn't finish starting.",
    damaged: "Files of Moggcord are damaged. Open the Moggcord installer and choose Repair.",
    slow: "This takes longer than usual. Check your internet connection.",
    closeOther: "Close it and restart",
    restart: "Restart",
    safeMode: "Restart in safe mode",
    vanilla: "Start without Moggcord"
};

const de: Texts = {
    title: "{name} wird geladen",
    checking: "Suche nach Discord-Updates",
    downloading: "Discord-Update {current} von {total} wird geladen",
    downloadingOne: "Discord-Update wird geladen",
    installing: "Discord-Update {current} von {total} wird installiert",
    installingOne: "Discord-Update wird installiert",
    retrying: "Update fehlgeschlagen, neuer Versuch in {seconds} s",
    starting: "Discord startet",
    blocked: "Im Hintergrund läuft noch ein anderes Discord und blockiert den Start.",
    stuck: "Das andere Discord lässt sich nicht beenden. Beende Discord im Task-Manager oder starte den PC neu.",
    update: "Discord bekommt sein Update nicht. Prüfe deine Internetverbindung. Wenn sie geht, starte den PC neu.",
    page: "Discord ist geladen, aber Moggcord wird nicht fertig.",
    damaged: "Dateien von Moggcord sind beschädigt. Öffne den Moggcord-Installer und wähle „Repair“.",
    slow: "Das dauert länger als sonst. Prüfe deine Internetverbindung.",
    closeOther: "Beenden und neu starten",
    restart: "Neu starten",
    safeMode: "Im abgesicherten Modus neu starten",
    vanilla: "Ohne Moggcord starten"
};

const es: Texts = {
    title: "Cargando {name}",
    checking: "Buscando actualizaciones de Discord",
    downloading: "Descargando la actualización {current} de {total} de Discord",
    downloadingOne: "Descargando una actualización de Discord",
    installing: "Instalando la actualización {current} de {total} de Discord",
    installingOne: "Instalando una actualización de Discord",
    retrying: "La actualización falló, nuevo intento en {seconds} s",
    starting: "Iniciando Discord",
    blocked: "Otro Discord sigue abierto en segundo plano y bloquea el inicio.",
    stuck: "No se puede cerrar el otro Discord. Finaliza Discord en el Administrador de tareas o reinicia el PC.",
    update: "Discord no consigue su actualización. Comprueba tu conexión a Internet. Si funciona, reinicia el PC.",
    page: "Discord está cargado, pero Moggcord no termina de iniciarse.",
    damaged: "Hay archivos de Moggcord dañados. Abre el instalador de Moggcord y elige «Repair».",
    slow: "Está tardando más de lo normal. Comprueba tu conexión a Internet.",
    closeOther: "Cerrarlo y reiniciar",
    restart: "Reiniciar",
    safeMode: "Reiniciar en modo seguro",
    vanilla: "Iniciar sin Moggcord"
};

const fr: Texts = {
    title: "Chargement de {name}",
    checking: "Recherche de mises à jour de Discord",
    downloading: "Téléchargement de la mise à jour {current} sur {total} de Discord",
    downloadingOne: "Téléchargement d'une mise à jour de Discord",
    installing: "Installation de la mise à jour {current} sur {total} de Discord",
    installingOne: "Installation d'une mise à jour de Discord",
    retrying: "Échec de la mise à jour, nouvel essai dans {seconds} s",
    starting: "Démarrage de Discord",
    blocked: "Un autre Discord tourne encore en arrière-plan et bloque le démarrage.",
    stuck: "Impossible de fermer l'autre Discord. Arrête Discord dans le Gestionnaire des tâches ou redémarre ton PC.",
    update: "Discord n'arrive pas à obtenir sa mise à jour. Vérifie ta connexion Internet. Si elle marche, redémarre ton PC.",
    page: "Discord est chargé, mais Moggcord ne finit pas de démarrer.",
    damaged: "Des fichiers de Moggcord sont endommagés. Ouvre l'installateur de Moggcord et choisis « Repair ».",
    slow: "C'est plus long que d'habitude. Vérifie ta connexion Internet.",
    closeOther: "Le fermer et redémarrer",
    restart: "Redémarrer",
    safeMode: "Redémarrer en mode sans échec",
    vanilla: "Démarrer sans Moggcord"
};

const ru: Texts = {
    title: "Загрузка {name}",
    checking: "Проверка обновлений Discord",
    downloading: "Скачивание обновления Discord: {current} из {total}",
    downloadingOne: "Скачивание обновления Discord",
    installing: "Установка обновления Discord: {current} из {total}",
    installingOne: "Установка обновления Discord",
    retrying: "Не удалось обновить, новая попытка через {seconds} с",
    starting: "Запуск Discord",
    blocked: "Другой Discord всё ещё работает в фоне и мешает запуску.",
    stuck: "Другой Discord не закрывается. Завершите Discord в диспетчере задач или перезагрузите компьютер.",
    update: "Discord не может получить обновление. Проверьте подключение к интернету. Если оно работает, перезагрузите компьютер.",
    page: "Discord загружен, но Moggcord не завершает запуск.",
    damaged: "Файлы Moggcord повреждены. Откройте установщик Moggcord и выберите «Repair».",
    slow: "Это занимает больше времени, чем обычно. Проверьте подключение к интернету.",
    closeOther: "Закрыть его и перезапустить",
    restart: "Перезапустить",
    safeMode: "Перезапустить в безопасном режиме",
    vanilla: "Запустить без Moggcord"
};

const tr: Texts = {
    title: "{name} yükleniyor",
    checking: "Discord güncellemeleri denetleniyor",
    downloading: "Discord güncellemesi indiriliyor ({current}/{total})",
    downloadingOne: "Discord güncellemesi indiriliyor",
    installing: "Discord güncellemesi yükleniyor ({current}/{total})",
    installingOne: "Discord güncellemesi yükleniyor",
    retrying: "Güncelleme başarısız, {seconds} sn sonra yeniden denenecek",
    starting: "Discord başlatılıyor",
    blocked: "Arka planda başka bir Discord hâlâ çalışıyor ve başlatmayı engelliyor.",
    stuck: "Diğer Discord kapatılamıyor. Discord'u Görev Yöneticisi'nden sonlandır veya bilgisayarını yeniden başlat.",
    update: "Discord güncellemesini alamıyor. İnternet bağlantını kontrol et. Bağlantı çalışıyorsa bilgisayarını yeniden başlat.",
    page: "Discord yüklendi ama Moggcord başlatmayı bitiremiyor.",
    damaged: "Moggcord dosyaları bozulmuş. Moggcord yükleyicisini aç ve \"Repair\" seçeneğini seç.",
    slow: "Bu normalden uzun sürüyor. İnternet bağlantını kontrol et.",
    closeOther: "Kapat ve yeniden başlat",
    restart: "Yeniden başlat",
    safeMode: "Güvenli modda yeniden başlat",
    vanilla: "Moggcord olmadan başlat"
};

export const START_TEXTS: Record<string, Texts> = { en, de, es, fr, ru, tr };

const fill = (text: string, values: Record<string, number>) => text.replace(/\{(\w+)\}/g, (whole, key) => key in values ? String(values[key]) : whole);

export function describeStart(view: StartView, trouble: StartTrouble | null, locale: string): StartWindow {
    const texts = START_TEXTS[locale.slice(0, 2).toLowerCase()] ?? en;
    const counted = view.current > 0 && view.total > 1;
    const working = view.step === "downloading" || view.step === "installing";
    const key = working && !counted ? `${view.step}One` as "downloadingOne" | "installingOne" : view.step;
    const goesOn = !trouble || trouble === "update" || trouble === "slow";

    return {
        title: texts.title,
        status: goesOn ? fill(texts[key], { current: view.current, total: view.total, seconds: view.seconds }) : "",
        percent: working ? view.percent : null,
        hint: trouble ? texts[trouble] : "",
        buttons: trouble ? ACTIONS[trouble].map(action => ({ action, label: texts[action] })) : []
    };
}

/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { DataStore } from "@api/index";
import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import { classes } from "@utils/misc";
import { findByCodeLazy, findByPropsLazy, findComponentByCodeLazy, findStoreLazy } from "@webpack";
import { useEffect, useMemo, useState, useStateFromStores } from "@webpack/common";

import type { DisplayNameStyles } from "./data";

const cl = classNameFactory("cp-");
const logger = new Logger("CustomProfile");

export const AVATAR_DECORATIONS = [
    { id: "1144307957425778779", label: "Hearts" },
    { id: "1144308196723408958", label: "Hearts Animated" },
    { id: "1212569433839636530", label: "Lofi Cafe" },
    { id: "1481387347642810480", label: "Winter" },
    { id: "1343751617362661526", label: "Magic Orb" },
    { id: "1373015260465987705", label: "Dragon" },
    { id: "1333866045303423026", label: "Ghost" },
    { id: "1144308439720394944", label: "Sakura Drift" },
    { id: "1432550258126229565", label: "Neon" },
    { id: "1462116613632426014", label: "Cyber City" },
    { id: "1462116613682757888", label: "Retro" },
    { id: "1144307629225672846", label: "Fire" },
    { id: "1341506443718688768", label: "Void" },
    { id: "1447654090640330763", label: "Celestial" },
    { id: "1483857762890022923", label: "Snowy" },
    { id: "1479561706672885811", label: "Ice" },
    { id: "1212569856189407352", label: "Cozy" },
    { id: "1485784028710830242", label: "New Year" },
    { id: "1341506444150702080", label: "Abyss" },
    { id: "1232071712695386162", label: "Spring" },
    { id: "1220514048068812901", label: "Summer" },
    { id: "1427463138634109026", label: "Autumn" },
    { id: "1341506443865489408", label: "Darkness" },
    { id: "1144003752978829455", label: "Flaming Sword" },
    { id: "1144006094134456352", label: "Magical Potion" },
    { id: "1144046002110738634", label: "Fairy Sprites" },
    { id: "1144048390594908212", label: "Wizard's Staff" },
    { id: "1144048977138946230", label: "Glowing Runes" },
    { id: "1144049316009353338", label: "Defensive Shield" },
    { id: "1144049603109470370", label: "Skull Medallion" },
    { id: "1144049924397334651", label: "Treasure and Key" },
    { id: "1207047014769234001", label: "Fire Element" },
    { id: "1207047597294886923", label: "Water" },
    { id: "1207047808838799410", label: "Air" },
    { id: "1207048049571139584", label: "Earth" },
    { id: "1207048289610899526", label: "Lightning" },
    { id: "1207048656289534022", label: "Balance" },
    { id: "1232070870093008937", label: "Stardust" },
    { id: "1232071157746765906", label: "Black Hole" },
    { id: "1232071712695386162", label: "Constellations" },
    { id: "1232072121950146560", label: "Solar Orbit" },
    { id: "1232072520249643028", label: "UFO" },
    { id: "1232072859485208687", label: "Astronaut Helmet" },
    { id: "1197344326133502032", label: "Glitch" },
    { id: "1197344396983664670", label: "Cybernetic" },
    { id: "1197344575832981605", label: "Digital Sunrise" },
    { id: "1197344636558114986", label: "Implant" },
];

export function getDecorationUrl(assetId: string, animated = false): string {
    return `https://cdn.discordapp.com/media/v1/collectibles-shop/${assetId}/${animated ? "animated" : "static"}`;
}

// Discord draws a profile effect, frame or nameplate only when its skuId is a shop product it can look up, so the
// choices come from its own shop catalog: every one it sells, always current, in the user's language, with previews
const CollectiblesCategoryStore = findStoreLazy("CollectiblesCategoryStore");
const fetchCollectiblesCategories = findByCodeLazy('type:"COLLECTIBLES_CATEGORIES_FETCH"');

export const enum CollectibleType {
    AVATAR_DECORATION = 0,
    PROFILE_EFFECT = 1,
    NAMEPLATE = 2,
    PROFILE_FRAME = 3
}

interface FrameLayer {
    id: string;
    type?: string;
    anchor?: string;
}

interface CollectibleItem {
    type: CollectibleType;
    asset?: string;
    label?: string;
    palette?: unknown;
    thumbnailPreviewSrc?: string;
    layers?: FrameLayer[];
}

interface ShopProduct {
    skuId?: string;
    name: string;
    variantLabel?: string;
    items?: CollectibleItem[];
    bundledProducts?: ShopProduct[];
    variants?: ShopProduct[];
}

export interface ShopCollectible {
    skuId: string;
    name: string;
    item: CollectibleItem;
}

type ShopLists = Record<CollectibleType, ShopCollectible[]>;
const COLLECTIBLE_TYPES = [CollectibleType.AVATAR_DECORATION, CollectibleType.PROFILE_EFFECT, CollectibleType.NAMEPLATE, CollectibleType.PROFILE_FRAME];
const emptyLists = (): ShopLists => ({ 0: [], 1: [], 2: [], 3: [] });

// How Discord's own shop asks for the catalog: variants as groups, bundles included. Asking the same way gets every
// product the shop shows (asking with no options left out what's only sold in a bundle), and the store then counts it
// as the shop's fetch too, so neither asks again for the other
const VARIANTS_GROUP = 2;
const shopFetchOptions = () => ({ variantsReturnStyle: VARIANTS_GROUP, includeBundles: true, skipNumCategories: CollectiblesCategoryStore.skipNumCategories });

function addProduct(lists: ShopLists, seen: Set<string>, product: ShopProduct) {
    if (!product?.skuId) return;
    const item = product.items?.length === 1 ? product.items[0] : null;
    if (item && item.type in lists && !seen.has(product.skuId)) {
        seen.add(product.skuId);
        const { name, variantLabel } = product;
        lists[item.type].push({ skuId: product.skuId, name: variantLabel && !String(name).includes(variantLabel) ? `${name} (${variantLabel})` : name, item });
    }
    for (const part of product.bundledProducts ?? []) addProduct(lists, seen, part);
    for (const variant of product.variants ?? []) addProduct(lists, seen, variant);
}

// The last catalog Discord gave, kept on this computer, so the window lists it at once on the next open instead of
// waiting for the shop again: Discord's store starts empty with every start. Only what the shelves and a pick read
const CATALOG_KEY = "CustomProfile_shopCatalog";
const CATALOG_VERSION = 1;
function slim({ skuId, name, item }: ShopCollectible): ShopCollectible {
    const layers = Array.isArray(item.layers) ? item.layers.map(({ id, type, anchor }) => ({ id, type, anchor })) : undefined;
    const palette = item.palette == null || typeof item.palette !== "object" ? item.palette : JSON.parse(JSON.stringify(item.palette));
    return { skuId, name, item: { type: item.type, asset: item.asset, label: item.label, palette, thumbnailPreviewSrc: item.thumbnailPreviewSrc, layers } };
}

export function useShopCollectibles() {
    const version = useStateFromStores([CollectiblesCategoryStore], () => `${CollectiblesCategoryStore.lastSuccessfulFetch ?? 0}:${CollectiblesCategoryStore.products?.size ?? 0}`);
    const fetchedAt: number | undefined = CollectiblesCategoryStore.lastSuccessfulFetch;
    const failed = useStateFromStores([CollectiblesCategoryStore], () => CollectiblesCategoryStore.error != null && !CollectiblesCategoryStore.isFetchingCategories);
    const [saved, setSaved] = useState<ShopLists | null>(null);

    useEffect(() => {
        let alive = true;
        DataStore.get(CATALOG_KEY)
            .then(stored => { if (alive && stored?.version === CATALOG_VERSION && stored.lists) setSaved(stored.lists); })
            .catch(err => logger.error("Couldn't read the saved shop catalog", err));
        // A few products don't mean the catalog is there, only a finished catalog fetch does
        if (!CollectiblesCategoryStore.lastSuccessfulFetch && !CollectiblesCategoryStore.isFetchingCategories)
            Promise.resolve().then(() => fetchCollectiblesCategories(shopFetchOptions())).catch(err => logger.error("Couldn't load the Discord shop", err));
        return () => { alive = false; };
    }, []);

    const live = useMemo(() => {
        const lists = emptyLists();
        const seen = new Set<string>();
        for (const product of CollectiblesCategoryStore.products?.values() ?? []) addProduct(lists, seen, product);
        return lists;
    }, [version]);

    useEffect(() => {
        if (!fetchedAt) return;
        const lists = emptyLists();
        for (const type of COLLECTIBLE_TYPES) lists[type] = live[type].map(slim);
        DataStore.set(CATALOG_KEY, { version: CATALOG_VERSION, lists }).catch(err => logger.error("Couldn't save the shop catalog", err));
    }, [fetchedAt]);

    // Until Discord's catalog is in: the saved one, with what the store already has first
    const byType = useMemo(() => {
        if (fetchedAt || !saved) return live;
        const lists = emptyLists();
        for (const type of COLLECTIBLE_TYPES) {
            const known = new Set(live[type].map(entry => entry.skuId));
            lists[type] = [...live[type], ...(saved[type] ?? []).filter(entry => !known.has(entry.skuId))];
        }
        return lists;
    }, [live, saved, fetchedAt]);

    const empty = !Object.values(byType).some(list => list.length);
    return { byType, loading: !failed && empty, failed: failed && empty };
}

// Discord's own fonts and effects for display names, read from its enums so new ones show up by themselves
const DisplayNameEffects = findByPropsLazy("SOLID", "GRADIENT", "NEON", "GUMMY");
const DisplayNameFonts = findByPropsLazy("CHICLE", "DEFAULT");

interface NameStyleOption {
    id: number;
    name: string;
}

function enumEntries(getEnum: () => Record<string, unknown>): NameStyleOption[] {
    try {
        return Object.entries(getEnum())
            // Discord's enum also holds TEST_ entries of its own
            .filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isNaN(Number(entry[0])) && !entry[0].startsWith("TEST"))
            .map(([key, id]) => ({ id, name: key.toLowerCase().split("_").map(word => word[0].toUpperCase() + word.slice(1)).join(" ") }));
    } catch {
        // Not found in this Discord build: the section says so instead
        return [];
    }
}

export function CloseIcon() {
    return <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>;
}

// The shop's own picture of a product, or its name where there is none
export function ShopImage({ skuId, name }: { skuId: string; name: string; }) {
    const [failed, setFailed] = useState(false);

    return failed
        ? <span>{name}</span>
        : <img src={getDecorationUrl(skuId)} alt={name} loading="lazy" onError={() => setFailed(true)} />;
}

// A profile frame has no single picture in the shop: Discord draws it from layers around the profile card, each its
// own image. Stacking them all in a small tile came out misplaced and made the list stutter, so the tile shows the one
// layer that says the most about the frame: the ornament on top, else whatever comes first
function frameThumbnailLayer(layers: FrameLayer[]) {
    const placed = (anchor: string) => layers.find(layer => layer.type === "staple" && layer.anchor === anchor);
    return placed("top") ?? placed("bottom") ?? layers.find(layer => layer.type === "staple") ?? layers[0];
}

export function FramePreview({ frame }: { frame: ShopCollectible; }) {
    const layers = frame.item.layers?.filter(layer => layer?.id) ?? [];
    const layer = layers.length ? frameThumbnailLayer(layers) : null;
    const [failed, setFailed] = useState(false);
    if (!layer || failed) return <ShopImage skuId={frame.skuId} name={frame.name} />;

    return (
        <img className={cl("frame-thumb")} alt={frame.name} loading="lazy" decoding="async" draggable={false}
            src={`https://cdn.discordapp.com/media/v1/collectibles-shop/${frame.skuId}/${layer.id}/static`}
            onError={() => setFailed(true)} />
    );
}

// Discord's own display name, drawn with a font, effect and colors exactly as it shows them
const NameWithEffects = findComponentByCodeLazy('"data-username-with-effects"');

// Only the big preview animates: two dozen buttons all playing their effect at once made the dialog stutter
export function StyledName({ name, styles, animate = false }: { name: string; styles: DisplayNameStyles; animate?: boolean; }) {
    return (
        <ErrorBoundary fallback={() => <span>{name}</span>}>
            <NameWithEffects userName={name} displayNameStyles={styles} loop={animate} />
        </ErrorBoundary>
    );
}

const toHex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;
const fromHex = (hex: string) => parseInt(hex.slice(1), 16);

interface NameStylePickerProps {
    value: DisplayNameStyles | undefined;
    previewName: string;
    onChange(value: DisplayNameStyles | undefined): void;
}

export const DisplayNameStylePicker = ErrorBoundary.wrap(function DisplayNameStylePicker({ value, previewName, onChange }: NameStylePickerProps) {
    const fonts = useMemo(() => enumEntries(() => DisplayNameFonts), []);
    const effects = useMemo(() => enumEntries(() => DisplayNameEffects), []);
    if (!fonts.length || !effects.length) return <div className={cl("hint")}>{t("This version of Discord has no display name styles.")}</div>;

    const current = value ?? {
        fontId: fonts.find(font => font.name === "Default")?.id ?? fonts[0].id,
        effectId: effects.find(effect => effect.name === "Solid")?.id ?? effects[0].id,
        colors: [0x9ccbff]
    };
    const update = (patch: Partial<DisplayNameStyles>) => onChange({ ...current, ...patch });
    const [first, second] = current.colors;

    return (
        <>
            <div className={cl("name-preview")}>
                <StyledName name={previewName} styles={current} animate />
            </div>
            <div className={cl("badges")}>
                <button onClick={() => onChange(undefined)} className={classes(cl("badge"), !value && cl("badge--on"))}>{t("None")}</button>
                {fonts.map(font => (
                    <button key={font.id} onClick={() => update({ fontId: font.id })} title={font.name}
                        className={classes(cl("badge"), cl("name-option"), value?.fontId === font.id && cl("badge--on"))}>
                        <StyledName name={font.name} styles={{ ...current, fontId: font.id }} />
                    </button>
                ))}
            </div>
            <div className={classes(cl("badges"), cl("name-effects"))}>
                {effects.map(effect => (
                    <button key={effect.id} onClick={() => update({ effectId: effect.id })} title={effect.name}
                        className={classes(cl("badge"), cl("name-option"), value?.effectId === effect.id && cl("badge--on"))}>
                        <StyledName name={effect.name} styles={{ ...current, effectId: effect.id }} />
                    </button>
                ))}
            </div>
            <div className={cl("color-row")}>
                <input type="color" className={cl("color-swatch")} value={toHex(first)}
                    onChange={e => update({ colors: [fromHex(e.target.value), ...current.colors.slice(1)] })} />
                <input type="color" className={cl("color-swatch")} value={toHex(second ?? first)}
                    onChange={e => update({ colors: [first, fromHex(e.target.value)] })} />
                {second != null && <button className={cl("clear-btn")} onClick={() => update({ colors: [first] })}><CloseIcon /></button>}
            </div>
            <div className={cl("hint")}>{t("The second color is for Gradient, Glow and Prism.")}</div>
        </>
    );
}, { noop: true });

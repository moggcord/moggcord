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

function getShopImageUrl(skuId: string) {
    return `https://cdn.discordapp.com/media/v1/collectibles-shop/${skuId}/static`;
}

// Discord draws a profile effect, frame or nameplate only when its skuId is a shop product it can look up, so the
// choices come from its own shop catalog: every one it sells, always current, in the user's language, with previews
const CollectiblesCategoryStore = findStoreLazy("CollectiblesCategoryStore");
const fetchCollectiblesCategories = findByCodeLazy('type:"COLLECTIBLES_CATEGORIES_FETCH"');
const AvatarDecorationUtils = findByPropsLazy("getAvatarDecorationURL");
const fetchCollectiblesProduct = findByCodeLazy("isFetchingProduct(", "isProductFetchBackedOff(", "await");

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

export interface CollectibleItem {
    type: CollectibleType;
    skuId?: string;
    asset?: string;
    label?: string;
    palette?: unknown;
    thumbnailPreviewSrc?: string;
    layers?: FrameLayer[];
    innerWidth?: number;
    overflowTop?: number;
    overflowBottom?: number;
    overflowHorizontal?: number;
}

interface ShopProduct {
    skuId?: string;
    name: string;
    variantLabel?: string;
    items?: CollectibleItem[];
    bundledProducts?: ShopProduct[];
    variants?: ShopProduct[];
}

const SKU_ID = /^\d{17,20}$/;
const isDecoration = (item: CollectibleItem) => item.type === CollectibleType.AVATAR_DECORATION;

// Discord's own avatar decoration for a saved pick. Discord draws a decoration from its shop product and uses the
// decoration's asset only without one. Picks made in 1.18.73 and 1.18.74 saved the asset, so those are looked up in
// the shop, and drawn from the asset where the shop doesn't have them
export function avatarDecoration(id: string) {
    const catalog: Map<string, ShopProduct> | undefined = CollectiblesCategoryStore.products;
    const item = SKU_ID.test(id)
        ? catalog?.get(id)?.items?.find(isDecoration)
        : [...catalog?.values() ?? []].flatMap(entry => entry.items ?? []).find(entry => isDecoration(entry) && entry.asset === id);
    return { asset: item?.asset ?? id, skuId: item?.skuId ?? (SKU_ID.test(id) ? id : undefined) };
}

export function getAvatarDecorationUrl(id: string, canAnimate = false) {
    return AvatarDecorationUtils.getAvatarDecorationURL({ avatarDecoration: avatarDecoration(id), size: 96, canAnimate });
}

// The shop item behind a skuId, as Discord has it. Discord looks up a single product the same way when a profile shows it
export function useShopItem(skuId: string | undefined): CollectibleItem | undefined {
    const item = useStateFromStores([CollectiblesCategoryStore], () => skuId ? CollectiblesCategoryStore.getProduct(skuId)?.items?.[0] : undefined);
    useEffect(() => {
        if (skuId && !item) Promise.resolve().then(() => fetchCollectiblesProduct(skuId)).catch(err => logger.error("Couldn't load a shop product", err));
    }, [skuId]);
    return item;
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
        : <img src={getShopImageUrl(skuId)} alt={name} loading="lazy" onError={() => setFailed(true)} />;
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

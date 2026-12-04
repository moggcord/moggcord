/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { classNameFactory } from "@utils/css";
import { t } from "@utils/i18n";
import { classes } from "@utils/misc";
import { useMemo, useState } from "@webpack/common";
import type { ReactNode } from "react";

import { AVATAR_DECORATIONS, CollectibleType, FramePreview, getDecorationUrl, ShopImage, useShopCollectibles } from "./collectibles";
import type { CustomProfileData } from "./data";

const cl = classNameFactory("cp-");

interface ShelfItem {
    id: string;
    label: string;
    art: ReactNode;
}

function Shelf({ items, picked, onPick, kind }: { items: ShelfItem[]; picked?: string; onPick(id?: string): void; kind: string; }) {
    return (
        <div className={classes(cl("badges"), cl("effects"))}>
            <button onClick={() => onPick(undefined)} className={classes(cl("badge"), cl("shelf-none"), !picked && cl("badge--on"))}>
                {t("None")}
            </button>
            {items.map(item => (
                <button key={item.id} onClick={() => onPick(picked === item.id ? undefined : item.id)} title={item.label}
                    className={classes(cl("badge"), cl(kind), picked === item.id && cl("badge--on"))}>
                    {item.art}
                </button>
            ))}
        </div>
    );
}

type ShopPicks = Pick<CustomProfileData, "decorationAsset" | "profileEffectId" | "profileFrameId" | "nameplate">;

interface ShopShelvesProps {
    picks: ShopPicks;
    onPick<K extends keyof ShopPicks>(key: K, value: ShopPicks[K]): void;
}

export const ShopShelves = ErrorBoundary.wrap(function ShopShelves({ picks, onPick }: ShopShelvesProps) {
    const shop = useShopCollectibles();
    const [query, setQuery] = useState("");
    const search = query.trim().toLowerCase();

    const shelves = useMemo(() => {
        const seen = new Set<string>();
        const decorations = [...shop.byType[CollectibleType.AVATAR_DECORATION].map(dec => ({ id: dec.skuId, label: dec.name })), ...AVATAR_DECORATIONS]
            .filter(dec => !seen.has(dec.id) && !!seen.add(dec.id));
        return {
            decorations: decorations.map(dec => ({
                id: dec.id,
                label: dec.label,
                art: <img src={getDecorationUrl(dec.id)} alt={dec.label} loading="lazy" decoding="async" draggable={false} />
            })),
            effects: shop.byType[CollectibleType.PROFILE_EFFECT].map(eff => ({
                id: eff.skuId,
                label: eff.name,
                art: eff.item.thumbnailPreviewSrc
                    ? <img src={eff.item.thumbnailPreviewSrc} alt={eff.name} loading="lazy" decoding="async" draggable={false} />
                    : <span>{eff.name}</span>
            })),
            frames: shop.byType[CollectibleType.PROFILE_FRAME].map(frame => ({ id: frame.skuId, label: frame.name, art: <FramePreview frame={frame} /> })),
            nameplates: shop.byType[CollectibleType.NAMEPLATE].map(plate => ({ id: plate.skuId, label: plate.name, art: <ShopImage skuId={plate.skuId} name={plate.name} /> }))
        };
    }, [shop.byType]);

    const shown = (items: ShelfItem[]) => search ? items.filter(item => item.label.toLowerCase().includes(search)) : items;

    const pickNameplate = (id?: string) => {
        const plate = id ? shop.byType[CollectibleType.NAMEPLATE].find(item => item.skuId === id) : undefined;
        onPick("nameplate", plate?.item.asset ? { skuId: plate.skuId, asset: plate.item.asset, label: plate.item.label, palette: plate.item.palette } : undefined);
    };

    return (
        <>
            <input className={cl("input")} value={query} placeholder={t("Search the shop by name")} onChange={e => setQuery(e.target.value)} />
            <div className={cl("section-label")}>{t("Avatar decoration")}</div>
            <Shelf items={shown(shelves.decorations)} picked={picks.decorationAsset} onPick={id => onPick("decorationAsset", id)} kind="decoration" />
            <div className={cl("divider")} />
            <div className={cl("section-label")}>{t("Profile effect")}</div>
            <Shelf items={shown(shelves.effects)} picked={picks.profileEffectId} onPick={id => onPick("profileEffectId", id)} kind="effect" />
            <div className={cl("divider")} />
            <div className={cl("section-label")}>{t("Profile frame")}</div>
            <Shelf items={shown(shelves.frames)} picked={picks.profileFrameId} onPick={id => onPick("profileFrameId", id)} kind="effect" />
            <div className={cl("divider")} />
            <div className={cl("section-label")}>{t("Nameplate")}</div>
            <Shelf items={shown(shelves.nameplates)} picked={picks.nameplate?.skuId} onPick={pickNameplate} kind="nameplate" />
            {shop.loading && <div className={cl("hint")}>{t("Loading the Discord shop…")}</div>}
            {shop.failed && <div className={cl("hint")}>{t("Couldn't load the Discord shop. Close this window and try again.")}</div>}
        </>
    );
}, { noop: true });

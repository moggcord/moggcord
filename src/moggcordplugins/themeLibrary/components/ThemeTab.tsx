/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import * as DataStore from "@api/DataStore";
import { Settings } from "@api/Settings";
import { ErrorCard } from "@components/ErrorCard";
import { HeadingPrimary, HeadingTertiary } from "@components/Heading";
import { OpenExternalIcon } from "@components/Icons";
import { Paragraph } from "@components/Paragraph";
import { SettingsTab, wrapTab } from "@components/settings";
import { SearchStatus, Theme, ThemeLikeProps } from "@moggcordplugins/themeLibrary/types";
import { t } from "@utils/i18n";
import { Logger } from "@utils/Logger";
import { Margins } from "@utils/margins";
import { classes } from "@utils/misc";
import { findCssClassesLazy } from "@webpack";
import { Button, React, SearchableSelect, TextInput, useEffect, useState } from "@webpack/common";

import { ThemeCard } from "./ThemeCard";
import { apiUrl, fetchThemeCatalog, getThemeUrl, matchesThemeUrl } from "../utils/catalog";

const InputStyles = findCssClassesLazy("inputWrapper", "inputError", "error");

export { apiUrl } from "../utils/catalog";
export const logger = new Logger("ThemeLibrary", "#e5c890");

export const fetchAllThemes = fetchThemeCatalog;

export async function themeRequest(path: string, options: RequestInit = {}) {
    return fetch(apiUrl + path, {
        signal: AbortSignal.timeout(15000),
        ...options,
        headers: {
            ...options.headers,
        }
    });
}

const SearchTags = {
    [SearchStatus.THEME]: "THEME",
    [SearchStatus.SNIPPET]: "SNIPPET",
    [SearchStatus.LIKED]: "LIKED",
    [SearchStatus.DARK]: "DARK",
    [SearchStatus.LIGHT]: "LIGHT",
};

function ThemeTab() {
    const [themes, setThemes] = useState<Theme[]>([]);
    const [filteredThemes, setFilteredThemes] = useState<Theme[]>([]);
    const [enabledThemeLinks, setEnabledThemeLinks] = useState(Settings.enabledThemeLinks);
    const [likedThemes, setLikedThemes] = useState<ThemeLikeProps>();
    const [searchValue, setSearchValue] = useState({ value: "", status: SearchStatus.ALL });
    const [hideWarningCard, setHideWarningCard] = useState(Settings.plugins.ThemeLibrary.hideWarningCard);
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const [reload, setReload] = useState(0);

    const onSearch = (query: string) => setSearchValue(prev => ({ ...prev, value: query }));
    const onStatusChange = (status: SearchStatus) => setSearchValue(prev => ({ ...prev, status }));

    const themeFilter = (theme: Theme) => {
        const enabled = enabledThemeLinks.some(link => matchesThemeUrl(theme, link));

        const tags = new Set(theme.tags.map(tag => tag?.toLowerCase()));

        if (!enabled && searchValue.status === SearchStatus.ENABLED) return false;

        const anyTags = SearchTags[searchValue.status];
        if (anyTags && !tags.has(anyTags?.toLowerCase())) return false;

        if ((enabled && searchValue.status === SearchStatus.DISABLED) || (!enabled && searchValue.status === SearchStatus.ENABLED)) return false;

        if (!searchValue.value.length) return true;

        const v = searchValue.value?.toLowerCase();
        return (
            theme.name?.toLowerCase().includes(v) ||
            theme.description?.toLowerCase().includes(v) ||
            (Array.isArray(theme.author) ? theme.author.some(author => author.discord_name?.toLowerCase()?.includes(v)) : theme.author.discord_name?.toLowerCase()?.includes(v)) ||
            tags.has(v)
        );
    };

    const fetchLikes = async () => {
        try {
            const token = await DataStore.get("ThemeLibrary_uniqueToken");
            const response = await themeRequest("/likes/get", {
                headers: {
                    "Authorization": `Bearer ${token}`,
                },
            });
            if (!response.ok) return;
            const data = await response.json();
            return Array.isArray(data?.likes) ? data : undefined;
        } catch (err) {
            logger.error(err);
        }
    };

    useEffect(() => {
        let active = true;
        const fetchData = async () => {
            try {
                const [themes, likes] = await Promise.all([fetchAllThemes(), fetchLikes()]);
                if (!active) return;
                if (themes.some(theme => theme.snapshot)) {
                    const replace = (link: string) => {
                        const theme = themes.find(theme => matchesThemeUrl(theme, link));
                        return theme?.snapshot ? getThemeUrl(theme) : link;
                    };
                    Settings.enabledThemeLinks = Settings.enabledThemeLinks.map(replace);
                    Settings.themeLinks = Settings.themeLinks.map(replace);
                    Settings.pinnedThemes = Settings.pinnedThemes.map(replace);
                    Settings.themeNames = Object.fromEntries(Object.entries(Settings.themeNames).map(([link, name]) => [replace(link), name]));
                    setEnabledThemeLinks(Settings.enabledThemeLinks);
                }
                setThemes(themes);
                setLikedThemes(likes);
                setFilteredThemes(themes);
            } catch (err) {
                if (!active) return;
                logger.error(err);
                setFailed(true);
            } finally {
                if (active) setLoading(false);
            }
        };
        fetchData();
        return () => { active = false; };
    }, [reload]);

    useEffect(() => {
        setEnabledThemeLinks(Settings.enabledThemeLinks);
    }, []);

    useEffect(() => {
        // likes only update after 12_000 due to cache
        if (searchValue.status === SearchStatus.LIKED) {
            const likedThemes = themes.sort((a, b) => b.likes - a.likes);
            // replacement of themeFilter which wont work with SearchStatus.LIKED
            const filteredLikedThemes = likedThemes.filter(x => x.name.includes(searchValue.value));
            setFilteredThemes(filteredLikedThemes);
        } else {
            const sortedThemes = themes.sort((a, b) => new Date(b.release_date).getTime() - new Date(a.release_date).getTime());
            const filteredThemes = sortedThemes.filter(themeFilter);
            setFilteredThemes(filteredThemes);
        }
    }, [searchValue, themes]);

    return (
        <div>
            <>
                {loading ? (
                    <div
                        style={{
                            display: "flex",
                            flexDirection: "column",
                            justifyContent: "center",
                            alignItems: "center",
                            height: "70vh",
                            fontSize: "1.5em",
                            color: "var(--text-default)"
                        }}>
                        <p> {t("Getting the latest themes...")} </p>
                        <p style={{
                            fontSize: ".75em",
                            color: "var(--text-muted)"
                        }}> {t("This won't take long!")} </p>

                    </div>
                ) : (
                    <>
                        {themes.some(theme => theme.snapshot) && <Paragraph>{t("The theme service is unavailable. Showing its last published catalogue. Likes are temporarily unavailable.")}</Paragraph>}
                        {hideWarningCard ? null : (
                            <ErrorCard>
                                <HeadingTertiary>{t("Want your theme removed?")}</HeadingTertiary>
                                <Paragraph className={Margins.top8}>
                                    {t("If you want your theme(s) permanently removed, please open an issue on")} <a href="https://github.com/Faf4a/plugins/issues/new?labels=removal&projects=&template=request_removal.yml&title=Theme+Removal">GitHub <OpenExternalIcon height={16} width={16} /></a>
                                </Paragraph>
                                <Button
                                    onClick={() => {
                                        Settings.plugins.ThemeLibrary.hideWarningCard = true;
                                        setHideWarningCard(true);
                                    }}
                                    size={Button.Sizes.SMALL}
                                    color={Button.Colors.RED}
                                    look={Button.Looks.FILLED}
                                    className={classes(Margins.top16, "vce-warning-button")}
                                >{t("Hide")}</Button>
                            </ErrorCard>
                        )}
                        <div className={classes(Margins.bottom8, Margins.top16)}>
                            <HeadingPrimary
                                style={{
                                    overflowWrap: "break-word",
                                    marginTop: 8,
                                }}>
                                {searchValue.status === SearchStatus.LIKED ? t("Most Liked") : t("Newest Additions")}
                            </HeadingPrimary>

                            {themes.slice(0, 2).map((theme: Theme) => (
                                <ThemeCard
                                    key={theme.id}
                                    theme={theme}
                                    enabledThemeLinks={enabledThemeLinks}
                                    likedThemes={likedThemes}
                                    setEnabledThemeLinks={setEnabledThemeLinks}
                                    removePreview={true}
                                />
                            ))}
                        </div>
                        <HeadingPrimary style={{
                            overflowWrap: "break-word",
                            marginTop: 20,
                        }}>
                            {t("Themes")}
                        </HeadingPrimary>
                        <div className={classes(Margins.bottom20, "vce-search-grid")}>
                            <TextInput value={searchValue.value} placeholder={t("Search for a theme...")} onChange={onSearch} />
                            <div className={InputStyles.inputWrapper}>
                                <SearchableSelect
                                    options={[
                                        { label: t("Show All"), value: SearchStatus.ALL, default: true },
                                        { label: t("Show Themes"), value: SearchStatus.THEME },
                                        { label: t("Show Snippets"), value: SearchStatus.SNIPPET },
                                        { label: t("Show Most Liked"), value: SearchStatus.LIKED },
                                        { label: t("Show Dark"), value: SearchStatus.DARK },
                                        { label: t("Show Light"), value: SearchStatus.LIGHT },
                                        { label: t("Show Enabled"), value: SearchStatus.ENABLED },
                                        { label: t("Show Disabled"), value: SearchStatus.DISABLED },
                                    ]}
                                    // @ts-ignore
                                    value={searchValue.status}
                                    clearable={false}
                                    onChange={v => onStatusChange(v as SearchStatus)}
                                    closeOnSelect={true}
                                />
                            </div>
                        </div>
                        <div>
                            {filteredThemes.length ? filteredThemes.map((theme: Theme) => (
                                <ThemeCard
                                    key={theme.id}
                                    theme={theme}
                                    enabledThemeLinks={enabledThemeLinks}
                                    likedThemes={likedThemes}
                                    setEnabledThemeLinks={setEnabledThemeLinks}
                                />
                            )) : <div
                                style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    justifyContent: "center",
                                    alignItems: "center",
                                }}>
                                <p style={{
                                    fontSize: "1em",
                                    color: "var(--text-default)"
                                }}> {failed ? t("Themes couldn't be loaded.") : t("No theme found.")} </p>
                                <p style={{
                                    fontSize: ".75em",
                                    color: "var(--text-muted)"
                                }}> {failed ? t("The theme server isn't responding right now. Try again later.") : t("Try narrowing your search down.")} </p>
                                {failed && <Button onClick={() => { setFailed(false); setLoading(true); setReload(value => value + 1); }}>{t("Try Again")}</Button>}
                            </div>
                            }
                        </div>
                    </>)}
            </>
        </div>
    );
}

function ThemeLibrary() {
    return (
        <SettingsTab>
            <ThemeTab />
        </SettingsTab>
    );
}

export default wrapTab(ThemeLibrary, "Theme Library");

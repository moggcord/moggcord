/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const localesDirectory = "src/moggcord/i18n/locales";

const strings = new Set(JSON.parse(readFileSync("src/moggcord/i18n/strings.json", "utf8")));
const tokenPattern = /\{[\w.]+\}|%[sd]|\$\{[^}]*\}|`[^`]*`|https?:\/\/\S+|\n/g;
const tokens = text => (text.match(tokenPattern) ?? []).sort().join("\u0000");

function checkLocale(file) {
    const errors = [];
    let translations;
    try {
        translations = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
        return { errors: [`Invalid JSON: ${err.message}`], missing: strings.size, stale: 0 };
    }

    let stale = 0;
    for (const [source, value] of Object.entries(translations)) {
        if (!strings.has(source)) {
            stale++;
            continue;
        }
        if (typeof value !== "string" || !value.trim()) errors.push(`Empty translation for ${JSON.stringify(source)}`);
        else if (tokens(source) !== tokens(value)) errors.push(`Placeholders, code or links changed in ${JSON.stringify(source)} => ${JSON.stringify(value)}`);
    }

    const missing = [...strings].filter(source => !(source in translations)).length;
    return { errors, missing, stale };
}

const requested = process.argv.slice(2);
const files = requested.length
    ? requested.map(code => join(localesDirectory, `${code}.json`))
    : readdirSync(localesDirectory).filter(name => name.endsWith(".json")).map(name => join(localesDirectory, name));

let failed = false;
for (const file of files) {
    const { errors, missing, stale } = checkLocale(file);
    failed ||= errors.length > 0;
    process.stdout.write(`${file}: ${strings.size - missing}/${strings.size} translated, ${stale} unknown, ${errors.length} errors\n`);
    for (const error of errors.slice(0, 20)) process.stdout.write(`  ${error}\n`);
}
process.exitCode = failed ? 1 : 0;

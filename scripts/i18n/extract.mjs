/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const stringsFile = "src/moggcord/i18n/strings.json";

const files = readdirSync("src", { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts"))
    .map(entry => join(entry.parentPath, entry.name));
const isPluginFile = file => /^src[\\/](plugins|moggcordplugins)[\\/]/.test(file);

const strings = new Set();

const text = node => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
const property = (object, name) => object.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText() === name)?.initializer;
const add = value => value?.trim() && strings.add(value);

function collectSettings(object) {
    if (!object || !ts.isObjectLiteralExpression(object)) return;

    for (const setting of object.properties) {
        if (!ts.isPropertyAssignment(setting) || !ts.isObjectLiteralExpression(setting.initializer)) continue;

        add(text(property(setting.initializer, "description")));
        const choices = property(setting.initializer, "options");
        if (choices && ts.isArrayLiteralExpression(choices))
            for (const choice of choices.elements)
                if (ts.isObjectLiteralExpression(choice)) add(text(property(choice, "label")));
    }
}

for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);

    const visit = node => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t") {
            add(text(node.arguments[0]));
        } else if (isPluginFile(file) && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ts.isObjectLiteralExpression(node.arguments[0] ?? {})) {
            const [object] = node.arguments;
            if (node.expression.text === "definePlugin") {
                add(text(property(object, "description")));
                collectSettings(property(object, "options"));
            } else if (node.expression.text === "definePluginSettings") {
                collectSettings(object);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
}

const sorted = [...strings].sort();
writeFileSync(stringsFile, JSON.stringify(sorted, null, 4) + "\n");
const words = sorted.reduce((sum, s) => sum + s.split(/\s+/).length, 0);
process.stdout.write(`Extracted ${sorted.length} strings (${words} words) from ${files.length} files into ${stringsFile}\n`);

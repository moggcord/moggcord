/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { join, normalize } from "path";

export function ensureSafePath(basePath: string, path: string) {
    const normalizedBasePath = normalize(basePath + "/");
    const normalizedPath = normalize(join(basePath, path));
    return normalizedPath.toLowerCase().startsWith(normalizedBasePath.toLowerCase()) ? normalizedPath : null;
}

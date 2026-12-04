/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { findStoreLazy } from "@webpack";

export const GIFPickerViewStore: { getSelectedFormat(): string; } = findStoreLazy("GIFPickerViewStore");

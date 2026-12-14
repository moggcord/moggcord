/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { measureGeneratedPitch } from "./pitch-wasm-fixture.mjs";

for (const harmonic of [false, true])
    for (const semitones of [4, -4, 12, -12])
        test(`actual pinned WASM shifts ${harmonic ? "voiced harmonics" : "pure tones"} by ${semitones} semitones in both channels`, async () => {
            const result = await measureGeneratedPitch(semitones, false, harmonic);
            for (const channel of result.channels) {
                assert.ok(channel.fundamental.hz !== null);
                const error = Math.abs(channel.fundamental.hz - channel.expected) / channel.expected;
                assert.ok(error < 0.015, `Expected ${channel.expected}, measured ${channel.fundamental.hz}`);
                assert.ok(channel.fundamental.correlation > 0.98, `Correlation ${channel.fundamental.correlation}`);
                assert.ok(channel.rms > 0.001 && channel.rms < 0.08, `RMS ${channel.rms}`);
            }
        });

/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import assert from "node:assert/strict";
import test from "node:test";

import { measureGeneratedPitch, measureGeneratedPitchLatency } from "./pitch-wasm-fixture.mjs";

const configuration = { blockMs: 80, intervalMs: 20, splitComputation: true };

for (const sampleRate of [44_100, 48_000])
    for (const harmonic of [false, true])
        for (const semitones of [4, -4, 12, -12])
            test(`configured ${sampleRate} Hz shifts ${harmonic ? "voiced harmonics" : "independent tones"} by ${semitones} semitones`, async () => {
                const result = await measureGeneratedPitch(semitones, false, harmonic, { sampleRate, configuration, includeSpectrum: false });
                assert.ok(Math.abs(result.latencyMs - 100) < 0.1);
                for (const channel of result.channels) {
                    assert.ok(channel.fundamental.hz !== null);
                    assert.ok(Math.abs(channel.fundamental.hz - channel.expected) / channel.expected < 0.015, JSON.stringify(channel));
                    assert.ok(channel.fundamental.correlation > 0.98, JSON.stringify(channel));
                    assert.ok(channel.rms > 0.001 && channel.rms < 0.08, JSON.stringify(channel));
                }
            });

for (const sampleRate of [44_100, 48_000])
    for (const config of [{ preset: "default" }, configuration])
        test(`actual ${sampleRate} Hz ${config.preset ?? "configured"} transient lag remains fixed and agrees with real latency RPC`, async () => {
            const result = await measureGeneratedPitchLatency(config, sampleRate);
            for (const value of [result.early, result.late]) {
                assert.ok(value.correlation > 0.98, JSON.stringify(result));
                assert.ok(Math.abs(value.lagMs - result.reportedLatencyMs) < 10, JSON.stringify(result));
            }
            assert.ok(Math.abs(result.early.lagMs - result.late.lagMs) < 10, JSON.stringify(result));
        });

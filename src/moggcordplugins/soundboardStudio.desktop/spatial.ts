/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { clamp, PARAMETER_RAMP } from "./dsp";
import type { SoundboardSettings } from "./types";

export const MIN_SPATIAL_SPEED = 0.05;
export const MAX_SPATIAL_SPEED = 8;
export const MAX_SPATIAL_WIDTH = 100;
export const MAX_SPATIAL_TILT = 90;
const PING_PONG_SHAPE = 3;
const CONTROL_CURVE_SIZE = 1025;

export interface SpatialEffect {
    input: GainNode;
    output: GainNode;
    manualPan: StereoPannerNode;
    movingPan: StereoPannerNode;
    orbit: PannerNode;
    dry: GainNode;
    sweepWet: GainNode;
    orbitWet: GainNode;
    sine: OscillatorNode;
    cosine: OscillatorNode;
    sweepDepth: GainNode;
    pingPongDepth: GainNode;
    orbitX: GainNode;
    orbitY: GainNode;
    orbitZ: GainNode;
    readonly disposed: boolean;
    dispose(): void;
}

export function pingPongCurve(): Float32Array<ArrayBuffer> {
    const curve = new Float32Array(CONTROL_CURVE_SIZE);
    for (let index = 0; index < curve.length; index++) {
        const value = index / (curve.length - 1) * 2 - 1;
        curve[index] = Math.tanh(value * PING_PONG_SHAPE) / Math.tanh(PING_PONG_SHAPE);
    }
    return curve;
}

export function createSpatial(context: BaseAudioContext, manualPan = context.createStereoPanner()): SpatialEffect {
    const input = context.createGain();
    const output = context.createGain();
    const movingPan = context.createStereoPanner();
    const orbit = context.createPanner();
    orbit.panningModel = "HRTF";
    orbit.distanceModel = "inverse";
    orbit.refDistance = 1;
    orbit.rolloffFactor = 0;
    orbit.positionX.value = orbit.positionY.value = orbit.positionZ.value = 0;
    const dry = context.createGain();
    const sweepWet = context.createGain();
    const orbitWet = context.createGain();
    dry.gain.value = 1;
    sweepWet.gain.value = orbitWet.gain.value = 0;
    input.connect(manualPan).connect(dry).connect(output);
    input.connect(movingPan).connect(sweepWet).connect(output);
    input.connect(orbit).connect(orbitWet).connect(output);

    const sine = context.createOscillator();
    const cosine = context.createOscillator();
    sine.type = "sine";
    cosine.setPeriodicWave(context.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0]), { disableNormalization: true }));
    sine.frequency.value = cosine.frequency.value = 0.5;
    const sweepDepth = context.createGain();
    const pingPongDepth = context.createGain();
    const orbitX = context.createGain();
    const orbitY = context.createGain();
    const orbitZ = context.createGain();
    for (const control of [sweepDepth, pingPongDepth, orbitX, orbitY, orbitZ]) control.gain.value = 0;
    const shape = context.createWaveShaper();
    shape.curve = pingPongCurve();
    sine.connect(sweepDepth).connect(movingPan.pan);
    sine.connect(shape).connect(pingPongDepth).connect(movingPan.pan);
    sine.connect(orbitX).connect(orbit.positionX);
    sine.connect(orbitY).connect(orbit.positionY);
    cosine.connect(orbitZ).connect(orbit.positionZ);
    const start = context.currentTime;
    sine.start(start);
    cosine.start(start);
    let disposed = false;
    return {
        input, output, manualPan, movingPan, orbit, dry, sweepWet, orbitWet, sine, cosine,
        sweepDepth, pingPongDepth, orbitX, orbitY, orbitZ,
        get disposed() { return disposed; },
        dispose() {
            if (disposed) return;
            disposed = true;
            sine.stop();
            cosine.stop();
            for (const node of [input, output, manualPan, movingPan, orbit, dry, sweepWet, orbitWet,
                sine, cosine, sweepDepth, pingPongDepth, orbitX, orbitY, orbitZ, shape]) node.disconnect();
        }
    };
}

export function applySpatial(effect: SpatialEffect, settings: SoundboardSettings, now: number): void {
    if (effect.disposed) return;
    effect.input.channelCount = settings.microphoneStereo ? 2 : 1;
    effect.input.channelCountMode = "explicit";
    const width = clamp(settings.microphoneSpatialWidth, 0, MAX_SPATIAL_WIDTH) / MAX_SPATIAL_WIDTH;
    const active = settings.microphoneSpatialEnabled && width > 0;
    const orbit = active && settings.microphoneSpatialMode === "orbit";
    const sweep = active && settings.microphoneSpatialMode === "sweep";
    const pingPong = active && settings.microphoneSpatialMode === "ping-pong";
    const tilt = clamp(settings.microphoneSpatialTilt, -MAX_SPATIAL_TILT, MAX_SPATIAL_TILT) * Math.PI / 180;
    const speed = clamp(settings.microphoneSpatialSpeed, MIN_SPATIAL_SPEED, MAX_SPATIAL_SPEED);
    effect.manualPan.pan.setTargetAtTime(settings.microphoneSpatialEnabled ? 0 : clamp(settings.microphonePan, -100, 100) / 100, now, PARAMETER_RAMP);
    effect.sine.frequency.setTargetAtTime(speed, now, PARAMETER_RAMP);
    effect.cosine.frequency.setTargetAtTime(speed, now, PARAMETER_RAMP);
    effect.dry.gain.setTargetAtTime(orbit ? 1 - width : active ? 0 : 1, now, PARAMETER_RAMP);
    effect.sweepWet.gain.setTargetAtTime(sweep || pingPong ? 1 : 0, now, PARAMETER_RAMP);
    effect.orbitWet.gain.setTargetAtTime(orbit ? width : 0, now, PARAMETER_RAMP);
    effect.sweepDepth.gain.setTargetAtTime(sweep ? width : 0, now, PARAMETER_RAMP);
    effect.pingPongDepth.gain.setTargetAtTime(pingPong ? width : 0, now, PARAMETER_RAMP);
    effect.orbitX.gain.setTargetAtTime(orbit ? Math.cos(tilt) : 0, now, PARAMETER_RAMP);
    effect.orbitY.gain.setTargetAtTime(orbit ? Math.sin(tilt) : 0, now, PARAMETER_RAMP);
    effect.orbitZ.gain.setTargetAtTime(orbit ? -1 : 0, now, PARAMETER_RAMP);
}

# Signalsmith Stretch Web

Vendored official release 1.3.2 from Signalsmith Audio, commit `88061fd4eda56a2353c5d65c74aa3f4ccf76f9da` (2026-10-22).

- [Official source](https://github.com/Signalsmith-Audio/signalsmith-stretch/blob/88061fd4eda56a2353c5d65c74aa3f4ccf76f9da/web/release/SignalsmithStretch.mjs)
- [Official Web Audio documentation](https://github.com/Signalsmith-Audio/signalsmith-stretch/blob/88061fd4eda56a2353c5d65c74aa3f4ccf76f9da/web/release/README.md)
- [Upstream license](https://github.com/Signalsmith-Audio/signalsmith-stretch/blob/88061fd4eda56a2353c5d65c74aa3f4ccf76f9da/LICENSE.txt)

`SignalsmithStretch.mjs` is unmodified, 113,867 bytes, SHA256 `97530b11d5bc01015af4cde40d6aa55ff10c40aa1294ca4c8c5762027d517a46`.

`LICENSE.txt` is unmodified, SHA256 `ee2ef82481ffb445ecdd4b3a4c1f82c0cddb2da8fe39d8e8dc384fffb3e7f06f`. Preserve its MIT notice when distributing this source.

The release embeds its WASM binary. `processor-source.ts` is a generated default-exported string whose decoded UTF-8 bytes exactly match the pinned MJS hash. The adapter imports that ordinary TypeScript module so source packages do not depend on a custom raw-file loader or MJS support. It prepends a scoped registration wrapper to the unchanged source and loads the result through a Blob URL, then revokes that URL after registration. No runtime network fetch is needed. The pinned processor message protocol supplies `configure`, `schedule`, `stop` and `latency`; live input uses equal input/output sample counts, independently changing semitones.

The local wrapper subclasses only the registered processor. Terminal cleanup uses an owned marker argument on the valid upstream `stop` command, acknowledges it, and makes subsequent `process()` calls return `false`. It does not modify global platform APIs or the vendored module. Turning pitch off keeps one reusable inactive processor; disposal and failed initialization terminate that processor instead of leaving an active orphan behind.

Pitch processing introduces algorithmic delay. The adapter exposes the actual reported input-plus-output latency and uses 80 ms blocks, 20 ms intervals and split computation, measured at 100 ms in the pinned WASM at both 44.1 and 48 kHz. This distributes spectral processing across render quanta. Generated independent tones, voiced harmonics and transient-envelope tests cover both sample rates; their Node timings do not establish browser real-time performance or human listening quality. A shorter 60/15 ms candidate was rejected because a 44.1 kHz octave-down tone exceeded the same pitch-accuracy tolerance. The adapter crossfades dry/wet paths; zero semitones uses the original dry path.

Automatic formant compensation is deliberately disabled in this integration. Controlled tests of this exact release on generated pure tones and an eight-harmonic voiced stimulus found incorrect output fundamentals and substantial attenuation with that option enabled; disabling it restored the requested pitch intervals. `tests/pitch-wasm-debug.mjs` records the comparison, and the shipped-mode regression checks cover both stimuli at ±4 and ±12 semitones. Pitch therefore also changes vocal timbre. No claim is made to preserve voice identity or produce artifact-free natural speech at octave shifts; real listening remains necessary. The upstream module itself is unchanged.

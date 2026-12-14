# Discord fixture metadata

Only provenance and checksum metadata is stored here. The test-only fixture loader fetches one exact public Discord asset with a 30-second timeout, rejects redirects, bounds the response to 20 MiB, and verifies its exact byte count and SHA256 before extracting the five required modules with the TypeScript parser. The complete asset and extracted source are held only in memory and are not redistributed or written to the repository. The plugin itself does not use this loader.

Source: https://discord.com/assets/web.7313b47fcaa51471.js

Full-source SHA256: 738c2dd294de17724f70c0757060abd49d6d1954cdfd2fa508f61af848b69198. Exact size: 13,530,651 bytes. Tests run isolated methods/classes with controlled stubs and preserve the original DAVE transform paths. They establish source compatibility, not remote voice or video quality.

Run the aggregate test entry to share the one cached load across all relevant tests. CI depends on that pinned asset remaining available. If it is unavailable, the compatibility tests fail visibly rather than silently accepting a new asset or skipping their checks. For an explicit local replay, set `MOGGCORD_SOUNDBOARD_FIXTURE_PATH` to an already captured copy; the same size and SHA256 verification still applies. The core DSP, online-helper, panel and pitch tests do not require this fixture when run individually.

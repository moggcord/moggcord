# VoiceVUMeters

Per-participant left/right voice meters, peak markers and a divider in the channel list and on call tiles. Fork of [Kurtzon Audio's VoiceVUMeters](https://github.com/kurtzonaudio/kurtcord-plugins), maintained by DavidHiFi. MIT licensed.

## Channel measurement

Web audio clients expose a stream for each participant. The plugin splits each stream into left and right channels. On Discord Desktop, your own meter captures the exact selected input before Discord encoding, without echo cancellation, noise suppression or automatic gain control in that capture. It closes when the input changes or the call or plugin stops.

For other participants on Desktop, the meter shows one level through your local pan, and its tooltip mentions that limitation. A shared output mix never supplies participant identity.

## Settings

Floor sets the bottom of the meter scale. Show Peak holds each channel's peak for 1.5 seconds, then falls at 12 dB per second. Show Self controls the selected input meter. Two bars and the divider remain visible for mono participants. Show VU meters on chooses between voice profile tiles, screen share tiles, or both.

Screen share tiles meter the stream's own audio, never the streamer's microphone. A stream without audio shows no meter, and unopened stream previews stay meter-free. Web clients have no per-stream audio data, so their screen share tiles stay meter-free.

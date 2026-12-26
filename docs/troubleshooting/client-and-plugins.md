# Fix client and plugin problems

[Documentation](../README.md) / Troubleshooting / Client and plugins

## Moggcord settings are missing

Check the Discord channel you opened. A Canary installation does not change Stable. Fully quit and reopen the intended application; if its loader was replaced by a host update, use the latest installer's **Repair** action on that target.

## Discord doesn't finish starting

The small start window shows what Discord is doing. Right after Discord released an update, it can download more than 100 MB here, which takes a while on a slow connection.

If a start gets stuck, the window says why and offers a button:

| The window says | What to do |
| --- | --- |
| Another Discord is still running in the background and blocks the start | Select **Close it and restart**. Discord then starts with your account and settings as before. |
| The other Discord can't be closed | End Discord in the Task Manager or restart your PC. |
| Discord can't get its update | Check your internet connection. If it works, restart your PC. |
| Discord is loaded, but Moggcord doesn't finish starting | Select **Restart in safe mode** and turn off the plugin named there. |
| Files of Moggcord are damaged | Open the Moggcord installer and choose **Repair**. |

Moggcord 1.19.16 and older only show **Loading Moggcord**. If that never ends, open the [Moggcord installer](https://github.com/moggcord/moggcord/releases/latest) and choose **Repair**. It closes every Discord that is left in the background and installs the current version. Your account and settings stay, so there is no need to delete Discord's folders.

If it still doesn't start, [report it](reporting-bugs.md) with the last lines that contain `start +` from `%LOCALAPPDATA%\Moggcord\crash-log.txt`. They name the step where it stopped.

### Safe mode

After three failed starts in a row, Moggcord starts in safe mode: its plugins, themes and QuickCSS are off, and nothing is changed. The window that opens names the plugins that most likely caused it. Turn them off there and restart. To start safe mode yourself, open the Moggcord settings and select **Restart in safe mode**.

## Server settings are gray or blank

First note whether the problem affects only server settings or other dialogs too. Fully restart Discord after updating Moggcord. Temporarily disable recent themes/QuickCSS and recently enabled plugins to narrow the trigger.

Version 1.18.41 included a compatibility fix for BetterSettings and Discord's changed focus component on Canary. A later Discord change can have a different cause; do not assume every blank view is that same fixed regression. Report the Discord build/channel, Moggcord version and whether disabling BetterSettings changes the result.

## A backup has more entries than visible enabled plugins

A backup contains saved configuration, not plugin binaries. It can include disabled entries, internal helpers, unavailable plugins and plugins for another target. The import review separates these groups and estimates visible enabled plugins after restart.

Enable available bundled plugins through settings. Install missing compatible community code separately. Repeated imports/restarts do not fetch absent source. See [Backup and restore](../guides/backup-and-restore.md).

## I only see four plugins

The four defaults are an activation policy, not the intended total catalog. Use **Show All** and clear search/filter text. Confirm that you are on a release containing both collections, then fully restart after updating/repairing.

Do not compare a count of enabled visible entries with all files under `src/plugins` or `src/moggcordplugins`; those include different categories and platform restrictions. See [Plugins and defaults](../guides/plugins.md).

## An expected control is missing

Check that the plugin is available in your build, enabled and actually loaded after any required restart. For account-panel/voice controls, identify whether it fails only in a call, only on one Discord channel or everywhere.

If it is still absent on the current build, include a redacted screenshot and the trigger in a report. A missing icon can be a compatibility patch problem rather than a missing image file.

FakeDeafen changes the advertised mute/deafen status. Enabling it while already really deafened first mutes your microphone, then turns your headphones on so you can listen while still appearing fully muted. Disabling fake mode leaves the microphone muted. Otherwise your real audio controls stay unchanged. See the [current behavior](../guides/plugins.md#fake-deafen-and-fake-mute) before treating a difference between local audio and advertised status as a loading failure.

## The interface looks broken after a theme change

Disable the new theme, then other themes and QuickCSS if needed. Re-enable them individually. Repair preserves saved styling choices, so it may not remove the source of a CSS conflict.

User profile badge requests are cached and have a timeout. Empty responses do not force a refresh of all user views. If opening several profiles still crashes Discord, record which client, which profile, and the time it occurred so the error can be matched to the client logs.

If it occurs without custom styling, report the affected page and enabled plugins. See [Themes and QuickCSS](../guides/themes.md).

## Notifications are empty or a window will not drag

Fully restart after the relevant update so current native/UI code is loaded. Preserve the exact action that triggers an empty notification; settings import, download and apply are different paths. For dragging, distinguish the title bar from buttons and normal interactive content.

Older notification/drag compatibility fixes are recorded in [historical installer notes](../releases/legacy-notes.md). If a current build regresses, use the exact reproduction rather than assuming the older fix covers every Discord build.

[Report a bug](reporting-bugs.md) · [Troubleshooting home](README.md)

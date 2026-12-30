# ClientTags

ClientTags is an optional plugin bundled with Moggcord Desktop and Web. Enable it under Plugins, then right-click a user and choose **ClientTags verwalten**.

Own tags appear first. Tags display only their text. Hover a tag to see whether it is yours or which subscribed Moggcord account supplied it. All tag entries from joined lists are included; available space depends on the Discord surface.

The automatic option marks the recipient of a newly confirmed outgoing one-to-one DM with `bereits angeschrieben`. It ignores incoming messages, groups, guild messages, sending previews and failed sends. It does not scan historical messages.

## Account sync and invitations

Own tags work locally. For cloud sync, open ClientTags settings and choose **Moggcord-Konto verbinden**. Open the verification link, sign in on moggcord.cc if needed, and confirm the code from your own client. The code expires after ten minutes. Existing local tag text, color and Discord user ID records are merged into that Moggcord account's list. No message bodies or Discord account tokens are used.

The Moggcord connection is separate from whichever Discord account is currently signed in. To use the same own list in Desktop, Web or another installation, connect the same Moggcord account there.

Create an invitation code and give it to a friend. The friend connects their own Moggcord account and enters the code under **Liste eines Freundes einbinden**. A join grants read access to the entire owner's tag list. Each viewer keeps their own tags separately. Multiple joined lists are supported.

Owners can load a membership list showing authenticated Moggcord usernames and status:

- **Entfernen** ends current membership. A valid invitation can be used to rejoin.
- **Bannen** also prevents that Moggcord account from joining again, including with a replacement invitation.
- **Entbannen** permits a fresh invitation join. It does not automatically restore membership.

A new invitation invalidates the previous code for future joins; existing members remain. Access checks happen on the server for every synchronization. Changes normally appear within 15 seconds. Already copied information cannot be recalled. Account bans do not identify or block other independently registered accounts.

Connection tokens expire after 90 days. Use **Anmeldung erneuern** to reconnect the same Moggcord account without losing queued local changes. Pending operations are stored locally and retried. When a shared list cannot be refreshed, its tags are hidden until a successful refresh. Personal access requests are not implemented.

## Existing personal SharedUserTags plugin

ClientTags imports own local tags from `SharedUserTags.v1` once, when no ClientTags store exists yet. Legacy server credentials, invitation secrets and old shared-list memberships are not uploaded or converted. Disable the old custom SharedUserTags plugin to avoid duplicate badges. Its stored data is left intact.

## Backend

The matching website module and verification page are in `server/client-tags`. They integrate with the website's existing account database and session validation. This is separate from the desktop installer. The server must have that module deployed before clients can pair, join lists or manage members.

The optional account connection stores tag metadata on moggcord.cc. Disconnecting preserves own local tags and revokes that client's connection token. Invitations authorize read-only membership; callers cannot select an owner by supplying an arbitrary user ID.

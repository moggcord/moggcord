# ClientTags

ClientTags is an optional plugin bundled with Moggcord Desktop and Web. Enable it under Plugins, then right-click a user and choose **ClientTags verwalten**.

Own tags appear first. Tags display only their text. Hover a tag to see whether it is yours or which subscribed Moggcord account supplied it. All tag entries from joined lists are included; available space depends on the Discord surface.

The automatic option marks the recipient of a newly confirmed outgoing one-to-one DM with `bereits angeschrieben`. It ignores incoming messages, groups, guild messages, sending previews and failed sends. It does not scan historical messages.

## Account sync and invitations

Own tags work locally. For cloud sync, open ClientTags settings and choose **Moggcord-Konto verbinden**. Open the verification link, sign in on moggcord.cc if needed, and confirm the code from your own client. The code expires after ten minutes. Existing local tag text, color and Discord user ID records are merged into that Moggcord account's list. No message bodies or Discord account tokens are used.

The Moggcord connection is separate from whichever Discord account is currently signed in. To use the same own list in Desktop, Web or another installation, connect the same Moggcord account there.

Create an invitation code and give it to a friend. The friend connects their own Moggcord account and enters the code under **Liste eines Freundes einbinden**. A join grants read access to the entire owner's tag list. Each viewer keeps their own tags separately. Multiple joined lists are supported.

Owners can load a membership list showing authenticated Moggcord usernames and status:

In **Mitglieder**, the owner can choose **Schreibrechte geben** for an active member. That member becomes an editor and can add, change and remove tags in the shared list. Every connected member receives those changes on the next sync. Editors cannot issue invitations or manage other members of the owner's list.

To write a shared tag, the editor right-clicks a Discord user, opens **ClientTags verwalten**, and selects the shared list under **Speichern in**. **Meine Tags** continues to save only to the editor's personal list. Automatic outgoing-DM markers always go to the personal list.

**Schreibrechte entziehen** returns an editor to read-only access. The server checks current permissions for every write, including retried offline changes. Rejected shared changes are discarded with a visible status message; personal pending changes continue syncing. Removing, banning or leaving a list also clears editor rights. Rejoining begins as a viewer.

The settings manager is in the modal's scrollable settings content, split into **Konto**, **Listen**, **Mitglieder** and **Sammelaktion**. Long member lists remain inside the scrollable panel.

- **Entfernen** ends current membership. A valid invitation can be used to rejoin.
- **Bannen** also prevents that Moggcord account from joining again, including with a replacement invitation.
- **Entbannen** permits a fresh invitation join. It does not automatically restore membership.

A new invitation invalidates the previous code for future joins; existing active members keep their current role. Access checks happen on the server for every synchronization and shared write. Changes normally appear within 15 seconds. Already copied information cannot be recalled. Account bans do not identify or block other independently registered accounts.

Connection tokens expire after 90 days. Use **Anmeldung erneuern** to reconnect the same Moggcord account without losing queued local changes. Pending operations are stored locally and retried. When a shared list cannot be refreshed, its tags are hidden until a successful refresh. Personal access requests are not implemented.

## Bulk tags

In **Sammelaktion**, paste Discord user IDs, one per line, or select a `.txt` or `.csv` text file up to 256 KiB. Whitespace, commas and semicolons also separate IDs. IDs remain strings; no numeric conversion is performed. Duplicate IDs are counted once. A batch accepts up to 1,000 different IDs. Invalid input prevents the action instead of silently skipping records.

For example, paste:

```text
123456789012345678
234567890123456789
345678901234567890
```

Choose **Meine Tags** or a shared list in which you have editor rights, enter `Staff` and choose a color. **Tag für 3 User hinzufügen** sets that tag for the three IDs. **Tag für 3 User entfernen** removes only `Staff` from those IDs; other labels remain. Repeating an action skips records already in the requested state. The same controls work locally without an account and synchronize when connected.

Cloud writes are queued and sent in bounded batches. The status shows whether synchronization has completed. Each server batch is atomic; a large action can span several batches. If permissions are revoked or the list is full, completed batches remain and unsent work is reported by the synchronization status. This feature changes tag metadata and does not send Discord messages.

## Existing personal SharedUserTags plugin

ClientTags imports own local tags from `SharedUserTags.v1` once, when no ClientTags store exists yet. Legacy server credentials, invitation secrets and old shared-list memberships are not uploaded or converted. Disable the old custom SharedUserTags plugin to avoid duplicate badges. Its stored data is left intact.

## Backend

The matching website module and verification page are in `server/client-tags`. They integrate with the website's existing account database and session validation. This is separate from the desktop installer. The server must have that module deployed before clients can pair, join lists or manage members.

The optional account connection stores tag metadata on moggcord.cc. Disconnecting preserves own local tags and revokes that client's connection token. Invitations start with read-only membership. Owners explicitly grant editor rights; callers cannot gain access by supplying an arbitrary user ID or list ID.

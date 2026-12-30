# Website integration

These files belong beside the existing moggcord.cc backend modules. They are source for the account service, not an additional process shipped inside Discord.

In the existing `createApplication` scope, after the session helpers and JSON/rate-limit helpers exist:

```js
const { createClientTags } = require('./client-tags.cjs');
const clientTags = createClientTags({
  db, json, readJson, requireUser, rateLimit,
  blocked: id => Boolean(security.userBlock(id))
});
```

After deriving the validated website origin and request URL, invoke the module before the website's general cookie-only mutation guard:

```js
if (await clientTags.handle(req, res, url, origin)) return;
```

Only `/api/plugins/clienttags/` and the two verification-page routes are handled. Plugin routes authenticate their own scoped bearer tokens. The website-only approval route separately requires the existing authenticated cookie, exact website Origin, and `X-Moggcord-Request: 1`. The general website guard must remain unchanged for every other route.

Keep `client-tags-page.html` and `client-tags-page.js` adjacent to the module. Existing website CSP permits its same-origin script. Back up the website database before first deployment; the module creates namespaced `client_tag_*` tables with foreign keys to existing website user IDs.

Tokens and invitations are random 256-bit values; only their SHA-256 fingerprints are stored on the server. Device codes expire after ten minutes and can be approved only once. Scoped client tokens expire after 90 days. Account and membership authorization is checked on every data request. Membership identity comes from the website account, never an arbitrary client-submitted Discord user ID.

Deployments must preserve these tables and check account bans through the supplied callback. Database backups contain private tag metadata and must stay private. The in-repository test `scripts/tests/client-tags.test.cjs` exercises the server authorization, invitation and membership transitions without real accounts or external services.

The member table migrates existing rows to the `viewer` role. Owners can grant or revoke `editor` through the authenticated `member` endpoint. Removing, banning or leaving clears editor rights. Editors can write tags but cannot manage the owner's invitations or members.

The original `operations` endpoint remains compatible with personal writes. `shared-operations` requires an explicit list ID. `batch-operations` accepts bounded arrays of operations for one target list. Current account, owner and editor permissions are checked inside the write transaction before idempotency checks. The separate shared and batch routes prevent an older backend from silently treating a shared write as a personal one.

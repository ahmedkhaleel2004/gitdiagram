# Browse search

One Durable Object, `BrowseSearch`, that keeps the browse index loaded and
answers what the small manifest cannot: searches, filters and deep pages. Both
servers (`wrangler.server.jsonc`, `wrangler.server-local.jsonc`) bind it as
`BROWSE_SEARCH`. It has no public address and only reads the public bucket.

The logic is the site's own (`src/features/browse/search-copy.ts` and
`compact-index.ts`) and is tested there. Run `bun ci` and `bun run typecheck`
here.

**First deploy, by hand, before the servers that bind it:** from the repository
root, `bunx wrangler deploy -c workers/browse-search/wrangler.jsonc`. It needs
no secrets and does nothing until it is asked. Without it a site deploy stops
before it builds or uploads anything (`scripts/cf-needed-workers.mjs`). From
then on every site deploy ships it too, so it never runs older search code than
the servers.

When it is loading, down or slow the servers read the index themselves, so it
can be rolled back on its own at any time. To stop using it, roll back the two
servers; delete it only when no server binds it.

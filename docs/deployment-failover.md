# Offline Railway recovery

GitDiagram has one application implementation and one live deployment target:

- **Live production:** Cloudflare Workers serve the site at `gitdiagram.com` (see "hosting on cloudflare" in [the agent guide](operations/agent-guide.md)). A bad release is rolled back there, with `wrangler rollback`.
- **Offline recovery option:** `Dockerfile` and `railway.json` can package the same application for Railway if Cloudflare itself must be replaced. The `Dockerfile` is also the image the render containers run, so it is built on every change to what they run.

There is no deployed Railway service, connected Railway source, Railway domain, or Railway DNS record. Railway is not receiving traffic and is not part of the normal request path.

## What is retained

The repository keeps a production-only Docker path that:

- builds the existing Next.js application with `output: "standalone"`;
- runs the generated server as a non-root user;
- respects the platform-provided `PORT`;
- exposes the same UI, Route Handlers, graph compiler, quota logic, cancellation protocol, and persistence code as production;
- uses `/api/healthz` as its deployment health check.

This is not the old Python/FastAPI backend. No Python service or second API implementation is required.

## Recreate Railway only when needed

Do not run these commands during normal operation. In a real recovery:

1. Check out the exact production commit and pass the local quality gate.
2. Link this directory to an empty Railway project with `railway link`, or create a new one with `railway init --name gitdiagram`.
3. Create an unconnected service:

   ```bash
   railway add --service gitdiagram-api
   ```

4. Add the required variables from `.env.example`. Supply secret values through stdin so they do not enter shell history:

   ```bash
   railway variable set VARIABLE_NAME --stdin --service gitdiagram-api
   ```

5. Upload and deploy the current checkout:

   ```bash
   railway up --service gitdiagram-api
   ```

   `railway up` does not connect the service to GitHub and does not create a public domain by itself.

6. Add a temporary Railway domain, then verify health, cost estimation, a small streamed generation, cancellation, and persisted diagram state.
7. Only after those checks pass, make an explicit routing decision. Keep the Cloudflare Workers intact until the incident is resolved.

### Trust boundaries outside Cloudflare

Several controls read request headers that the site's Worker writes on every request (`cloudflare/worker.ts`): `x-vercel-ip-*` (country, region, city, latitude and longitude) and `x-forwarded-for` / `x-real-ip`. Behind Railway's proxy, or any other host, a client can set or prefix them. On such a host:

- the video early-access gate (`audience.ts`) can be passed by sending a matching `x-vercel-ip-*` location;
- per-network (per-IP) video and MP4 limits and the diagram generation rate limit can be dodged by changing `x-forwarded-for` on each request.

The overall daily caps, the per-browser limits and the complimentary token quota still bound total spend. Before sending real traffic to any other host, pause new videos or open the gate to everyone from the dashboard so the location rule is not relied on, and consider lowering the overall daily limits.

Because the whole Next.js application moves together, recovery does not need a browser CORS toggle, a public backend selector, or a data migration. R2 owns diagram artifacts. The state Worker's Durable Object ([workers/state](../workers/state/README.md)) owns shared quota, cancellation, lock, and failure state, and the `UPSTASH_REDIS_REST_*` settings point at its HTTP endpoint. Both are on Cloudflare: if those are down too, moving the application alone does not bring them back.

## Return to Cloudflare

1. Verify `https://gitdiagram.com/api/healthz` and a small production generation.
2. Point `gitdiagram.com` back at the Workers if routing changed.
3. Remove the temporary Railway domains and delete the Railway service.
4. Confirm the Railway project has no services and the DNS zone has no Railway records.

The checked-in recovery files remain available for the next incident without keeping Railway compute, deployments, or public endpoints alive.

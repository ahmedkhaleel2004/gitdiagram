# Deploy GitDiagram on Render

Run your own copy of GitDiagram for public GitHub repositories. One web service builds the [Dockerfile](../Dockerfile) and serves the site and its API. Your browser lays out the diagrams. Videos, private GitHub sign-in and analytics are off by default.

## Before deploying

Use separate resources for your instance. Keep all credentials in Render, out of the repository.

- **Cloudflare R2** — Create two distinct buckets with public internet access disabled. Set `R2_PUBLIC_BUCKET` and `R2_PRIVATE_BUCKET` to their names. The first stores public repository data. Create an Object Read & Write token scoped to both buckets. Use the account ID, access key ID and secret access key for `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`.
- **Upstash Redis** — Copy the database's REST URL and read/write REST token into `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. The app uses HTTP for locks and quotas. A Redis connection string won't work.
- **OpenAI** — Supply an `OPENAI_API_KEY` with access to the [default model](../.env.example). Anyone visiting your public URL can use that key for generation. The Blueprint enables a daily quota of 250,000 tokens for the server key. This is an application estimate, not a billing limit. Set provider spending controls before sharing the URL.

## Launch

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/ahmedkhaleel2004/gitdiagram)

Fill in the eight values above and review the service before deploying. The [Blueprint](../render.yaml) selects the free web plan. External services can charge for usage. Render generates `CACHE_KEY_SECRET` once. Keep it stable across deploys. No persistent disk is needed.

Open `/api/healthz` on the new service. A 503 lists failed checks. Verify the bucket permissions, REST credentials and provider key. A 200 checks storage reads and the presence of a model key. To verify model access and writes, generate a diagram for a small repository you know and reload it.

Auto-deploy is off so changes to the upstream repository don't roll out to your instance. Deploy updates manually. For more GitHub API capacity, add a public-read-only `GITHUB_PAT` in Render. See the [setup guide](dev-setup.md) for additional configuration.

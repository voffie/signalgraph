# Cloudflare Queues example

The orders Worker publishes an order to two Cloudflare queues. The Analytics and Billing handlers each receive it. A separate Devtools Worker uses D1 to store its connection settings and can display the deployed application's traces from Workers Observability.

## Prepare the example

Run from the repository root.

```sh
pnpm install
pnpm --filter signalgraph build
pnpm --filter @signalgraph/devtools build
pnpm --filter @signalgraph/adapter-cloudflare-example generate
cd examples/adapter-cloudflare
```

## Run locally

Run `pnpm run dev` to start the Workers and queues locally. Use the `url` output to publish orders and watch the terminal for handler logs. Use `devtoolsUrl` to open the Devtools UI. To view this example's native traces in Devtools, deploy the orders Worker to Cloudflare.

## Deploy to Cloudflare

Run `pnpm run deploy` to deploy both Workers and their resources. Use `url` to publish orders and `devtoolsUrl` to open Devtools. You can see the orders Worker's handler logs under **Observability** → **Live logs** in the Cloudflare dashboard.

1. Restrict access to the Devtools Worker before connecting it to account traces. [Protect a Worker with Cloudflare Access](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/#manage-access-to-workersdev)
2. Add `CLOUDFLARE_API_TOKEN` as a secret on the Devtools Worker. Use a token with **Workers Observability Read** access to your Cloudflare account. [Cloudflare Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
3. Open `devtoolsUrl`, add a **Cloudflare** connection with your account ID, and select it. Publish an order and use **Switch trace** in Devtools to view the message and both handlers.

## Publish an order

Use the URL Alchemy prints in either mode. For example, if the local Worker is on port 1337:

```sh
curl -i -X POST http://localhost:1337/orders
```

Expect HTTP `202` with `Order queued.` and look for `Analytics received an order` and `Billing received an order` in the logs. The example publishes a fixed order ID and accepts unauthenticated requests.

## Remove the deployment

Run `pnpm run destroy` from this directory. Keep the example's `.alchemy` state until Alchemy has removed the deployment.

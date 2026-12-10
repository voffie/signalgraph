# @signalgraph/devtools

Devtools reads traces from Grafana Tempo or Cloudflare Workers Observability. The graph shows which handlers received a message and which messages those handlers published.

![Message graph and timeline showing orders.created reaching Analytics and Billing, then Billing publishing billing.completed for Email](https://raw.githubusercontent.com/voffie/signalgraph/main/apps/docs/docs/integrations/images/trace_overview.png)

## Run on Node.js or Bun

Run Devtools with Node.js 22.19 or newer, or Bun 1.4.5 or newer. It uses the runtime's built-in SQLite to store settings.

```sh
npm install effect signalgraph @signalgraph/devtools
```

Import `Devtools` from `@signalgraph/devtools` and start it with `client.listen({ integrations: [Devtools()] })`. Open `http://127.0.0.1:4300` and add a connection in settings.

The Devtools server listens on loopback by default and stores settings in `./.signalgraph/devtools.db`. Bind the server to a trusted interface. It displays application trace data.

## Run on Cloudflare Workers

In your Alchemy stack, import `devtoolsWorker` from `@signalgraph/devtools/cloudflare` and call `yield* devtoolsWorker()`. Alchemy deploys a separate Worker and provisions a D1 database for its settings. Restrict access before connecting the Worker to your trace data. [Cloudflare deployment guide](https://signalgraph-docs.voffie.workers.dev/integrations/devtools/#host-devtools-on-cloudflare)

## Connect to a trace source

- **Tempo**. Configure your application's OpenTelemetry exporter to send traces to Tempo. In Devtools, enter its query URL, such as `http://localhost:3200` for a local instance.
- **Cloudflare**. Enable native tracing in your application Worker and enter your Cloudflare account ID in Devtools. Set `CLOUDFLARE_API_TOKEN` on the Devtools server, or add it as a secret on the Devtools Worker. The token needs **Workers Observability Read** access to the account. [Cloudflare adapter guide](https://signalgraph-docs.voffie.workers.dev/adapters/cloudflare/)

Use **Refresh trace** to fetch again from the active connection. With a trace selected, this reloads that trace. On the default view, it fetches the latest trace. After a provider error, use **Retry trace**.

## Links

- [Devtools setup and trace inspection](https://signalgraph-docs.voffie.workers.dev/integrations/devtools/)
- [Report a bug or request a feature](https://github.com/voffie/signalgraph/issues)

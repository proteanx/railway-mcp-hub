# Security

What the hub enforces, how, and where it stops. Read this before you give it
a token you care about.

## What it protects

Railway project tokens can do anything in their environment: read every
variable, deploy, change settings. Railway offers no read-only or narrower
token for this. So the hub keeps the project tokens itself, and gives each
agent a token that is useless anywhere else. Whatever an agent may do, it
does through the hub, which checks every call.

## How

| Threat | What stands against it |
| --- | --- |
| An agent reaches a project it wasn't granted | Every call resolves to one of the calling agent's grants or fails, with the same answer whether or not the target exists. Then the hub calls Railway with that grant's project token, which Railway itself confines to one environment |
| An agent reads secrets | Without the `variables` capability the variable tools are absent, and the call that reads variable values is refused below the tools. Logs and settings are scrubbed of the service's variable values, current ones and those of the deployment whose logs are shown: in any letter case; raw, JSON-escaped (with or without escaped slashes), URL-encoded (loosely or strictly, `%20` or `+`), and line by line; 8 characters or longer, or 4 for a variable whose name says it is a secret (`PASSWORD`, `TOKEN`, `KEY`, …) unless the value is a plain word. Credential shapes are scrubbed too: passwords in URLs, secret query parameters and `key=value` pairs, authorization headers, bearer tokens, private keys, common token formats. In a structured log line, a field whose name says it holds a credential (`password`, `authorization`, `cookie`, `apiKey`, …) is withheld at any depth of its JSON |
| An agent uses search to test guesses at a secret | Without `variables`, search words and path filters never go to Railway: the hub applies them to lines it has already scrubbed, so a guess finds nothing |
| An agent sends its own query | It can't: the hub sends only the GraphQL documents in its code, each validated against Railway's schema in the tests, with agent input passed only as variables |
| A JSON field carries more than expected | Documents select explicit fields; an opaque field (a deployment's `meta`) is reduced to one value before it leaves the hub, and the tests refuse any undeclared one |
| A hub token leaks | It reaches only its agent's grants. Revoke it by removing the agent's hash and restarting. The hub stores only hashes, and accepts only its own 256-bit tokens |
| A Railway token ends up in the wrong variable | Pins (`projectId`, `environmentId`) make the hub refuse to start; `check` and the start-up logs show every token's scope |
| A web page drives the hub from a browser | Any request with a foreign `Origin` is refused; on a loopback bind the `Host` header must name the machine (no DNS rebinding); and every request needs a token |
| A redirect carries a token away | The client to Railway refuses redirects, which would carry the project token header |
| Logs leak secrets | Logs hold no token, no variable value and no tool argument |
| A probe goes unnoticed | Every request is logged with its agent, method, tool and status, including calls refused before any tool runs, and every request refused at the door with its reason and address |
| One agent starves the others | At most 8 tool calls in flight per agent; concurrent reads of one environment's services share one request; large logs are scrubbed in batches that let other requests through; listen streams are refused. There are no per-minute rate limits yet |
| A prompt injected into logs steers an agent | Output is data. Elevated tools are marked destructive in MCP, so clients that honour the hint ask before running them. Keep production read-only where you can |

## Where it stops

- **What scrubbing can't catch.** A secret that isn't a variable, a value
  printed in pieces or encoded otherwise (base64, `\u` escapes, a hash), a
  structured field holding a credential under a name that doesn't say so, a
  value shorter than the floors above, a value the service no longer has
  when Railway doesn't return the deployment's own variables, and a sealed
  variable, which nobody can read back. Treat scrubbing as a strong filter,
  not a proof.
- **Code an agent deploys.** An agent that can change the code a service
  runs, by pushing to the repository Railway deploys from and redeploying,
  or simply through Railway's own deploy on push, can read every variable
  through that code: print it encoded, or send it elsewhere. `deploy`
  without `variables` keeps secrets out of the hub's answers, not out of
  reach of code the agent writes.
- **Text an agent puts in the logs.** Scrubbing compares log text with
  secret values, and an agent can get its own text into the logs (a request
  to the service will do). Seeing its text come back scrubbed tells it the
  text equals a variable's value, so it can test guesses this way: harmless
  for long random secrets, not for weak or reused ones. Use strong values,
  different in each environment.
- **The hub's host holds every token.** Anyone who controls the machine or
  container running the hub controls every project token in it. Run it where
  agents can't: outside their sandbox, with its environment and
  configuration out of their reach.
- **Stdio mode is not a boundary.** There, the agent's own configuration
  holds the Railway token, and the agent could use it directly. The access
  level only guards against mistakes.
- **Grants are per environment.** A grant reaches every service in its
  environment; there is no per-service grant.
- **Logs show the IDs an agent acted on.** Treat them as operational
  records.
- **Browsers.** The hub serves MCP clients, not web pages: it answers no
  CORS preflight request, so a browser can't call it cross-origin, whatever
  `allowedOrigins` lists.

## Running it

- Run it as a service of its own: [running.md](running.md) has a systemd
  unit that gives it its own user, no privileges and a read-only view of
  the system.
- Bind to loopback (the default) when the agents are on the same machine.
- Anywhere else, put TLS in front: a reverse proxy, or a platform that
  terminates TLS for you. The hub serves plain HTTP and warns when bound to a
  non-loopback address.
- Give each agent its own token, and each token only the grants it needs.
  Prefer `read-only` for production, and `["deploy"]` over `full` for agents
  that only ship.
- Pin every token, and run `check` after changing the configuration.
- Rotate a Railway token in Railway, update its variable, and restart. Rotate
  an agent token with `railway-mcp-hub token`.

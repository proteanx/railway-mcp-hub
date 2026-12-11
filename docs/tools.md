# Tools

The hub's tools keep the names, arguments and text output of the MCP server
built into Railway's CLI (`railway mcp local`, as of CLI 5.80), so prompts
written for it carry over. Differences are listed at the end.

Every tool that acts on an environment takes `project_id`, `environment_id`
and, for a service, `service_id`. Each accepts an ID or a name, and may be
left out when the agent's grants (or the environment's services) leave one
choice; otherwise the error lists the choices. Unknown arguments are
refused.

## Read: every grant

| Tool | Arguments | Returns |
| --- | --- | --- |
| `whoami` | none | The agent, and each project and environment it can reach with its access there |
| `list_projects` | none | The agent's projects, each with its environments and access |
| `list_services` | `project_id` | `## Services in project: <name>`, then `- <service> (id: <id>)` lines: the services that run in your environments of it, not those only in others |
| `list_deployments` | `project_id`, `environment_id`, `service_id`, `limit` (1 to 100, default 20) | `<id> \| <status> \| <created at> \| <commit hash or ->` lines, newest first |
| `environment_status` | `project_id`, `environment_id` | A table of service, latest status, active deployments, latest deploy time |
| `get_service_config` | `project_id`, `environment_id`, `service_id` | Source, root directory, build command, builder, start command, replicas, sleep, health check path, and the number of the service's own variables |
| `get_logs` | see below | `[<timestamp>] <message>` lines, a structured line's fields following its message as `key=value`; HTTP logs as `[<timestamp>] <method> <path> <status> <ms>ms` |
| `list_domains` | `project_id`, `environment_id`, `service_id` | `- https://<domain> (type, id, target_port, sync_status)` lines, Railway domains first |
| `domain_status` | `project_id`, `environment_id`, `service_id`, `domain` (name, URL or ID) | The domain's sync status and, for a custom domain, verification, certificate and the DNS records to set |

### `get_logs`

| Argument | Meaning |
| --- | --- |
| `deployment_id` | The deployment; default the service's latest. Alone, it is enough: the deployment names its service |
| `log_type` | `deploy` (default), `build` or `http` |
| `lines` | 1 to 5000, default 100: the newest lines |
| `since`, `until` | Relative (`30s`, `5m`, `2h`, `1d`, `1w` ago) or ISO 8601; a time without a zone is UTC |
| `level` | `error`, `warn`, `info` or `debug` (build and deploy logs) |
| `search` | Words to match (build and deploy logs) |
| `method`, `status`, `path`, `request_id` | HTTP log filters: a method, a status (`500`, `>=400`, `500..599`), a path prefix, a request ID |

Build logs are read the way Railway's CLI reads them: from the
deployment's build snapshot, starting five minutes before the deployment was
created.

**Structured logs.** When a service logs JSON, Railway keeps its message and
parses the other fields, and each follows the line's message as
`key=value`, in Railway's order:

```
[2026-12-09T10:00:05Z] request method=POST path=/api/checkout status=500 user={"id":42,"plan":"pro"}
```

A value with a space, quote, `=`, backslash or line break is shown as a
JSON string, so that no field can split its pair or start what looks like
another log line. An object or array is shown as JSON on one line, its
large integers as written. A line without fields reads as it always has.

**Without the `variables` capability,** the output is scrubbed of the
service's variable values (current ones, and those of the deployment whose
logs are shown) and of credential shapes. A structured field whose name
says it holds a credential (`password`, `authorization`, `cookie`,
`apiKey`, `x-api-key`, `accessToken`, `client_secret`, `signature`, `otp`,
…) shows `[REDACTED]` instead of its value, inside JSON objects and arrays
too; `true`, `false`, `null`, empty values and numbers (`tokenCount=1234`)
are kept, except a number under a password or one-time-code name. JSON
nested too deep to check is withheld whole. `search` and `path`
are applied by the hub, to the scrubbed lines, over the newest 5,000 lines
Railway returns: `search` then matches plain words and `"quoted phrases"`,
all of which must appear. Railway's filter operators (`OR`, `-word`,
`@field:value`, parentheses) need the `variables` capability, because a
search sent to Railway could test guesses at a secret. On a busy service
5,000 lines may reach back only hours, so when that window was full and
fewer lines matched than asked for, the answer says how far back it
reached; narrow the window with `since` and `until`, or with a filter
Railway applies (`level`; for HTTP logs `method`, `status` or
`request_id`), to search earlier.

Variables Railway sets that hold no secret (domains, IDs, git metadata,
`PORT`, `NODE_ENV`) aren't scrubbed, and neither are the parts of its
database templates' connections other than the password: user, host, port,
database name and data directory (`PGUSER`, `REDISHOST`, `MYSQLDATABASE`,
…). Their passwords, and the URLs that hold them, are.

## `deploy`

| Tool | Arguments | Does |
| --- | --- | --- |
| `redeploy` | `project_id`, `environment_id`, `service_id`, and at most one of `deployment_id`, `from_source`, `commit_sha` | Redeploys the latest deployment (or `deployment_id`); `from_source` deploys the latest commit or image of the service's source instead; `commit_sha` deploys one commit |
| `restart_deployment` | `project_id`, `environment_id`, `service_id`, `deployment_id` | Restarts the latest deployment (or `deployment_id`) without rebuilding |

## `variables`

| Tool | Arguments | Does |
| --- | --- | --- |
| `list_variables` | `project_id`, `environment_id`, `service_id` | `KEY=VALUE` lines, sorted, then the names of sealed variables, whose values nobody can read |
| `set_variables` | `project_id`, `environment_id`, `service_id`, `variables` (an object of names to values, 1 to 500), `skip_deploys` | Sets the variables, and redeploys unless `skip_deploys` |

## `configure`

| Tool | Arguments | Does |
| --- | --- | --- |
| `generate_domain` | `project_id`, `environment_id`, `service_id`, `domain`, `port` | With `domain`, adds that custom domain and shows its DNS records. Without, returns the service's domains if it has any, or else generates a Railway domain |

## Compared with Railway's server

Railway's CLI server has 47 tools. Here:

| Railway's tools | Here |
| --- | --- |
| `list_services`, `list_deployments`, `environment_status`, `get_service_config`, `get_logs`, `list_domains`, `domain_status`, `list_variables`, `set_variables`, `generate_domain` | Offered, with the same names and arguments |
| `whoami`, `list_projects` | Adapted: a project token has no user, so they report the agent and its granted projects |
| (none) | Added: `redeploy` (the name of Railway's hosted server's tool) and `restart_deployment` |
| `update_domain`, `delete_domain`, `retry_domain_certificate`, `service_metrics`, `http_requests`, `http_error_rate`, `http_response_time`, `list_tcp_proxies`, `get_tcp_proxy`, `create_tcp_proxy`, `remove_tcp_proxy`, `private_network_status`, `private_network_update`, `add_reference_variable`, `update_service`, `scale_service`, `docs_search`, `docs_fetch`, `search_templates` | Not offered yet |
| `create_service`, `remove_service`, `connect_service_source`, `disconnect_service_source`, `deploy_template`, `create_volume`, `update_volume`, `remove_volume`, `create_bucket`, `remove_bucket` | Not offered: whether Railway lets a project token do these is unconfirmed |
| `list_workspaces`, `create_project`, `create_environment` | Out of scope: they need an account token, not a project token |
| `deploy`, `link_service`, `link_environment` | Out of scope: they work on the agent's own directory, which a shared server can't see. `redeploy` covers deploying what Railway already has |

Railway's hosted server (`mcp.railway.com`) has a different set, built
around Railway's own agent, databases and automations, and it doesn't accept
project tokens.

### Differences in behaviour

- IDs or names everywhere, and a left-out ID is filled in only when there is
  one choice, where Railway's server falls back to the directory's
  `railway link`.
- Unknown arguments are refused, so a misspelt `projectId` can't silently
  fall back to a default.
- Failures come back as tool errors with a message, which the model sees.
- `get_logs` refuses a filter that belongs to another log type, and an
  unknown `level`, where Railway's server ignores or passes them. A `search`
  combined with other filters is parenthesised.
- Times without a zone are UTC, where Railway's CLI reads them as local time.
- `get_logs` shows a structured line's fields after its message, where
  Railway's server shows the message alone.
- `list_deployments` takes at most 100, and prints timestamps in ISO 8601.
- `get_service_config` counts the service's own variables, without shared
  ones.
- Output for a grant without `variables` is scrubbed.

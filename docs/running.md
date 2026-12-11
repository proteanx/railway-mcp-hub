# Running the hub as a service

On a Linux machine with systemd, which includes Raspberry Pi OS, Debian
and Ubuntu, [railway-mcp-hub.service](railway-mcp-hub.service) runs the hub
in the background, starts it at boot without anyone logging in, restarts it
if it fails, and sends its logs to the journal. It runs the hub as a user
of its own, with no privileges, and a read-only view of the system.

The steps below install it from source. They use `/opt/railway-mcp-hub`
for the code and `/etc/railway-mcp-hub` for the configuration and tokens;
change the unit's `ExecStart` line if you use other paths.

## 1. Node 24 where the service can run it

The service runs `/usr/bin/node`. Check what you have:

```sh
command -v node && node --version
```

If Node 24 is somewhere else, such as `/usr/local/bin/node`, put that path in
`ExecStart`. A Node installed with nvm lives in your home directory, which
the service's own user usually can't read: install Node 24 for the whole
system instead, or run the service as your own user (step 3).

## 2. The code

```sh
sudo git clone https://github.com/proteanx/railway-mcp-hub.git /opt/railway-mcp-hub
sudo chown -R "$USER": /opt/railway-mcp-hub
cd /opt/railway-mcp-hub
pnpm install --frozen-lockfile
pnpm build
```

This needs pnpm, which Node 24 can provide: `corepack enable pnpm`. The
code belongs to you, not to the service, so the hub can't change it.

## 3. A user for the service

```sh
sudo useradd --system --no-create-home --shell /usr/sbin/nologin railway-mcp-hub
```

To run the hub as your own user instead, skip this step, set `User=` and
`Group=` in the unit to your user and group, and in step 4 give the
configuration directory to yourself.

## 4. The configuration and tokens

From the directory holding your `hub.json` and `.env`:

```sh
sudo install -d -m 700 -o railway-mcp-hub -g railway-mcp-hub /etc/railway-mcp-hub
sudo install -m 600 -o railway-mcp-hub -g railway-mcp-hub hub.json /etc/railway-mcp-hub/hub.json
sudo install -m 600 -o railway-mcp-hub -g railway-mcp-hub .env /etc/railway-mcp-hub/.env
```

`hub.json` is the configuration ([configuration.md](configuration.md));
the hub reads the `.env` beside it for the Railway tokens. Set the address
and port there, since the unit passes neither:

```json
{
  "server": { "host": "0.0.0.0", "port": 8080 }
}
```

Use `0.0.0.0` when agents reach the hub from other machines or containers;
leave the default, `127.0.0.1`, when they run on the same machine. Pick
another port if 8080 is taken.

Check it as the service will see it:

```sh
sudo -u railway-mcp-hub /usr/bin/node /opt/railway-mcp-hub/dist/cli.js check --config /etc/railway-mcp-hub/hub.json
```

## 5. The service

```sh
sudo cp /opt/railway-mcp-hub/docs/railway-mcp-hub.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now railway-mcp-hub
systemctl status railway-mcp-hub
curl http://127.0.0.1:8080/healthz
```

`enable` starts it at every boot; `--now` starts it now too.

## Day to day

| To | Run |
| --- | --- |
| Follow the logs | `journalctl -u railway-mcp-hub -f` |
| See why it stopped | `journalctl -u railway-mcp-hub -n 50` |
| Apply a changed configuration or token | `sudo systemctl restart railway-mcp-hub` |
| Update the hub | `cd /opt/railway-mcp-hub && git pull && pnpm install --frozen-lockfile && pnpm build && sudo systemctl restart railway-mcp-hub` |
| Stop it, and keep it from starting at boot | `sudo systemctl disable --now railway-mcp-hub` |
| See how confined it is | `systemd-analyze security railway-mcp-hub` |

The hub reads its configuration and tokens only as it starts, so restart it
after changing either. It logs one JSON object per line
([configuration.md](configuration.md#logs)); `journalctl -o cat` shows them
without the journal's prefix.

If it fails to start, it is tried again every 10 seconds, and its log says
why: usually a configuration problem, a token that doesn't match its pin,
or Railway unreachable while the network comes up. If a sandboxing line in
the unit is the cause, the log shows a permission error; comment that line
out, run `sudo systemctl daemon-reload`, restart, and please report it.

## Without systemd

The hub needs nothing from systemd: any supervisor that runs
`node dist/cli.js serve --config <file>`, restarts it when it exits and
sends SIGTERM to stop it will do. PM2, for example:

```sh
pm2 start /opt/railway-mcp-hub/dist/cli.js --name railway-mcp-hub -- serve --config /etc/railway-mcp-hub/hub.json
pm2 save
pm2 startup
```

`pm2 startup` prints the command that makes PM2 start at boot, as a
systemd unit on Linux. The unit here does the same with no extra software,
and confines the hub as PM2 doesn't.

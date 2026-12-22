# AfterUpdate

Find out what an update broke, in plain words, and put back what can safely be
put back.

Windows and macOS updates can quietly switch things off: Remote Desktop stops,
SSH no longer answers, a service or scheduled task is disabled, a driver fails.
AfterUpdate remembers how your computer was set up before the update and
compares after it.

> Unofficial community tool. Not made by or affiliated with Apple or Microsoft.

## Install

**Mac**: open Terminal, paste this line, press Return.

```bash
curl -fsSL https://raw.githubusercontent.com/jatsrahul/afterupdate/main/install.sh | bash
```

**Windows**: open PowerShell, paste this line, press Enter.

```powershell
irm https://raw.githubusercontent.com/jatsrahul/afterupdate/main/install.ps1 | iex
```

No administrator password is needed. Installing takes the first picture of your
computer and tells you what is already not right today. Open a new terminal
window to use the `afterupdate` command.

## What it does

| | Windows | Mac |
| --- | --- | --- |
| Remote access | Remote Desktop, its firewall rules, port 3389, RDP Wrapper support, SSH, Tailscale | Remote Login (SSH), Screen Sharing |
| Background work | Services that start by themselves, scheduled tasks, startup apps | Your LaunchAgents, system LaunchDaemons |
| Settings | Power plan, lid and sleep, DNS, proxy | Power settings, DNS, proxy, firewall, FileVault, default shell, Touch ID for sudo, sudo rule files |
| Health | Devices with a driver problem | Apple developer tools, Homebrew |
| Developer tools still found | git, node, python, claude | git, node, python3, claude |

There is no program running in the background. Updates end in a restart, so
AfterUpdate looks when you sign in (the Mac also once a day at noon, from your
next sign-in). It waits about a minute for things to start, looks twice before
raising an alarm, and sends one desktop notification after an update.

Only things that got **worse** are reported, ranked "important" or "worth a
look". The old picture is kept until you fix or accept what is open.

If you use [Pulse](https://github.com/jatsrahul/pulse), the alert also goes to
your phone.

## How to use it

```text
afterupdate check       what is different from before?
afterupdate fix         see what would be put back, then say yes
```

AfterUpdate never changes anything by itself. `fix` lists what it will do, asks,
does it, then looks again to confirm it really worked.

| `fix` can put back | It only tells you how for |
| --- | --- |
| **Windows**: start a service and restore its start type, turn a scheduled task back on, turn Remote Desktop and its firewall rules back on, restore lid and sleep settings | Startup apps, drivers, RDP Wrapper, proxy and DNS |
| **Mac**: load your own LaunchAgents again (no sudo) | Everything else, with the exact command or settings page |

On Windows, items that need administrator rights open the usual permission
prompt, and only those items run with those rights.

## Commands

| Command | What it does |
| --- | --- |
| `afterupdate check` | Compare now with how it was |
| `afterupdate fix [id]` | Put things back (`--yes` skips the question) |
| `afterupdate report` | The last update report |
| `afterupdate accept <id\|all>` | This change is fine, stop reporting it |
| `afterupdate snapshot` | Remember the computer as it is now |
| `afterupdate history` | Saved snapshots and when the build changed |
| `afterupdate status` | Is it set up, and is anything open? |
| `afterupdate install` | Set up again (keeps your saved picture) |
| `afterupdate uninstall` | Remove it |

Exit codes: 0 all fine, 1 something went wrong, 2 problems found.
To change the waiting times, create `~/.afterupdate/config.json` with
`{ "waitSeconds": 75, "confirmSeconds": 120 }`.

## What it touches and privacy

- Everything is in `~/.afterupdate`: the program, your saved picture, the last
  20 snapshots, the report and a small log.
- Mac: one LaunchAgent (`com.jatsrahul.afterupdate`). Windows: one shortcut in
  your Startup folder. Both: one line or entry adding the command to your PATH.
- Snapshots list names of services, tasks, startup apps, devices, DNS and proxy
  addresses and tool paths. They stay on your computer.
- The only network use is the installer's download and, if you set up Pulse, a
  short alert to your Pulse server. It can contain the names of what broke.

## Limits

- **It cannot see privacy permissions on a Mac.** macOS gives no app a way to
  read Screen Recording or Accessibility. After a major macOS update AfterUpdate
  reminds you to look, with the command that opens each page.
- It only knows what was true when it last looked. Something that was already
  broken then is not reported.
- A change that arrives without a new build or update number (some driver
  updates) is taken as the new normal at your next sign-in.
- Without administrator rights some things cannot be read. Those show as "could
  not check" and are never called broken.
- RDP Wrapper: AfterUpdate only reads `rdpwrap.ini`. It does not download, edit
  or patch anything. Get help from the
  [project's issue page](https://github.com/stascorp/rdpwrap/issues), and do
  not paste `iex (irm ...)` fixes from strangers.
- Names containing `* ? [ ]` or curly quotes are not changed for you.
- It does not undo or block updates.

## Uninstall

```bash
afterupdate uninstall
```

This removes the sign-in entry, the PATH entry and `~/.afterupdate`. Things that
`fix` put back stay as they are.

## Build and test

Plain Node.js 18 or newer, no dependencies, nothing to build.

```bash
git clone https://github.com/jatsrahul/afterupdate.git && cd afterupdate
node --test "test/*.test.mjs"
```

The quoted pattern needs Node.js 22. The "Check" workflow, started by hand,
runs the tests on Mac and Windows, then breaks something real, confirms it is
reported, fixes it and uninstalls.

## Licence

MIT. See [LICENSE](LICENSE).

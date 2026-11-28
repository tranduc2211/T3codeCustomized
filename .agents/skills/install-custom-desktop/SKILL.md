---
name: install-custom-desktop
description: Rebuild the T3 Code Custom Windows installer from this repo and install it over the running app, then reopen it. Use when the user wants source changes to show up in their installed app ("cài lại", "install lại", "build lại app", "build installer rồi cài", "update app").
---

# Rebuild and reinstall T3 Code Custom (Windows)

The user runs an installed build of this fork ("T3 Code Custom (Beta)", installed in
`%LOCALAPPDATA%\Programs\t3code-custom`, data in `~/.t3-custom`). Source edits do not
reach it until the installer is rebuilt and reinstalled. Reinstalling keeps chats and
settings; they live in `~/.t3-custom`, not the install folder.

## You will be closed

You are most likely running inside that app. Installing closes it, which ends your
session and every other running thread. So:

1. Finish and verify the code change first (tests/typecheck as usual).
2. Tell the user in one line that the app will close and reopen in a few minutes, and
   that other running threads will stop. Proceed only if they asked for the install or
   agree.
3. Run the script. Everything after the build happens in a detached process.

## Run

From the repo root, in PowerShell (timeout: allow ~15 minutes for the build):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .agents/skills/install-custom-desktop/scripts/install-custom-desktop.ps1
```

From bash, the same command works through `powershell.exe`.

What it does:

1. `vp run dist:desktop:win:x64` → `release/T3-Code-Custom-<version>-x64.exe`.
   It retries up to 3 times only when electron-builder fails with `EBUSY` (Defender
   scanning the freshly edited exe; a rerun passes). Any other failure stops it.
2. Starts the install through WMI so it survives the app closing, then waits 15 s
   (time for you to send your last message), closes the app, runs the installer with
   `/S` (silent, same folder), and starts the app again.

When the script prints `Detached install started`, send your final reply right away:
say the app will close and reopen by itself, and where the log is. Do not run further
tools; the session is about to end.

Other phases: `-Phase build` only builds; `-Phase install -Installer <path>` only installs
an existing installer. `-DelaySeconds <n>` changes the wait before closing the app.

## Checking the result

Log: `%TEMP%\t3code-custom-install.log`. It ends with `DONE` on success or `FAILED: <reason>`.
Build output: `%TEMP%\t3code-custom-build.log`.
If the user asks in a new session whether it worked, read the log and report its last lines.

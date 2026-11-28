<#
Rebuilds the T3 Code Custom Windows installer and installs it over the current app.

  -Phase all      build, then hand off the install to a detached process (default)
  -Phase build    only build; prints the installer path
  -Phase install  close the app, run the installer silently, relaunch (needs -Installer)

The agent running this usually lives inside the app it replaces. Closing the app kills
the agent's process tree, so the install phase is started through WMI: its parent is
WmiPrvSE.exe, outside the app's tree and job object, and it survives the app closing.
#>
param(
  [ValidateSet("all", "build", "install")]
  [string]$Phase = "all",
  [string]$Installer,
  [int]$DelaySeconds = 15
)

$ErrorActionPreference = "Stop"
$RepoRoot = (git -C $PSScriptRoot rev-parse --show-toplevel).Trim()
$Desktop = Get-Content -Raw (Join-Path $RepoRoot "apps\desktop\package.json") | ConvertFrom-Json
$AppDir = Join-Path $env:LOCALAPPDATA "Programs\t3code-custom"
$AppExe = Join-Path $AppDir "$($Desktop.productName).exe"
$LogPath = Join-Path $env:TEMP "t3code-custom-install.log"

function Write-Log([string]$Message) {
  $line = "[{0:yyyy-MM-dd HH:mm:ss}] {1}" -f (Get-Date), $Message
  Add-Content -Path $LogPath -Value $line -Encoding utf8
  Write-Host $line
}

function Invoke-Build {
  $started = Get-Date
  $maxAttempts = 3
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    $buildLog = Join-Path $env:TEMP "t3code-custom-build.log"
    Write-Log "Build attempt $attempt/${maxAttempts}: vp run dist:desktop:win:x64 (output: $buildLog)"
    Push-Location $RepoRoot
    try {
      cmd /c "vp run dist:desktop:win:x64 > `"$buildLog`" 2>&1"
      $exitCode = $LASTEXITCODE
    } finally {
      Pop-Location
    }
    if ($exitCode -eq 0) { break }
    # electron-builder sometimes hits EBUSY while Defender scans the freshly edited exe; a rerun passes.
    $isEbusy = Select-String -Path $buildLog -Pattern "EBUSY" -Quiet
    Get-Content $buildLog -Tail 30 | ForEach-Object { Write-Host $_ }
    if (-not $isEbusy -or $attempt -eq $maxAttempts) {
      throw "Build failed (exit $exitCode). Full output: $buildLog"
    }
    Write-Log "EBUSY from electron-builder, retrying."
  }
  $built = Get-ChildItem (Join-Path $RepoRoot "release") -Filter "T3-Code-Custom-*-x64.exe" |
    Where-Object { $_.LastWriteTime -ge $started } |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
  if ($null -eq $built) { throw "Build reported success but no new release\T3-Code-Custom-*-x64.exe was written." }
  Write-Log "Built $($built.FullName) ($([math]::Round($built.Length / 1MB)) MB)"
  return $built.FullName
}

function Start-DetachedInstall([string]$InstallerPath) {
  $command = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" -Phase install -Installer `"$InstallerPath`" -DelaySeconds $DelaySeconds"
  $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine      = $command
    CurrentDirectory = $env:TEMP
  }
  if ($result.ReturnValue -ne 0) { throw "Could not start the detached installer (Win32_Process.Create returned $($result.ReturnValue))." }
  Write-Log "Detached install started (PID $($result.ProcessId)). In $DelaySeconds s the app closes, installs, and reopens. Log: $LogPath"
}

function Invoke-Install([string]$InstallerPath) {
  if (-not (Test-Path $InstallerPath)) { throw "Installer not found: $InstallerPath" }
  Write-Log "Install phase: waiting $DelaySeconds s before closing the app."
  Start-Sleep -Seconds $DelaySeconds

  $running = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $AppExe })
  if ($running.Count -gt 0) {
    Write-Log "Closing $($running.Count) app process(es) running from $AppExe"
    foreach ($proc in Get-Process -Id $running.ProcessId -ErrorAction SilentlyContinue) {
      if ($proc.MainWindowHandle -ne 0) { [void]$proc.CloseMainWindow() }
    }
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline -and (Get-Process -Id $running.ProcessId -ErrorAction SilentlyContinue)) {
      Start-Sleep -Milliseconds 500
    }
    $left = @(Get-Process -Id $running.ProcessId -ErrorAction SilentlyContinue)
    if ($left.Count -gt 0) {
      Write-Log "Force-stopping $($left.Count) process(es) that did not exit."
      $left | Stop-Process -Force
    }
  }

  Write-Log "Running $InstallerPath /S"
  $setup = Start-Process -FilePath $InstallerPath -ArgumentList "/S" -Wait -PassThru
  if ($setup.ExitCode -ne 0) { throw "Installer exited with code $($setup.ExitCode)." }
  if (-not (Test-Path $AppExe)) { throw "Installer finished but $AppExe does not exist." }
  $version = (Get-Item $AppExe).VersionInfo.ProductVersion
  Write-Log "Installed $AppExe (version $version). Relaunching."
  Start-Process -FilePath $AppExe
  Write-Log "DONE"
}

try {
  switch ($Phase) {
    "build" { Invoke-Build }
    "install" {
      if (-not $Installer) { throw "-Phase install needs -Installer <path>." }
      Invoke-Install $Installer
    }
    "all" {
      Set-Content -Path $LogPath -Value "" -Encoding utf8
      $built = Invoke-Build
      Start-DetachedInstall $built
    }
  }
} catch {
  Write-Log "FAILED: $($_.Exception.Message)"
  exit 1
}

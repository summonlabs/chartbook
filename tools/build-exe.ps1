# Builds Chartbook.exe (local fork) in the repo root from launch\Chartbook.cs, with
# icons\chartbook.ico, using the C# compiler that ships with Windows (.NET Framework 4).
# Run by hand:  powershell -NoProfile -File tools\build-exe.ps1
# The git post-commit hook (.git\hooks\post-commit) runs it after every commit.
$ErrorActionPreference = 'Stop'
$env:LIB = $null      # a stale LIB entry only makes csc warn
$root = Split-Path -Parent $PSScriptRoot
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
$out = Join-Path $root 'Chartbook.exe'
$tmp = Join-Path $root 'Chartbook.exe.new'
& $csc /nologo /target:winexe /optimize+ "/out:$tmp" "/win32icon:$(Join-Path $root 'icons\chartbook.ico')" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Core.dll (Join-Path $root 'launch\Chartbook.cs')
if ($LASTEXITCODE -ne 0) { if (Test-Path $tmp) { Remove-Item $tmp }; throw "csc failed ($LASTEXITCODE)" }
# Chartbook.exe runs as long as its window is open: a running exe cannot be overwritten, but it can be renamed
$old = "$out.old"
if (Test-Path $old) { Remove-Item -Force $old -ErrorAction SilentlyContinue }
if (Test-Path $out) {
    if (Test-Path $old) { $old = "$out.$([DateTime]::Now.Ticks).old" }
    Move-Item $out $old
}
Move-Item $tmp $out
Get-ChildItem "$out*.old" | Remove-Item -Force -ErrorAction SilentlyContinue
Write-Output "Built $out"

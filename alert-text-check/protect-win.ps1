# Windows: the test programs may only reach this machine itself, agents and credentials answer from stand-ins; proven before the first start.
$ErrorActionPreference='Stop'
$d="$env:RUNNER_TEMP\check";$out="$env:RUNNER_TEMP\results";Set-Location $d
foreach($x in 'agents-bin','h','old','out'){[void][IO.Directory]::CreateDirectory("$d\$x")}
$real="$env:RUNNER_TEMP\real\node_modules"
Get-ChildItem $real -Recurse -Filter *.exe|?{$_.FullName -match 'claude-code-win32-x64\\claude\.exe$|\\codex[^\\]*\\.*\\codex[\w-]*\.exe$|codex-win32-x64'}|%{"$($_.Name) $($_.Length)"|Add-Content "$out\builds";Copy-Item $_.FullName "$d\agents-bin\$($_.Name)" -Force}
if(!(Test-Path agents-bin\claude.exe) -or !(Test-Path agents-bin\codex.exe)){Get-ChildItem $real -Recurse -Filter *.exe|%{$_.FullName.Replace($real,'')}|Add-Content "$out\builds";throw 'real programs not found'}
$env:CHECKOUT_NEW=$env:GITHUB_WORKSPACE;$env:CHECKOUT_OLD="$env:RUNNER_TEMP\old";$env:OUT_DIR=$out
node prep.cjs new $env:CHECKOUT_NEW;node prep.cjs old $env:CHECKOUT_OLD
$env:QA_OUTSIDE=$env:USERPROFILE;[void][IO.Directory]::CreateDirectory("$env:USERPROFILE\AppData\Local\agy\bin");Copy-Item C:\Windows\System32\whoami.exe "$env:USERPROFILE\AppData\Local\agy\bin\agy.exe"
$ip=[Net.Dns]::GetHostAddresses('github.com')[0].ToString()
$probe="const s=require('net').connect(443,'$ip');s.on('connect',()=>{console.log('CONNECTED');process.exit()});s.on('error',e=>{console.log(e.code);process.exit()});setTimeout(()=>{console.log('TIMEOUT');process.exit()},5000)"
$before=node -e $probe
$own=Get-Process|?{$_.Path -and $_.Path -notmatch 'hostedtoolcache|\\PowerShell\\|\\Git\\|WindowsPowerShell|electron|_temp|conhost'}|%{$_.Path}|Sort-Object -Unique
$own+=Get-ChildItem C:\actions-runner,D:\a\..\actions-runner,C:\runners -ErrorAction SilentlyContinue -Recurse -Depth 5 -Include node.exe,Runner.*.exe|%{$_.FullName}
$i=0;foreach($p in ($own|Sort-Object -Unique)){New-NetFirewallRule -DisplayName "qa-allow-$i" -Direction Outbound -Action Allow -Program $p|Out-Null;$i++}
New-NetFirewallRule -DisplayName 'qa-allow-svchost' -Direction Outbound -Action Allow -Program C:\Windows\System32\svchost.exe|Out-Null
Get-NetFirewallRule -Direction Outbound -Action Allow -Enabled True|?{$_.DisplayName -notlike 'qa-allow-*'}|Disable-NetFirewallRule
Set-NetFirewallProfile -All -Enabled True -DefaultOutboundAction Block
$rc=0
try{
 $after=node -e $probe;$env:ELECTRON_RUN_AS_NODE='1';$el=& "$env:CHECKOUT_NEW\node_modules\electron\dist\electron.exe" -e $probe|Out-String;Remove-Item Env:ELECTRON_RUN_AS_NODE
 "outside before: $before; for the test programs now: node $after, app $($el.Trim()); $i programs of the machine itself allowed"|Tee-Object -Append "$out\firewall"
 if($before -ne 'CONNECTED' -or $after -eq 'CONNECTED' -or $el -match 'CONNECTED' -or !$el.Trim()){throw 'outside not blocked'}
 foreach($b in 'old','new'){node preflight-win.mjs $b 2>&1|Tee-Object -Append "$out\iso.log";if($LASTEXITCODE -ne 0){throw "isolation not proven for $b"}}
 $w=Start-Process pwsh -ArgumentList '-NoProfile','-File',"$d\netwatch.ps1","$out\netwatch",'80' -WindowStyle Hidden -PassThru
 foreach($c in $env:WINCASES.Split(' ')){
  if([DateTimeOffset]::UtcNow.ToUnixTimeSeconds()-[long]$env:STARTED -gt 3900){"SKIPPED $c"|Tee-Object -Append "$out\skipped";continue}
  $p=@();$n=0;foreach($b in 'old','new'){$p+=Start-Process node -ArgumentList 'run-win.mjs',$b,$c,$n -NoNewWindow -PassThru -RedirectStandardOutput "$out\$b-$c.log" -RedirectStandardError "$out\$b-$c.err";$n++}
  $p|Wait-Process -Timeout 1700 -ErrorAction SilentlyContinue;foreach($x in $p){if(!$x.HasExited){taskkill /T /F /PID $x.Id|Out-Null}}
  foreach($b in 'old','new'){"$b $c";Select-String -Path "$out\$b-$c.log" -Pattern '"RESULT"|driverError|stepFailed'|%{$_.Line.Substring(0,[Math]::Min(400,$_.Line.Length))}}}
 New-Item "$d\netwatch.stop"|Out-Null;Start-Sleep 5
}catch{"STOPPED: $_"|Tee-Object -Append "$out\firewall";$rc=1}
finally{Set-NetFirewallProfile -All -DefaultOutboundAction Allow}
exit $rc

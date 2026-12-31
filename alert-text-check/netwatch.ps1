# every 2 s: any connection of a process started from this test folder that is not to this machine. Reads only.
param($out,$minutes=80)
$me=$PSScriptRoot.ToLower();$end=(Get-Date).AddMinutes($minutes);$n=0;$seen=@{};$names=@{}
while((Get-Date) -lt $end -and !(Test-Path "$PSScriptRoot\netwatch.stop")){
 $mine=@{};Get-CimInstance Win32_Process -Property ProcessId,Name,CommandLine,ExecutablePath|?{("$($_.CommandLine) $($_.ExecutablePath)").ToLower().Contains($me) -and $_.Name -notmatch '^(pwsh|powershell)'}|%{$mine[[int]$_.ProcessId]=$_.Name;$names[$_.Name]=1}
 if($mine.Count){$n++;Get-NetTCPConnection -ea 0|?{$mine.ContainsKey([int]$_.OwningProcess) -and $_.RemoteAddress -notmatch '^(127\.|::1$|0\.0\.0\.0$|::$)'}|%{$k="$($mine[[int]$_.OwningProcess]) $($_.RemoteAddress):$($_.RemotePort) $($_.State)";if(!$seen[$k]){$seen[$k]=1;Add-Content $out "OUTSIDE $k"}}}
 Set-Content "$out.sum" "samples with my programs running: $n; programs seen: $(($names.Keys|sort) -join ', '); connections to other machines: $($seen.Count)"
 Start-Sleep 2}

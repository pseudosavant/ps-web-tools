# Optional benchmark sampler. Report totals for the synthetic browser only.
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+(,\d+)*$')][string]$ProcessIds,
    [Parameter(Mandatory)][ValidateRange(2, 60)][int]$Samples,
    [ValidateRange(1, 120)][int]$Interval = 2
)
$ErrorActionPreference = 'Stop'
$selected = $ProcessIds.Split(',') -as [int[]]
$data = Get-Counter '\GPU Engine(*)\Utilization Percentage' -SampleInterval $Interval -MaxSamples $Samples |
    ForEach-Object {
        $engines = @{}
        foreach ($item in $_.CounterSamples) {
            if ($item.InstanceName -notmatch '^pid_(\d+)_.+_engtype_(.+)$') { continue }
            if ([int]$Matches[1] -notin $selected) { continue }
            $engine = $Matches[2]
            $engines[$engine] += $item.CookedValue
        }
        $memory = Get-Process -Id $selected -ErrorAction SilentlyContinue |
            Measure-Object -Property PrivateMemorySize64 -Sum
        [pscustomobject]@{ privateMB = $memory.Sum / 1MB; engines = $engines }
    }
$result = [ordered]@{
    samples = $data.Count
    privateMB = [math]::Round(($data.privateMB | Measure-Object -Average).Average)
    maxPrivateMB = [math]::Round(($data.privateMB | Measure-Object -Maximum).Maximum)
    gpu = @{}
}
foreach ($name in ($data.engines.Keys | Sort-Object -Unique)) {
    $average = ($data | ForEach-Object { [double]$_.engines[$name] } | Measure-Object -Average).Average
    if ($average -ge 0.005) { $result.gpu[$name] = [math]::Round($average, 2) }
}
$result | ConvertTo-Json -Depth 3 -Compress

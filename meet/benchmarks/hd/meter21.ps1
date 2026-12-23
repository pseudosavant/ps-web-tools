# This optional helper reads two cumulative counters for processor package 0.
# It emits no identifiers or paths. No settings or power policies are changed.
$ErrorActionPreference = 'Stop'
$energy = [System.Diagnostics.PerformanceCounter]::new('Energy Meter', 'Energy', 'rapl_package0_pkg', $true)
$time = [System.Diagnostics.PerformanceCounter]::new('Energy Meter', 'Time', 'rapl_package0_pkg', $true)
try {
    $baseEnergy = $energy.RawValue
    $baseTime = $time.RawValue
    [Console]::WriteLine('ready')
    while ([Console]::ReadLine() -eq 'sample') {
        $pWh = $energy.RawValue - $baseEnergy
        $ms = $time.RawValue - $baseTime
        [Console]::WriteLine("$ms $pWh")
    }
} finally {
    $energy.Dispose()
    $time.Dispose()
}

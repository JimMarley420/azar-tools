param(
    [Parameter(Mandatory)][string]$Directory,
    [Parameter(Mandatory)][int]$Machine
)
$ErrorActionPreference = 'Stop'

foreach ($Name in 'AzarRemote.exe', 'coreclr.dll', 'hostfxr.dll', 'hostpolicy.dll',
    'clrjit.dll', 'wpfgfx_cor3.dll', 'PresentationNative_cor3.dll',
    'PenImc_cor3.dll', 'vcruntime140_cor3.dll') {
    $Path = Join-Path $Directory $Name
    $Reader = [IO.BinaryReader]::new([IO.File]::OpenRead($Path))
    try {
        if ($Reader.ReadUInt16() -ne 0x5a4d) { throw "Missing DOS header: $Path" }
        $Reader.BaseStream.Position = 0x3c
        $Offset = $Reader.ReadUInt32()
        if ($Offset -lt 0x40 -or $Offset -gt $Reader.BaseStream.Length - 6) { throw "Invalid PE header offset: $Path" }
        $Reader.BaseStream.Position = $Offset
        if ($Reader.ReadUInt32() -ne 0x4550 -or $Reader.ReadUInt16() -ne $Machine) {
            throw ('Incorrect PE machine in {0}; expected 0x{1:X4}' -f $Path, $Machine)
        }
    } finally { $Reader.Dispose() }
}

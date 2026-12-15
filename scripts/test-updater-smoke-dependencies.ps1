# Check the real dependency selection without installing packages or starting an updater.
$ErrorActionPreference = 'Stop'
$runner = Join-Path $PSScriptRoot 'verify-installed-updater-smoke.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($runner, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
foreach ($definition in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
    if ($definition.Name -in @('Initialize-BuildDependencies', 'Remove-BuildWorktree', 'Assert-True')) {
        . ([scriptblock]::Create($definition.Extent.Text))
    }
}

$fixture = Join-Path ([IO.Path]::GetTempPath()) ("hammer-msi-deps-" + [guid]::NewGuid())
$repoRoot = Join-Path $fixture 'current'
$tree = Join-Path $fixture 'old'
$BuildTreeLinks = @('node_modules', 'api\node_modules')
$script:useNpm = $true
$script:installs = @()
function npm {
    $script:installs += ,$args
    $script:LASTEXITCODE = 0
}
# Exercise unlinking without calling git worktree remove on the fixture.
function git {
    if ($args -contains 'remove' -and (Test-Path -LiteralPath (Join-Path $tree 'node_modules'))) {
        throw 'Junction still present at worktree removal.'
    }
    $script:LASTEXITCODE = 0
}

try {
    foreach ($dir in $repoRoot, $tree) {
        New-Item -ItemType Directory -Path (Join-Path $dir 'api') -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $dir 'package-lock.json') -Value 'same'
        Set-Content -LiteralPath (Join-Path $dir 'api\package-lock.json') -Value $dir
    }
    New-Item -ItemType Directory -Path (Join-Path $repoRoot 'node_modules') | Out-Null
    Initialize-BuildDependencies $tree
    $link = Get-Item -LiteralPath (Join-Path $tree 'node_modules')
    if ($link.LinkType -ne 'Junction' -or $link.Target -notcontains (Join-Path $repoRoot 'node_modules')) {
        throw 'Matching frontend dependencies were not shared.'
    }
    if ($script:installs.Count -ne 1 -or ($script:installs[0] -join ' ') -ne "--prefix $tree\api ci --no-audit --fund=false") {
        throw 'Only the old API should install its own dependency tree.'
    }
    # A pre-existing link must never be used as the destination of npm ci.
    Set-Content -LiteralPath (Join-Path $tree 'package-lock.json') -Value 'different'
    $failure = $null
    try { Initialize-BuildDependencies $tree } catch { $failure = $_.Exception.Message }
    if ($failure -notlike 'Expected a fresh dependency directory*' -or $script:installs.Count -ne 1) {
        throw 'Unsafe dependency directory accepted.'
    }
    $sentinel = Join-Path $repoRoot 'node_modules\keep.txt'
    Set-Content -LiteralPath $sentinel -Value 'keep'
    Remove-BuildWorktree $tree
    if (!(Test-Path -LiteralPath $sentinel)) { throw 'Removed the original dependencies.' }
    Write-Output 'Updater dependency selection and cleanup passed.'
} finally {
    $junction = Join-Path $tree 'node_modules'
    if ((Get-Item -LiteralPath $junction -ErrorAction SilentlyContinue).LinkType -eq 'Junction') {
        [IO.Directory]::Delete($junction)
    }
    if ((Split-Path -Parent $fixture) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and (Split-Path -Leaf $fixture) -like 'hammer-msi-deps-*') {
        Remove-Item -LiteralPath $fixture -Recurse -Force
    }
}

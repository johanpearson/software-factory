<#
.SYNOPSIS
  Starts the factory worker in WSL2 from Windows.
.DESCRIPTION
  Runs scripts/worker-wsl.sh in the checkout inside WSL. Windows environment variables do not
  reach WSL unless they are listed in WSLENV, so billing overrides on the Windows side do not leak in.
#>
param(
  [string]$Distro = "Ubuntu-22.04",
  # Where the repository is cloned inside WSL (see docs/operations/worker-setup-wsl2.md, step 8).
  [string]$RepoDir = "~/factory/software-factory"
)

wsl -d $Distro --cd $RepoDir -- ./scripts/worker-wsl.sh
exit $LASTEXITCODE

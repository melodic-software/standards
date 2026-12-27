# WinGet exit codes

[`WinGetExitCodes.json`](WinGetExitCodes.json) is the canonical classification table for Windows Package Manager (`winget`) exit codes shared across Windows package automation.

## Delivery

The [sync](../../distribution/README.md) delivers `WinGetExitCodes.json` via the `winget-exit-codes` component in [`sync-manifest.yml`](../../distribution/sync-manifest.yml):

- `melodic-software/dotfiles`: `tools/user-packages/WinGetExitCodes.json`
- `melodic-software/provisioning`: `data/WinGetExitCodes.json`

Edit the table here and let standards sync propagate changes.

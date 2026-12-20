#!/bin/zsh
cd "${0:A:h}"
export BACKUP_KEY_FILE="${BACKUP_KEY_FILE:-$HOME/.factory-backup.key}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
LOCAL=1 node server.mjs --open

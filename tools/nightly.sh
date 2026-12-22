#!/bin/sh
# Run from cron with an external private backup directory.
set -eu
cd "$(dirname "$0")/.."
python3 tools/backup.py "${OKIMA_BACKUP_DIR:?Set OKIMA_BACKUP_DIR}"

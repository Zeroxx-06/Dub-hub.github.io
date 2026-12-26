#!/bin/bash
# VOXBRIDGE web server (production mode — the preview gateway serves port 3000).
# Dev mode (npm run dev) works for editing, but Turbopack dev in this sandbox
# does not hydrate the client; production build does. Rebuild after edits:
#   npm run build && bash scripts/start-web.sh
LOG=/home/z/my-project/voxbridge/storage/next-prod.log
if curl -s -o /dev/null -m 2 http://127.0.0.1:3000; then
  echo "web already running"
  exit 0
fi
cd /home/z/my-project/voxbridge
setsid nohup npx next start > "$LOG" 2>&1 < /dev/null &
echo "web started (pid $!)"

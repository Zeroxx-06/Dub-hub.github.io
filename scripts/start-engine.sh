#!/bin/bash
# VOXBRIDGE engine supervisor: starts uvicorn on loopback if not already running
PIDFILE=/home/z/my-project/voxbridge/storage/engine.pid
LOG=/home/z/my-project/voxbridge/storage/engine.log
if [ -f "$PIDFILE" ] && kill -0 "$(cat $PIDFILE)" 2>/dev/null; then
  echo "engine already running (pid $(cat $PIDFILE))"
  exit 0
fi
cd /home/z/my-project/voxbridge/backend
setsid nohup python3 -m uvicorn engine.main:app --host 127.0.0.1 --port 8765 --log-level warning > "$LOG" 2>&1 < /dev/null &
echo $! > "$PIDFILE"
echo "engine started (pid $!)"

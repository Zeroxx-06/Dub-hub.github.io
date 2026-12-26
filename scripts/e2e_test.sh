#!/bin/bash
# VOXBRIDGE end-to-end smoke test (STAGE 10): real media, real pipeline, real outputs.
set -e
BASE=http://127.0.0.1:3000
CJ=/tmp/vxb_cookies.txt
rm -f "$CJ" /tmp/vxb_sample.mp4

echo "== 1. Generate representative sample video (ffmpeg testsrc + espeak-ng speech) =="
UNIQ=$(date +%s)
espeak-ng -v en-us -s 150 -w /tmp/vxb_speech.wav \
  "Sample run ${UNIQ}. Welcome to Voxbridge. This video tests the full dubbing pipeline. The mountain is very tall. Thank you for listening."
ffmpeg -y -f lavfi -i testsrc2=size=320x240:rate=15 -i /tmp/vxb_speech.wav \
  -c:v libx264 -preset ultrafast -c:a aac -shortest /tmp/vxb_sample.mp4 > /dev/null 2>&1
ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 /tmp/vxb_sample.mp4

echo "== 2. Owner setup (first run) =="
curl -s -c "$CJ" -X POST "$BASE/api/auth/setup" -H 'Content-Type: application/json' \
  -d '{"password":"bridge-owner-2026"}' | head -c 120; echo

echo "== 3. Chunked upload (2 chunks) =="
SIZE=$(stat -c%s /tmp/vxb_sample.mp4)
INIT=$(curl -s -b "$CJ" -X POST "$BASE/api/upload/init" -H 'Content-Type: application/json' \
  -d "{\"name\":\"sample-video.mp4\",\"size\":$SIZE}")
echo "$INIT"
UID_=$(echo "$INIT" | python3 -c "import json,sys; print(json.load(sys.stdin)['uploadId'])")
CS=$(echo "$INIT" | python3 -c "import json,sys; print(json.load(sys.stdin)['chunkSize'])")
split -b $CS -d /tmp/vxb_sample.mp4 /tmp/vxb_part_
i=0
for f in /tmp/vxb_part_*; do
  curl -s -b "$CJ" -X PUT "$BASE/api/upload/chunk?uploadId=$UID_&index=$i" --data-binary "@$f" | head -c 80; echo
  i=$((i+1))
done
rm -f /tmp/vxb_part_*
FIN=$(curl -s -b "$CJ" -X POST "$BASE/api/upload/finish" -H 'Content-Type: application/json' \
  -d "{\"uploadId\":\"$UID_\"}")
echo "$FIN" | head -c 400; echo
MEDIA_PATH=$(echo "$FIN" | python3 -c "import json,sys; print(json.load(sys.stdin)['path'])")
SHA=$(echo "$FIN" | python3 -c "import json,sys; print(json.load(sys.stdin)['sha256'])")

echo "== 5. Create project =="
PROJ=$(curl -s -b "$CJ" -X POST "$BASE/api/engine/projects" -H 'Content-Type: application/json' \
  -d "{\"path\":\"$MEDIA_PATH\",\"title\":\"Sample Dubbing Test\",\"filename\":\"sample-video.mp4\",\"kind\":\"video\",\"sha256\":\"$SHA\",\"target_langs\":[\"ne\"]}")
echo "$PROJ" | head -c 300; echo
PID=$(echo "$PROJ" | python3 -c "import json,sys; print(json.load(sys.stdin)['project']['id'])")

echo "== 4b. Duplicate detection (after project exists) =="
INIT2=$(curl -s -b "$CJ" -X POST "$BASE/api/upload/init" -H 'Content-Type: application/json' \
  -d "{\"name\":\"sample-video-again.mp4\",\"size\":$SIZE}")
UID2=$(echo "$INIT2" | python3 -c "import json,sys; print(json.load(sys.stdin)['uploadId'])")
curl -s -b "$CJ" -X PUT "$BASE/api/upload/chunk?uploadId=$UID2&index=0" --data-binary "@/tmp/vxb_sample.mp4" > /dev/null
curl -s -b "$CJ" -X POST "$BASE/api/upload/finish" -H 'Content-Type: application/json' \
  -d "{\"uploadId\":\"$UID2\"}" | head -c 200; echo

echo "== 6. Unsupported file rejected =="
echo "not really a video" > /tmp/vxb_fake.mp4
INIT3=$(curl -s -b "$CJ" -X POST "$BASE/api/upload/init" -H 'Content-Type: application/json' \
  -d "{\"name\":\"fake.mp4\",\"size\":$(stat -c%s /tmp/vxb_fake.mp4)}")
UID3=$(echo "$INIT3" | python3 -c "import json,sys; print(json.load(sys.stdin)['uploadId'])")
curl -s -b "$CJ" -X PUT "$BASE/api/upload/chunk?uploadId=$UID3&index=0" --data-binary "@/tmp/vxb_fake.mp4" > /dev/null
curl -s -b "$CJ" -X POST "$BASE/api/upload/finish" -H 'Content-Type: application/json' \
  -d "{\"uploadId\":\"$UID3\"}" | head -c 220; echo

echo "== 7. Start pipeline (en -> ne) =="
curl -s -b "$CJ" -X POST "$BASE/api/engine/projects/$PID/start" -H 'Content-Type: application/json' \
  -d '{"src_lang":"en","target_langs":["ne"],"style":"documentary","second_pass":false,"require_review":false,"bg_volume":0.8,"ducking":true,"keep_original_track":true}' | head -c 200; echo

echo "== 8. Poll until finished (max ~12 min) =="
for i in $(seq 1 120); do
  sleep 6
  ST=$(curl -s -b "$CJ" "$BASE/api/engine/projects/$PID" | python3 -c "
import json,sys
d=json.load(sys.stdin)
p=d['project']; s=d['stages']
cur=[x for x in s if x['state']=='running']
fail=[x for x in s if x['state']=='failed']
print(p['status'], '| stage:', (cur[0]['stage'] if cur else (fail[0]['stage'] if fail else 'idle')), '| done:', sum(1 for x in s if x['state']=='done'), '/', len(s))
if fail: print('ERROR:', fail[0]['error'][:300])
")
  echo "[$i] $ST"
  if echo "$ST" | grep -qE "^(done|failed)"; then break; fi
done

echo "== 9. Outputs =="
curl -s -b "$CJ" "$BASE/api/engine/projects/$PID/artifacts" | python3 -c "
import json,sys
for f in json.load(sys.stdin)['files']:
    print(f\"  {f['path']}  {f['size']} bytes\")"
echo "== 10. Segments & translations =="
curl -s -b "$CJ" "$BASE/api/engine/projects/$PID/segments" | python3 -c "
import json,sys
segs=json.load(sys.stdin)['segments']
print('segments:', len(segs))
for s in segs[:4]: print(f\"  #{s['idx']} [{s['start']:.2f}-{s['end']:.2f}] {s['speaker']}: {s['text'][:70]}\")"
curl -s -b "$CJ" "$BASE/api/engine/projects/$PID/translations?lang=ne" | python3 -c "
import json,sys
trs=json.load(sys.stdin)['translations']
print('translations:', len(trs))
for t in trs[:4]: print(f\"  #{t['idx']} ({t['provider']}): {t['text'][:60]}  warnings={t['warnings']}\")"
echo "== 11. Verification report =="
curl -s -b "$CJ" "$BASE/api/engine/projects/$PID/verification" | head -c 700; echo
echo "PROJECT_ID=$PID" > /tmp/vxb_pid
echo "E2E SMOKE TEST DONE"

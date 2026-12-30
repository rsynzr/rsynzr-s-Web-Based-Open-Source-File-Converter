#!/bin/sh
# Converts generated video, audio and subtitle samples into every target. Needs ffmpeg on the host.
set -eu
base=${1:-http://127.0.0.1:8080}
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
q="-loglevel error -nostdin"
ffmpeg $q -f lavfi -i testsrc=s=161x121:d=1 -f lavfi -i sine=d=1 -shortest -c:v mpeg4 -c:a aac "$tmp/v.mp4"
for e in mov mkv avi; do ffmpeg $q -i "$tmp/v.mp4" -c:v mpeg4 "$tmp/v.$e"; done
ffmpeg $q -i "$tmp/v.mp4" -vf scale=160:120 -c:v libvpx -c:a libopus "$tmp/v.webm"
for e in mp3 wav flac ogg m4a aac; do ffmpeg $q -f lavfi -i sine=d=1 "$tmp/a.$e"; done
printf '1\n00:00:00,000 --> 00:00:01,000\nhalo\n' > "$tmp/s.srt"
ffmpeg $q -i "$tmp/s.srt" "$tmp/s.vtt"; ffmpeg $q -i "$tmp/s.srt" "$tmp/s.ass"
fail=0
convert() {
  id=$(curl -s -F "file=@$1" "$base/api/jobs?to=$2" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
  n=0; state=
  while [ -n "$id" ] && [ $n -lt 60 ]; do
    state=$(curl -s "$base/api/jobs/$id")
    case $state in *completed*|*failed*) break;; esac
    n=$((n+1)); sleep 1
  done
  case $state in *completed*) pass=$((pass+1));; *) echo "FAIL $(basename "$1") -> $2 $state"; fail=1;; esac
}
pass=0
for f in "$tmp"/v.*; do for to in mp4 webm mkv mov mp3 wav flac ogg m4a opus; do convert "$f" $to; done; done
for f in "$tmp"/a.*; do for to in mp3 wav flac ogg m4a opus; do convert "$f" $to; done; done
for f in "$tmp"/s.*; do for to in srt vtt ass; do convert "$f" $to; done; done
echo "$pass conversions ok"; exit $fail

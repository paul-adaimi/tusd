#!/usr/bin/env sh
set -e

echo "PORT=$PORT"
echo "B2_BUCKET=$B2_BUCKET"
echo "B2_ENDPOINT=$B2_ENDPOINT"

# B2 answers part uploads with 503 "Service unavailable, please try again
# later" when it's busy. When a part still fails after retrying, tusd answers
# the app's PATCH with 500 and keeps none of that request's bytes, so the
# app's next HEAD sees the old offset and the whole file is sent again (a
# 46 MB book restarted for 12+ minutes on 2026-11-22 while 6 MB frames went
# through). Two settings below:
#
# 1. -s3-concurrent-part-uploads (tusd's default is 10): a 46 MB book is ~8
#    parts, all sent to B2 at once — that burst is what B2 turns away. A
#    one-part frame never hit it. The limit is shared by every upload in
#    progress, not per phone, and an upload holds a slot while it waits for
#    the phone's next part too (s3store's uploadParts), so 2 let two phones
#    on weak signal stall everyone else for up to a minute. 6 keeps bursts
#    well under B2's old 10 while leaving room for 3–4 uploads at once.
# 2. AWS_MAX_ATTEMPTS: tusd's S3 client (aws-sdk-go-v2, built from its
#    default config, so it reads AWS_* env vars) tries each part only 3
#    times. More attempts let a busy moment pass. Note the SDK also keeps a
#    process-wide retry quota (5 tokens per retry, refilled by successes)
#    that no env var changes: once a 503 storm drains it, parts fail on the
#    first 503 with "retry quota exceeded" — another reason not to provoke
#    the storm in the first place.
#
# A Railway variable of the same name overrides each default below.
export AWS_MAX_ATTEMPTS="${AWS_MAX_ATTEMPTS:-10}"
export AWS_RETRY_MODE="${AWS_RETRY_MODE:-standard}"
S3_CONCURRENT_PART_UPLOADS="${S3_CONCURRENT_PART_UPLOADS:-6}"
echo "AWS_MAX_ATTEMPTS=$AWS_MAX_ATTEMPTS AWS_RETRY_MODE=$AWS_RETRY_MODE S3_CONCURRENT_PART_UPLOADS=$S3_CONCURRENT_PART_UPLOADS"

exec tusd \
  -verbose \
  -host=0.0.0.0 \
  -port="${PORT:-8080}" \
  -base-path=/files/ \
  -hooks-dir=/hooks \
  -hooks-enabled-events=pre-create,post-create,post-receive,post-finish,post-terminate \
  -progress-hooks-interval=3s \
  -s3-bucket="$B2_BUCKET" \
  -s3-endpoint="$B2_ENDPOINT" \
  -s3-object-prefix=uploads/ \
  -s3-part-size=6291456 \
  -s3-concurrent-part-uploads="$S3_CONCURRENT_PART_UPLOADS" \
  -behind-proxy

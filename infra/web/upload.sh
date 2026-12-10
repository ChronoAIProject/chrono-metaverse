#!/usr/bin/env bash
# 来源：chrono-cd 技能 2.28 的 scripts/upload.sh（chrono-cd skill 2.28 scripts/upload.sh），原样拷贝，不要在这里改。
#   https://github.com/ChronoAIProject/chrono-cd/blob/c503bad4f5dd5de11515f02cedca5e901df3fbca/skills/chrono-cd/scripts/upload.sh
# 发布工作流（.github/workflows/publish.yml）用它把网站的 dist/assets 传到对象存储 CDN，见 docs/ASSET_CDN.md。
# 更新：从 chrono-cd 仓库取新版本整份替换，并改上面的版本和提交。
# Upload files to an app's object storage add-on through chrono-cd.
#
# It lists the app's files and leaves out those already there, asks chrono-cd for one
# signed upload link per remaining file (100 files a request), PUTs each
# file to Cloud Storage with exactly the headers the answer names, then asks chrono-cd to
# count the app's files again, and prints the public URLs.
#
# A signed link is a password for 15 minutes. It never reaches the terminal, the
# command line of any process, or a file outside a private temporary directory that is
# removed on exit. Runs on the bash 3.2 that macOS ships.
set -euo pipefail
umask 077

readonly MAX_FILES_PER_REQUEST=100
readonly MAX_FILE_BYTES=100000000
readonly IMMUTABLE="public, max-age=31536000, immutable"

# --_put DIR INDEX: one upload, run by xargs. The link stays inside DIR/put/INDEX.cfg,
# which curl reads with -K, so it never appears in a process list.
if [[ "${1:-}" == "--_put" ]]; then
	dir=${2:-}
	i=${3:-}
	[[ -n "$dir" && "$i" =~ ^[0-9]+$ && -f "$dir/put/$i.cfg" ]] || exit 0
	rc=0
	code=$(curl -K "$dir/put/$i.cfg" --silent --fail-with-body \
		--output "$dir/res/$i.body" --write-out '%{http_code}') || rc=$?
	rm -f "$dir/put/$i.cfg"
	printf '%s %s\n' "$rc" "${code:-000}" >"$dir/res/$i.status"
	exit 0
fi

usage() {
	cat <<'EOF'
usage: bash upload.sh --project <project> --app <app> [options] [--] <dir-or-file>...

Uploads files to the app's object storage add-on and prints their public URLs.
A directory is uploaded whole, keeping its layout; a file is uploaded under its own
name. Hidden files and folders (names starting with ".") are skipped; symbolic links
are not followed.

Options:
  --project <name>   the project (required)
  --app <name>       the app with the object storage add-on (required)
  --org <org_id>     act for an organization, or the internal scope (internal:<ns>)
  --prefix <path>    put every file under this folder in the app's storage
  --replace          replace changed files at existing, eligible paths
  --no-immutable     give every file the 5-minute default cache time
  --jobs <n>         uploads at the same time, 1 to 16 (default 6)
  --dry-run          list what would be uploaded; asks for nothing
  -h, --help         this text

Cache times: a file whose name carries a content hash of 8 or more letters and
digits (app.3f9a2c1b.js, index-BdX8kQ2a.css) is sent with
"public, max-age=31536000, immutable"; any other file gets the 5-minute default.
Uploads are create-only by default. Running it again is safe: a file already there with the
same path, size and type is skipped; one whose path exists with other content is
reported and left out, and the rest still go. A name deleted within its cache time
is refused. Use --replace to update changed short-lived files.

Needs nyxid (logged in), curl, jq, base64, and openssl or md5sum or md5.
EOF
}

die() {
	printf 'upload: %s\n' "$*" >&2
	exit 2
}
need() { command -v "$1" >/dev/null 2>&1 || die "$1 is not on PATH; $2"; }

project=""
app=""
org=""
prefix=""
immutable=true
replace=false
jobs=6
dry_run=false
args=()
while (($# > 0)); do
	case "$1" in
	--project | --app | --org | --prefix | --jobs)
		(($# >= 2)) || die "$1 needs a value"
		case "$1" in
		--project) project=$2 ;;
		--app) app=$2 ;;
		--org) org=$2 ;;
		--prefix) prefix=$2 ;;
		--jobs) jobs=$2 ;;
		esac
		shift 2
		;;
	--no-immutable) immutable=false && shift ;;
	--replace) replace=true && shift ;;
	--dry-run) dry_run=true && shift ;;
	-h | --help) usage && exit 0 ;;
	--)
		shift
		args+=("$@")
		break
		;;
	-*) die "unknown option $1 (see --help)" ;;
	*) args+=("$1") && shift ;;
	esac
done

name_re='^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
[[ -n "$project" && -n "$app" ]] || die "--project and --app are required (see --help)"
[[ "$project" =~ $name_re ]] || die "--project must be a DNS label"
[[ "$app" =~ $name_re ]] || die "--app must be a DNS label"
[[ "$org" =~ ^[A-Za-z0-9:_.-]*$ ]] || die "--org has characters an org_id never has"
if ! [[ "$jobs" =~ ^[0-9]{1,2}$ ]] || ((10#$jobs < 1 || 10#$jobs > 16)); then die "--jobs must be 1 to 16"; fi
jobs=$((10#$jobs))
((${#args[@]} > 0)) || die "name at least one directory or file (see --help)"
while [[ "$prefix" == /* ]]; do prefix=${prefix#/}; done
while [[ "$prefix" == */ ]]; do prefix=${prefix%/}; done

# content_type FILE: the type the API accepts for the file's extension, or nothing.
content_type() {
	local ext
	ext=$(printf '%s' "${1##*.}" | tr '[:upper:]' '[:lower:]')
	[[ "$1" == *.* ]] || ext=""
	case "$ext" in
	png) echo image/png ;;
	jpg | jpeg) echo image/jpeg ;;
	gif) echo image/gif ;;
	webp) echo image/webp ;;
	avif) echo image/avif ;;
	ico) echo image/x-icon ;;
	svg) echo image/svg+xml ;;
	woff2) echo font/woff2 ;;
	woff) echo font/woff ;;
	ttf) echo font/ttf ;;
	otf) echo font/otf ;;
	css) echo text/css ;;
	js | mjs | cjs) echo text/javascript ;;
	json | map) echo application/json ;;
	webmanifest) echo application/manifest+json ;;
	txt) echo text/plain ;;
	glb) echo model/gltf-binary ;;
	wasm) echo application/wasm ;;
	pdf) echo application/pdf ;;
	zip) echo application/zip ;;
	bin) echo application/octet-stream ;;
	esac
}

# hashed NAME: true when a part of the name after the first, split at "." and "-",
# is 8 or more letters, digits or "_" with at least one digit and one letter. Bundlers
# name files so (app.3f9a2c1b.js, index-BdX8kQ2a.css); plain words have no digits.
hashed() {
	local stem=${1%.*} part first=true rest
	rest=$stem
	while [[ -n "$rest" ]]; do
		part=${rest%%[.-]*}
		if [[ "$part" == "$rest" ]]; then rest=""; else rest=${rest#*[.-]}; fi
		if $first; then
			first=false
			continue
		fi
		if ((${#part} >= 8)) && [[ "$part" =~ ^[A-Za-z0-9_]+$ && "$part" =~ [0-9] && "$part" =~ [A-Za-z] ]]; then
			return 0
		fi
	done
	return 1
}

# check_path PATH: why the API would refuse this object path, or nothing.
check_path() {
	local p=$1 part rest
	if ((${#p} > 512)); then echo "the path is longer than 512 bytes" && return; fi
	case "$p" in
	*[[:cntrl:]]* | *\\* | *\?* | *\#*) echo 'the path has a control character, "\", "?" or "#"' && return ;;
	esac
	rest=$p
	while :; do
		part=${rest%%/*}
		case "$part" in "" | . | ..) echo 'the path has an empty, "." or ".." part' && return ;; esac
		[[ "$rest" == */* ]] || break
		rest=${rest#*/}
	done
}

# Build the list: local file, object path, type, size, cache control ("" is the default).
f_local=()
f_path=()
f_type=()
f_size=()
f_cc=()
skipped=()
refused=()

add_file() {
	local local_file=$1 rel=$2 path ct size why
	path=$rel
	[[ -z "$prefix" ]] || path="$prefix/$rel"
	why=$(check_path "$path")
	if [[ -n "$why" ]]; then refused+=("$path: $why") && return; fi
	ct=$(content_type "$rel")
	if [[ -z "$ct" ]]; then refused+=("$path: this file type is not allowed") && return; fi
	size=$(($(wc -c <"$local_file")))
	if ((size > MAX_FILE_BYTES)); then refused+=("$path: larger than 100 MB ($size bytes)") && return; fi
	local p
	for p in ${f_path[@]+"${f_path[@]}"}; do
		if [[ "$p" == "$path" ]]; then refused+=("$path: named twice") && return; fi
	done
	f_local+=("$local_file")
	f_path+=("$path")
	f_type+=("$ct")
	f_size+=("$size")
	if $immutable && hashed "${rel##*/}"; then f_cc+=("$IMMUTABLE"); else f_cc+=(""); fi
}

for arg in "${args[@]}"; do
	if [[ -d "$arg" ]]; then
		root=$arg
		while [[ "$root" == */ && "$root" != / ]]; do root=${root%/}; done
		while IFS= read -r -d '' f; do
			rel=${f#"$root"/}
			case "/$rel" in
			*/.*) skipped+=("$rel (hidden)") && continue ;;
			esac
			add_file "$f" "$rel"
		done < <(find "$root" -type f -print0 | LC_ALL=C sort -z)
	elif [[ -f "$arg" ]]; then
		add_file "$arg" "${arg##*/}"
	else
		die "$arg is not a file or a directory"
	fi
done

if ((${#refused[@]} > 0)); then
	printf 'upload: refused before asking for any link:\n' >&2
	printf '  %s\n' "${refused[@]}" >&2
	printf 'Allowed: png jpg jpeg gif webp avif ico svg woff2 woff ttf otf css js mjs cjs json map webmanifest txt glb wasm pdf zip bin; HTML is never allowed.\n' >&2
	exit 1
fi
n=${#f_path[@]}
((n > 0)) || die "no files to upload"

cache_label() { if [[ -n "$1" ]]; then echo "1 year, immutable"; else echo "5 minutes (default)"; fi; }

if $dry_run; then
	total=0
	printf 'Dry run: would upload %d files to %s/%s%s. Nothing is sent.\n' "$n" "$project" "$app" "${org:+ (org_id $org)}"
	for ((i = 0; i < n; i++)); do
		printf '  %s  %s  %s bytes  %s\n' "${f_path[i]}" "${f_type[i]}" "${f_size[i]}" "$(cache_label "${f_cc[i]}")"
		total=$((total + f_size[i]))
	done
	printf 'Total %d bytes in %d requests for links.\n' "$total" $(((n + MAX_FILES_PER_REQUEST - 1) / MAX_FILES_PER_REQUEST))
	for s in ${skipped[@]+"${skipped[@]}"}; do printf '  skipped %s\n' "$s"; done
	exit 0
fi

need nyxid "install it and log in with nyxid login"
need curl "it uploads the files"
need jq "it reads chrono-cd's answers"
need base64 "it encodes the MD5"
if command -v openssl >/dev/null 2>&1; then
	md5_b64() { openssl md5 -binary <"$1" | base64; }
elif command -v md5sum >/dev/null 2>&1 || command -v md5 >/dev/null 2>&1; then
	md5_b64() {
		local hex
		if command -v md5sum >/dev/null 2>&1; then hex=$(md5sum <"$1"); else hex=$(md5 -q <"$1"); fi
		hex=${hex%% *}
		# shellcheck disable=SC2059 # the format is the \xHH bytes built from the digest
		printf "$(printf '%s' "$hex" | sed 's/../\\x&/g')" | base64
	}
else
	die "openssl, md5sum or md5 is needed for the MD5"
fi

self=$(cd "$(dirname "$0")" && pwd)/$(basename "$0")
tmpdir=${TMPDIR:-/tmp}
tmp=$(mktemp -d "${tmpdir%/}/chrono-cd-upload.XXXXXXXX")
chmod 700 "$tmp"
trap 'rm -rf "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$tmp/put" "$tmp/res"

query=""
[[ -z "$org" ]] || query="?org_id=$(jq -rn --arg v "$org" '$v|@uri')"
api="api/v1/projects/$project/apps/$app"

redact_nyxid() {
	LC_ALL=C sed -E \
		-e 's/[?][^[:space:]"]*/?<redacted>/g' \
		-e 's/([Aa][Uu][Tt][Hh][Oo][Rr][Ii][Zz][Aa][Tt][Ii][Oo][Nn]:).*/\1 <redacted>/g' \
		-e 's/([Bb][Ee][Aa][Rr][Ee][Rr])[[:space:]]+[^[:space:]"]+/\1 <redacted>/g' \
		-e 's/(X-Goog-[A-Za-z-]*=)[^&[:space:]]*/\1<redacted>/g'
}

# refusal_of FILE...: one line saying why a request failed, from nyxid's output and
# errors, or nothing when none holds JSON. nyxid reports an HTTP error as its own JSON
# ({"error":"http_error","status":409,...}) with chrono-cd's answer inside, sometimes
# as a string of JSON: the innermost chrono-cd error is found and only its message kept.
# shellcheck disable=SC2016 # a jq program: its $s and $i are jq variables
refusal_prog='
def parsed: if type == "string" then (try fromjson catch .) else . end;
def all: parsed | ., (if type == "object" or type == "array" then .[] | all else empty end);
def line: tostring | explode | map(if . < 32 or . == 127 then 32 else . end) | implode;
(. as $s | ($s | index("{")) as $i | if $i == null then null else ($s[$i:] | try fromjson catch null) end) as $doc
| if $doc == null then empty else
  ([$doc | all | objects | select((.message | type) == "string")]) as $errs
  | ([$errs[] | select(has("error_code") or (.error != null and .error != "http_error"))] | last) as $api
  | ($doc | if type == "object" then (.status // .status_code // null) else null end) as $code
  | if $api != null then
      ($api.message | line) + (if $code != null then " (HTTP \($code))" elif $api.error_code != null then " (\($api.error_code))" else "" end)
    elif ($errs | length) > 0 then ($errs[0].message | line) + (if $code != null then " (HTTP \($code))" else "" end)
    elif $code != null then "HTTP \($code)"
    else empty end
  end'
refusal_of() {
	local f why
	for f in "$@"; do
		[[ -s "$f" ]] || continue
		why=$(jq -R -s -r "$refusal_prog" <"$f" 2>/dev/null) || why=""
		if [[ -n "$why" ]]; then
			printf '%s\n' "$why" | redact_nyxid | cut -c 1-300
			return
		fi
	done
}

# call OUT PATH ARGS...: one nyxid request; the answer, unwrapped, goes to OUT. On a
# refusal it prints one line, the API's message, and returns 1. The raw answer is
# never printed: on success it may hold signed links. nyxid's own errors go to a
# private file, as a refusal's JSON would otherwise reach the terminal raw.
call() {
	local out=$1 path=$2 rc=0 route why
	shift 2
	route=${path%%\?*}
	nyxid proxy request chrono-cd "$path" "$@" --output json >"$out.raw" 2>"$out.err" || rc=$?
	if ((rc == 0)) && jq '.body // .' <"$out.raw" >"$out" 2>/dev/null && [[ -s "$out" ]] &&
		[[ "$(jq -r 'if type == "object" then .error // "" else "" end' <"$out" 2>/dev/null)" == "" ]]; then
		rm -f "$out.raw" "$out.err"
		return 0
	fi
	why=$(refusal_of "$out.raw" "$out.err")
	rm -f "$out" "$out.raw"
	if [[ -n "$why" ]]; then
		printf 'upload: chrono-cd refused %s: %s\n' "$route" "$why" >&2
	elif [[ -s "$out.err" ]]; then
		# Not JSON: nyxid's own words (not logged in, no network). The first lines only.
		printf 'upload: nyxid failed on %s (exit %d): %s\n' "$route" "$rc" \
			"$(tr -d '\000-\010\013-\037\177' <"$out.err" | redact_nyxid | sed -n '1,3p' | tr '\n' ' ' | cut -c 1-300)" >&2
	elif ((rc == 0)); then
		printf 'upload: chrono-cd gave no usable answer to %s\n' "$route" >&2
	else
		printf 'upload: nyxid failed on %s (exit %d) and said nothing\n' "$route" "$rc" >&2
	fi
	rm -f "$out.err"
	return 1
}

call "$tmp/app.json" "$api$query" || exit 1
state=$(jq -r '.addons.object_storage.state // "absent"' <"$tmp/app.json")
base=$(jq -r '.addons.object_storage.base_url // ""' <"$tmp/app.json")
case "$state" in
ready) ;;
absent) die "$project/$app does not declare the object storage add-on" ;;
*) die "$project/$app object storage is $state, not ready; try again when it is" ;;
esac
[[ "$base" == https://*/ ]] || die "the app view has no usable base_url"
if [[ "$(jq -r '.addons.object_storage.suspended // false' <"$tmp/app.json")" == true ]]; then
	die "$project/$app object storage is suspended by the platform team; contact them"
fi

# The link and its headers, as a curl config. jq's own errors are dropped: they could
# quote the link.
# shellcheck disable=SC2016 # a jq program: its $p and $f are jq variables
cfg_prog='
def q: "\"" + (gsub("\\\\"; "\\\\") | gsub("\""; "\\\"") | gsub("\n"; "\\n") | gsub("\r"; "\\r")) + "\"";
[.uploads[]? | select(.path == $p)]
| if length == 1 then .[0] else error("no link") end
| if .method == "PUT" and (.url | type) == "string" and (.url | startswith("https://"))
     and (.headers | type) == "object" then . else error("bad link") end
| "proto = \"=https\"",
  "url = " + (.url | q),
  "upload-file = " + ($f | q),
  (.headers | to_entries[]
   | if (.key | test("^[A-Za-z0-9-]+$")) and (.value | type) == "string"
     then "header = " + ("\(.key): \(.value)" | q) else error("bad header") end)'


# Every file's MD5, once: the request for links needs it, and a listing may carry it.
f_md5=()
for ((i = 0; i < n; i++)); do f_md5+=("$(md5_b64 "${f_local[i]}")"); done

# What the app already holds under the folder all the files share. Files cannot be
# overwritten, and one existing path refuses a whole request for links, so a file that
# is already there is skipped and one that differs is reported, before asking.
list_dir=""
[[ "${f_path[0]}" != */* ]] || list_dir=${f_path[0]%/*}/
for p in "${f_path[@]}"; do
	while [[ -n "$list_dir" && "$p" != "$list_dir"* ]]; do
		list_dir=${list_dir%/}
		if [[ "$list_dir" == */* ]]; then list_dir=${list_dir%/*}/; else list_dir=""; fi
	done
done
listed=true
: >"$tmp/objects.jsonl"
token=""
pages=0
while :; do
	q="limit=1000"
	[[ -z "$list_dir" ]] || q="$q&prefix=$(jq -rn --arg v "$list_dir" '$v|@uri')"
	[[ -z "$token" ]] || q="$q&page_token=$(jq -rn --arg v "$token" '$v|@uri')"
	[[ -z "$org" ]] || q="$q&org_id=$(jq -rn --arg v "$org" '$v|@uri')"
	if ! call "$tmp/page.json" "$api/addons/object_storage/objects?$q"; then
		listed=false
		break
	fi
	jq -c '.objects[]? | select(type == "object" and (.path | type) == "string")' <"$tmp/page.json" >>"$tmp/objects.jsonl"
	token=$(jq -r '.next_page_token // ""' <"$tmp/page.json")
	pages=$((pages + 1))
	[[ -n "$token" ]] || break
	((pages < 10000)) || break
done
rm -f "$tmp/page.json"
if ! $listed; then
	printf 'upload: could not list the files already there; asking for every link\n' >&2
	: >"$tmp/objects.jsonl"
fi

# One verdict per file: new, same (already uploaded), or differs (with what is there).
# Without an MD5 in the listing, the same path, size and type count as the same file.
: >"$tmp/local.tsv"
for ((i = 0; i < n; i++)); do
	printf '%s\t%s\t%s\t%s\t%s\n' "$i" "${f_path[i]}" "${f_size[i]}" "${f_type[i]}" "${f_md5[i]}" >>"$tmp/local.tsv"
done
# shellcheck disable=SC2016 # a jq program: its $ex and $m are jq variables
jq -n -R -r --argjson replace "$replace" --slurpfile ex "$tmp/objects.jsonl" '
	($ex | map({key: .path, value: .}) | from_entries) as $m
	| inputs | select(length > 0) | split("\t") | . as [$i, $p, $s, $t, $h]
	| $m[$p] as $o
	| if $o == null then "\($i)\tnew\t-"
	  elif $replace and ($o.md5 // "") == "" and $o.size == ($s | tonumber) then "\($i)\tunknown\t-"
	  elif $replace and $o.md5 == $h then "\($i)\tsame\t-"
	  elif $o.size == ($s | tonumber) and $o.content_type == $t
	       and ((($o.md5 // "") | length) == 0 or $o.md5 == $h) then "\($i)\tsame\t-"
	  else "\($i)\tdiffers\tthere \($o.size) bytes \($o.content_type), here \($s) bytes \($t)"
	  end' <"$tmp/local.tsv" >"$tmp/verdicts.tsv"

status=()
note=()
for ((i = 0; i < n; i++)); do
	status+=("pending")
	note+=("")
done
to_sign=()
replacing=()
while IFS=$'\t' read -r i verdict what; do
	replacing[i]=false
	case "$verdict" in
	same) status[i]=there ;;
	unknown)
		status[i]=failed
		note[i]="stored checksum unavailable for an equal-size file"
		;;
	differs)
		if $replace; then
			replacing[i]=true
			to_sign+=("$i")
			continue
		fi
		status[i]=failed
		note[i]="exists with different content ($what); files cannot be overwritten: rename it (e.g. add a content hash) or delete it and retry after its cache time"
		;;
	*) to_sign+=("$i") ;;
	esac
done <"$tmp/verdicts.tsv"
rm -f "$tmp/objects.jsonl" "$tmp/local.tsv" "$tmp/verdicts.tsv"
n_sign=${#to_sign[@]}
signed=false
stopped=false
completion_failed=false

complete() {
	if call "$tmp/count.json" "$api/addons/object_storage/uploads/complete$query" --method POST "$@"; then
		printf 'The app now holds %s files, %s bytes.\n' "$(jq -r '.objects // "?"' <"$tmp/count.json")" "$(jq -r '.bytes // "?"' <"$tmp/count.json")"
		return 0
	fi
	printf 'upload: completion failed\n' >&2
	return 1
}

for ((start = 0; start < n_sign; start += MAX_FILES_PER_REQUEST)); do
	end=$((start + MAX_FILES_PER_REQUEST))
	((end <= n_sign)) || end=$n_sign
	batch=("${to_sign[@]:start:end-start}")
	: >"$tmp/files.tsv"
	for i in "${batch[@]}"; do
		printf '%s\t%s\t%s\t%s\t%s\t%s\n' "${f_path[i]}" "${f_size[i]}" "${f_type[i]}" "${f_md5[i]}" "${f_cc[i]}" "${replacing[i]}" >>"$tmp/files.tsv"
	done
	body=$(jq -R -s -c 'split("\n") | map(select(length > 0) | split("\t")
		| {path: .[0], size: (.[1] | tonumber), content_type: .[2], md5: .[3]}
		  + (if .[4] != "" then {cache_control: .[4]} else {} end)
		  + (if .[5] == "true" then {replace:true} else {} end)) | {files: .}' <"$tmp/files.tsv")
	printf 'Asking for %d upload links (files %d-%d of %d to upload)\n' $((end - start)) $((start + 1)) "$end" "$n_sign"
	if ! call "$tmp/links.json" "$api/addons/object_storage/uploads$query" --method POST --data "$body"; then
		for i in "${batch[@]}"; do status[i]=failed && note[i]="not uploaded: the request for links was refused (see above)"; done
		stopped=true
		break
	fi
	signed=true
	todo=()
	for i in "${batch[@]}"; do
		if jq -r --arg p "${f_path[i]}" --arg f "${f_local[i]}" "$cfg_prog" <"$tmp/links.json" >"$tmp/put/$i.cfg" 2>/dev/null; then
			todo+=("$i")
		else
			rm -f "$tmp/put/$i.cfg"
			status[i]=failed
			note[i]="chrono-cd's answer has no usable link for it"
		fi
	done
	rm -f "$tmp/links.json"
	if ((${#todo[@]} > 0)); then
		printf '%s\0' "${todo[@]}" | xargs -0 -n 1 -P "$jobs" bash "$self" --_put "$tmp"
	fi
	: >"$tmp/replaced.txt"
	for i in ${todo[@]+"${todo[@]}"}; do
		rc=1
		code=000
		[[ ! -f "$tmp/res/$i.status" ]] || read -r rc code <"$tmp/res/$i.status"
		if [[ "$rc" == 0 ]]; then
			status[i]=uploaded
			if "${replacing[i]}"; then
				printf 'replaced %s\n' "${f_path[i]}"
				printf '%s\n' "${f_path[i]}" >>"$tmp/replaced.txt"
			fi
		else
			status[i]=failed
			if [[ "$code" != 000 ]]; then
				# Cloud Storage answers XML; only its <Code> is shown, never the body,
				# which may echo the signed request.
				gcs=$(sed -n 's/.*<Code>\([A-Za-z]*\)<\/Code>.*/\1/p' "$tmp/res/$i.body" 2>/dev/null | head -n 1)
				note[i]="HTTP $code${gcs:+ ($gcs)}"
			else
				note[i]="network error (curl exit $rc)"
			fi
		fi
		rm -f "$tmp/res/$i.body" "$tmp/res/$i.status"
	done
	if $replace && [[ -s "$tmp/replaced.txt" ]]; then
		body=$(jq -R -s -c '{replaced: (split("\n") | map(select(length > 0)))}' <"$tmp/replaced.txt")
		if ! complete --data "$body"; then
			completion_failed=true
			break
		fi
		signed=false
	fi
done

if $signed && ! $completion_failed; then
	complete || { printf 'upload: the platform counts again within 30 minutes\n' >&2; }
fi

uploaded=0
failed=0
not_tried=0
: >"$tmp/done.txt"
for ((i = 0; i < n; i++)); do
	case "${status[i]}" in
	uploaded)
		uploaded=$((uploaded + 1))
		printf '%s\n' "${f_path[i]}" >>"$tmp/done.txt"
		;;
	there)
		skipped+=("${f_path[i]} (already uploaded)")
		printf '%s\n' "${f_path[i]}" >>"$tmp/done.txt"
		;;
	failed)
		failed=$((failed + 1))
		printf 'FAILED %s: %s\n' "${f_path[i]}" "${note[i]}" >&2
		;;
	*) not_tried=$((not_tried + 1)) ;;
	esac
done

if [[ -s "$tmp/done.txt" ]]; then
	echo "Public URLs:"
	jq -R -r --arg base "$base" '$base + (split("/") | map(@uri) | join("/"))' <"$tmp/done.txt"
fi
for s in ${skipped[@]+"${skipped[@]}"}; do printf 'skipped %s\n' "$s"; done
printf 'Summary: %d uploaded, %d skipped, %d failed' "$uploaded" "${#skipped[@]}" "$failed"
if $stopped && ((not_tried > 0)); then printf ', %d not tried' "$not_tried"; fi
printf '\n'
((failed == 0 && not_tried == 0)) && ! $completion_failed || exit 1

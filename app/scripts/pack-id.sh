# The pack id rule for shell scripts, sourced (place-pack.sh). The same rule as the app's `valid_pack_id`
# (src-tauri/src/workspace/fs.rs) and every other copy, checked by one table (pack_id_cases.json): 1 to 64 characters
# of [A-Za-z0-9._-], starting with a letter or digit, never `.` or `..`.
valid_pack_id() {
  local LC_ALL=C
  [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] && [ "$1" != "." ] && [ "$1" != ".." ]
}

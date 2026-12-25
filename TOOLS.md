# Tools and their options

Every tool with the options that go beyond its basic use. The basic use is in the [README](README.md#tools), and the client shows the full list with the types. Options that only show a result change nothing: `dry_run`, `list`, `info`.

## Files

| Tool | Options |
|---|---|
| `mizan_list` | `depth` lists subfolders too · `details` adds size and date · `sort` by name, size or newest · `pattern` such as `*.md` · `type` file or folder · `respect_gitignore` |
| `mizan_read` | `paths` reads up to 20 files · `tail` the last lines · `find` with `context` only the places with a text · `numbers` adds line numbers · `encoding` base64, hex, latin1, utf16le · `info` only size, lines, date and hash |
| `mizan_write` | `append` · `insert_line` puts the text before a line · `encoding` base64 for binary files · `executable` · `skip_existing` · `dry_run` |
| `mizan_edit` | `regex` with `$1` in the new text · `ignore_space` ignores different indentation · `occurrence` picks one of several matches · `place` before or after the match · `start_line` and `end_line` replace lines · `show` returns the changed places |
| `mizan_mkdir` | `paths` · `unique` adds a random ending · `like` copies the subfolders of another folder · `gitkeep` · `must_be_new` · `dry_run` |
| `mizan_move` | `moves` several at once, all or nothing · `copy` · `mkdirp` · `overwrite` puts the old file into the trash · `rename_existing` finds a free name · `dry_run` |
| `mizan_transfer_file` | `pattern` copies all matches · `newest` only the latest one · `source_hash` expects this content · `rename_existing` · `skip_same` · `dry_run` |
| `mizan_glob` | `exclude` · `sort` · `details` · `count` totals by type · `larger_than` bytes · `newer_than_hours` |
| `mizan_search` | `glob` only in these files · `exclude` · `context` lines around a match · `files_only` · `count` per file · `whole_word` |

## Taking changes back

| Tool | Options |
|---|---|
| `mizan_trash` | `paths` · `pattern` · `older_than_days` · `if_hash` only this version · `note` · `dry_run` |
| `mizan_trash_list` | `query` · `type` · `since` · `sort` · `sizes` · `peek` shows the start of an entry |
| `mizan_restore` | `ids` · `path` finds an entry by its old path · `latest` · `to` another place · `overwrite` · `dry_run` |
| `mizan_empty_trash` | `ids` · `query` · `older_than_days` · `keep_last` · `list` · `all_roots` |
| `mizan_undo` | `steps` · `path` only changes of this file · `since` · `redo` · `list` · `dry_run` |
| `mizan_workspace_backup` | `exclude` · `note` · `action: files` lists what a backup holds · `action: read` one file of it · `action: diff` what changed since · `action: pin` keeps it when newer ones need room |
| `mizan_workspace_restore` | `paths` · `exclude` · `to` another folder · `keep_newer` leaves files alone that changed later · `trash_extra` removes files that the backup does not know · `list` |

## Programs

| Tool | Options |
|---|---|
| `mizan_shell` | `command` one text or an array of up to 16, instead of `argv` · `stdin` · `env` for this command only · `grep` only lines with a text · `keep` start or end of long output · `merge_stderr` in the order it came · `save_output` all of it to a file |
| `mizan_jobs` | `wait_seconds` · `until` a text appears · `new_only` skips what was seen · `grep` · `action: signal` with `signal` · `action: clear` |
| `mizan_add_var` | `vars` several at once · `append` · `from_file` · `random` a value nobody sees · `ttl_seconds` · `note` |
| `mizan_list_vars` | `query` · `details` · `hash` compares values without showing them · `check` which names are missing · `format` as an `.env` template · `sort` |
| `mizan_delete_var` | `names` · `pattern` · `all` · `older_than_minutes` · `must_exist` · `dry_run` |

## Web

| Tool | Options |
|---|---|
| `mizan_fetch` | `find` only the places with a text · `section` below a heading · `headings` the outline · `pick` a value of JSON such as `items[0].name` · `language` · `if_hash` answers "unchanged" |
| `mizan_fetch_html` | `select` by tag, `.class` or `#id` · `list` of links, images, meta, forms or scripts · `bare` drops attributes · `strip_comments` · `minify` · `if_hash` |
| `mizan_image_search` | `license` · `min_width` · `category` · `exclude` · `sort` newest first · `credit` a ready attribution line |

## User, notes, session

| Tool | Options |
|---|---|
| `mizan_ask` | `yes_no` · `min_choices` · `max_choices` · `default` · `skippable` · `ttl_minutes` |
| `mizan_user_input` | `default` · `placeholder` · `help` · `min` and `max` · `pattern` · `to_vars` stores answers as variables, never secret ones · `submit_label` |
| `mizan_share` | `paths` · `max_downloads` · `inline` shows text and images in the browser · `note` · `action: extend` · `action: revoke_all` |
| `mizan_memory` | `action: update` · `tags` · `pin` · `expires_days` · `since` · `action: export` to a file |
| `mizan_schedule` | `every_seconds` with `times` · `until` stops when a text appears · `save_to` a file · `action: run` now · `note` · `wait_seconds` |
| `mizan_status` | `show` adds `limits`, `usage`, `disk`, `activity`, `health` and `versions` |
| `mizan_audit_export` | `action: tail` · `action: summary` per tool · `action: verify` the hash chain · `tool` · `since` · `errors_only` |
| `mizan_workspace` | `action: rename` · `action: compare` with another one · `action: stats` · `action: recent` · `pattern` for `action: adopt` · `dry_run` |
| `mizan_new_environment` | `carry` · `exclude` · `files` with their text · `from_backup` · `keep_vars` · `reset_temp` · `dry_run` |
| `mizan_stop` | `dry_run` · `keep_vars` · `keep_jobs` · `backup` · `revoke_shares` · `note` · `reset_temp` |

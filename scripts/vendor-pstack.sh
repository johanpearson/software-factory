#!/usr/bin/env bash
# Copy the approved pstack skill subset into .claude/ at a pinned upstream commit.
# Usage: scripts/vendor-pstack.sh <commit-sha>
#
# The skill list below is the approved scope from capabilities/evaluations/pstack.md.
# Changing the SHA or the list is a capability update: review the resulting git diff
# in full before opening the PR.
set -euo pipefail

sha="${1:?usage: vendor-pstack.sh <commit-sha>}"
repo_root="$(git rev-parse --show-toplevel)"
src_prefix="harness/pstack/claude-code"

skills=(
	principle-attack-the-premise principle-boundary-discipline principle-build-the-lever
	principle-encode-lessons-in-structure principle-exhaust-the-design-space
	principle-experience-first principle-explain-the-number principle-fix-root-causes
	principle-foundational-thinking principle-guard-the-context-window
	principle-laziness-protocol principle-make-operations-idempotent
	principle-migrate-callers-then-delete-legacy-apis principle-minimize-reader-load
	principle-model-the-domain principle-never-block-on-the-human
	principle-outcome-oriented-execution principle-prove-it-works
	principle-redesign-from-first-principles principle-separate-before-serializing-shared-state
	principle-sequence-verifiable-units principle-subtract-before-you-add
	principle-test-behavior-not-implementation principle-type-system-discipline
	architect blast-radius correct how in-your-own-words reframe sharpen tdd
	technical-writing typescript-best-practices unslop why
)

# Skills the model may invoke on its own. Upstream ships every skill with
# `disable-model-invocation: true`; for these we drop that one line so the practices in
# CLAUDE.md are applied without the operator having to type /name each session.
# Everything else stays user-invoked. Keep principle-never-block-on-the-human out of this
# list: it conflicts with milestone approvals (evaluation finding F9).
promoted=(
	architect tdd technical-writing unslop typescript-best-practices
	principle-prove-it-works principle-boundary-discipline
)

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

git -C "$work" init -q
git -C "$work" remote add origin https://github.com/cursor/plugins.git
git -C "$work" sparse-checkout set --no-cone "$src_prefix/skills/" "$src_prefix/docs/harness/" "$src_prefix/LICENSE"
git -C "$work" fetch -q --depth 1 origin "$sha"
git -C "$work" checkout -q FETCH_HEAD

src="$work/$src_prefix"
dest_skills="$repo_root/.claude/skills"
mkdir -p "$dest_skills" "$repo_root/.claude/docs/harness" "$repo_root/.claude/vendor/pstack"

for s in "${skills[@]}"; do
	[ -f "$src/skills/$s/SKILL.md" ] || { echo "missing upstream skill: $s" >&2; exit 1; }
	rm -rf "${dest_skills:?}/$s"
	cp -R "$src/skills/$s" "$dest_skills/$s"
done

for s in "${promoted[@]}"; do
	f="$dest_skills/$s/SKILL.md"
	# Fail loudly if upstream changed the flag, so the patch never silently does nothing.
	grep -q '^disable-model-invocation: true' "$f" || { echo "flag not found in promoted skill: $s" >&2; exit 1; }
	sed -i '/^disable-model-invocation: true\r\?$/d' "$f"
done

# Skills link to ../../docs/harness/claude-code.md; keep that path valid.
cp "$src/docs/harness/claude-code.md" "$repo_root/.claude/docs/harness/claude-code.md"
cp "$src/LICENSE" "$repo_root/.claude/vendor/pstack/LICENSE"
printf '%s\n' "$sha" > "$repo_root/.claude/vendor/pstack/COMMIT"

echo "vendored ${#skills[@]} pstack skills at $sha (${#promoted[@]} model-invocable)"

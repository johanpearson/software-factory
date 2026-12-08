# Incubator repository setup

Ideas that have no product repository yet keep their documents in one private GitHub repository, the incubator ([ADR 0007](../decisions/0007-artefacts-in-git.md)). The database stores only references to those documents (`repo`, `path`, `commit_sha`, `content_hash`). This page covers what you do by hand: set up the repository and create two access tokens. Issue: [#15](https://github.com/johanpearson/software-factory/issues/15).

You need about 15 minutes and a GitHub account that owns the repository. Below, `<owner>/<incubator>` stands for your repository, for example `yourname/software-factory-incubator`.

## 1. Add the layout

Clone the repository, then add a README and the `ideas/` folder. Git does not track empty folders, so `ideas/` gets a placeholder file.

```powershell
git clone https://github.com/<owner>/<incubator>.git
cd <incubator>
mkdir ideas
New-Item ideas/.gitkeep -ItemType File
```

Create `README.md` with this content:

```markdown
# Incubator

Documents for ideas that have no product repository yet. Written by the software factory; reviewed by the operator.

Layout: `ideas/<idea-id>/<document>.md`. When an idea becomes a product, its folder moves to the product repository.
```

Then commit and push to the default branch:

```powershell
git add README.md ideas/.gitkeep
git commit -m "Add incubator layout"
git push
```

## 2. Protect the default branch (only on a paid plan)

GitHub enforces rulesets on a private repository only under a paid plan (Team or higher). On a free account you can create the ruleset, but it shows "won't be enforced" and does nothing. Without enforcement, any token with write access can push straight to the default branch.

So the protection here is a convention in code: the worker pushes to a branch and opens a pull request, never to the default branch (issue [#51](https://github.com/johanpearson/software-factory/issues/51)). The worker token is also limited to this one repository. History stays in git, so a bad push can be reverted.

If you are on a paid plan, add the ruleset:

1. Open the repository, then **Settings → Rules → Rulesets → New branch ruleset**.
2. Name it `main-protection`. Set enforcement to **Active**. Target the **default branch**.
3. Turn on **Restrict deletions**, **Block force pushes** and **Require a pull request before merging** (zero required approvals is fine; you are the only reviewer).

Do not add required status checks. This repository has no CI.

## 3. Create two fine-grained tokens

Use two tokens so that the API, which only reads, cannot write. For each:

1. Open **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. **Resource owner:** the account that owns the incubator.
3. **Repository access:** **Only select repositories**, then pick the incubator and nothing else.
4. **Expiration:** 90 days. Put the expiry date in your calendar; an expired token shows up as a 401 from GitHub.
5. Set the permissions in the table, leave everything else at **No access**, and generate.
6. Copy the token once. GitHub never shows it again.

| Token name | Used by | Repository permissions |
|---|---|---|
| `factory-incubator-read` | API (reads documents to show them in approvals) | Contents: **Read-only** |
| `factory-incubator-worker` | Worker (pushes a branch and opens a pull request) | Contents: **Read and write**, Pull requests: **Read and write** |

GitHub adds **Metadata: Read-only** on its own. Leave it.

After a push, the worker opens one pull request per run branch into the repository's default branch, or reuses the one that is open. The approval card links to it. If the token lacks the Pull requests permission, the step still succeeds because the document is already pushed and recorded. The card has no link, and the worker logs `could not open the pull request` with GitHub's reason.

## 4. Store the tokens

Never put a token in the repository, in a prompt, or in a chat. Store them where the secret resolver looks ([06 §3](../phase-0/06-security-model.md)).

**API token.** Add it to `.env` in the Windows checkout (git-ignored), or to the file named by `FACTORY_SECRETS_FILE`:

```text
GITHUB_TOKEN=<the factory-incubator-read token>
```

Also record the repository for the API and worker. These are not secrets:

```text
FACTORY_INCUBATOR_REPO=<owner>/<incubator>
```

**Worker token.** Add two lines to `~/.factory/worker.env` in WSL (mode 600, see [worker setup](worker-setup-wsl2.md#8-enrol-the-worker-and-start-it)):

```text
FACTORY_INCUBATOR_REPO=<owner>/<incubator>
FACTORY_WORKER_GITHUB_TOKEN=<the factory-incubator-worker token>
```

After an `agent_task` step finishes and its declared files exist, the worker commits those files as "Software Factory", pushes the run branch `factory/run-<run id>` and reports the commit SHA and content hash of each file. It refuses to push any other branch, so the default branch is never touched. It turns off git hooks for these commands. If either setting is missing, a step that declares artefacts fails with a message saying so. The token goes only to the `git push` child process; the agent session has ended by then and never sees it.

At startup the worker asks GitHub once whether this token can see the repository and write to it. If GitHub rejects it (expired, revoked, copied wrongly, or too narrow), the worker stops and says which. If GitHub cannot be reached, it warns and carries on.

After the push the worker opens a pull request from the run branch so you can read the diff on GitHub.

### Merging an approved run

A workflow merges a run with a `merge` step placed after the approval step. `opportunity.assess` v3 does: `approved → merge → succeed`. The step is a worker job, because the worker holds the write token and the API's token stays read-only.

The engine tells the worker which commit the approval is bound to. The worker squash-merges the run's pull request only if its head is that commit. If the branch moved after you approved, the step fails and names both commits, and nothing is merged. GitHub is asked to enforce the same check when it merges. A pull request that is already merged counts as success, so a retry is safe. One that was closed unmerged fails the step.

Merge the pull request by hand only for runs that approved on `opportunity.assess` v2, which has no merge step.

Before the worker creates a new run branch it fetches the default branch, and branches from that, so a later workflow can read what an earlier one had merged. Steps of a run that already has a branch do not fetch. The token needs **Pull requests: write** for the merge, which it already has for opening them.

## 5. Check the tokens

Run these in one PowerShell window. The token stays in an environment variable for that window only.

```powershell
# The text in quotes is only the prompt label. Do not put the token there.
# Type or paste the factory-incubator-read token when "read token:" appears, then press Enter.
$env:GH_TOKEN = Read-Host "read token"
gh auth status
```

`gh auth status` must list `GH_TOKEN` as the active credential. If it shows only your keyring login, the variable is not set and the checks below prove nothing: they would run with your own full access.

Read check:

```powershell
gh api repos/<owner>/<incubator>/contents/ideas --jq '.[].name'
```

Expected: `.gitkeep`. A 404 means the token cannot see the repository: check **Repository access**. A 401 means the token is wrong or expired.

Write check. It must fail with 403 ("Resource not accessible by personal access token"):

```powershell
gh api -X PUT repos/<owner>/<incubator>/contents/ideas/should-fail.md -f message=test -f content=dGVzdA==
```

If it succeeds, the token can write. Delete it in GitHub, create a new one with Contents set to **Read-only**, and repeat. A successful write also leaves `ideas/should-fail.md` in the repository; delete it with your normal login.

Do not run the write check with the worker token, because it would create a commit.

Clear the variable when you are done, so later `gh` commands use your own login again:

```powershell
Remove-Item Env:GH_TOKEN
```

If a token ever appears in a command line or on screen, it is in your PowerShell history. Regenerate it in GitHub and clear the history line.

## Done when

- The repository is private and has a README and `ideas/`. (A ruleset needs a paid plan to take effect; see step 2.)
- Both tokens exist, each limited to this one repository.
- The read token works on `ideas/` and fails to write.
- `GITHUB_TOKEN` and `FACTORY_INCUBATOR_REPO` are in `.env`; the worker token is in your password manager.

Rotate by generating a new token, replacing the stored value and deleting the old one in GitHub.

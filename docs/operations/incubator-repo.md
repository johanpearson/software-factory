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

## 2. Protect the default branch (recommended)

The worker opens pull requests; you merge them. Protection stops a leaked token from rewriting history.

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

**Worker token.** Keep it in your password manager for now. Issue [#51](https://github.com/johanpearson/software-factory/issues/51) adds the worker's push and will say where the worker reads this token. The worker launcher accepts only four named settings in `~/.factory/worker.env`, so do not add the token there yet.

## 5. Check the tokens

Run these in PowerShell. The token stays in an environment variable for that window only.

```powershell
$env:GH_TOKEN = Read-Host "read token"   # paste the factory-incubator-read token
gh api repos/<owner>/<incubator>/contents/ideas --jq '.[].name'
```

Expected: `.gitkeep`. A 404 means the token cannot see the repository: check **Repository access**. A 401 means the token is wrong or expired.

Then confirm the read token cannot write. This must fail with 403 or 404:

```powershell
gh api -X PUT repos/<owner>/<incubator>/contents/ideas/should-fail.md -f message=test -f content=dGVzdA==
```

Repeat the first check with the worker token. The write check should now succeed in principle; do not run it, because it creates a commit. Clear the variable when you are done:

```powershell
Remove-Item Env:GH_TOKEN
```

## Done when

- The repository is private and has a README and `ideas/`.
- Both tokens exist, each limited to this one repository.
- The read token works on `ideas/` and fails to write.
- `GITHUB_TOKEN` and `FACTORY_INCUBATOR_REPO` are in `.env`; the worker token is in your password manager.

Rotate by generating a new token, replacing the stored value and deleting the old one in GitHub.

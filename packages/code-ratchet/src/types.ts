// Domain types for values that would otherwise be bare strings, so a commit cannot be passed
// where a path is expected. Values are branded only where they enter: git output and the CLI.

/** A path relative to the repository root, with forward slashes. */
export type RepoPath = string & { readonly __brand: "RepoPath" };

/** A git revision: a commit id or a ref such as `origin/main`. */
export type Revision = string & { readonly __brand: "Revision" };

/** An absolute path to the repository's working tree. */
export type RepoRoot = string & { readonly __brand: "RepoRoot" };

export const asRevision = (value: string) => value as Revision;

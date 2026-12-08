// Constants shared by the tests that run against the fake GitHub.
export const GITHUB_TOKEN = "github_pat_test_token_0123456789abcdef";
export const REPO = "owner/incubator";
export const RUN_BRANCH = "factory/run-0b9a3c1e-6f0e-4c53-9a43-5b0c2d6a1f11";

let counter = 0;
/** A path no other test has used, so tests share one fake repository without clashing. */
export const nextPath = () => `ideas/i${counter++}/opportunity-assessment.md`;

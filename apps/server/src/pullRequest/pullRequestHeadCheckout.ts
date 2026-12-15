import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import {
  PullRequestOperationError,
  type PullRequestDetail,
  type RepositoryIdentity,
} from "@t3tools/contracts";
import { withoutRemoteUrlCredentials } from "@t3tools/shared/cloneUrl";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";

import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,64}$/;

export const findPullRequestRemote = Effect.fn("pullRequestHeadCheckout.findRemote")(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  workspaceRoot: string,
  locator: RepositoryIdentity["locator"],
  operation: string,
) {
  // Identity names can be stale; the identity keeps a remote's URL before or after insteadOf.
  const names = yield* git
    .execute({
      operation: `${operation}.listRemotes`,
      cwd: workspaceRoot,
      args: ["remote"],
    })
    .pipe(Effect.map((result) => result.stdout.split("\n").filter((name) => name.length > 0)));
  const remote = yield* Effect.findFirst(
    [locator.remoteName, ...names.filter((name) => name !== locator.remoteName)],
    (name) =>
      Effect.forEach(
        [
          ["remote", "get-url", "--", name],
          ["config", "--get-all", `remote.${name}.url`],
        ],
        (args) =>
          git
            .execute({
              operation: `${operation}.remoteUrl`,
              cwd: workspaceRoot,
              args,
            })
            .pipe(
              Effect.map(
                (result) =>
                  withoutRemoteUrlCredentials(result.stdout.split("\n")[0]?.trim() ?? "") ===
                  locator.remoteUrl,
              ),
              Effect.orElseSucceed(() => false),
            ),
        { concurrency: "unbounded" },
      ).pipe(Effect.map((matches) => matches.includes(true))),
  ).pipe(Effect.map(Option.getOrUndefined));
  if (remote === undefined) {
    return yield* new PullRequestOperationError({
      operation,
      detail: "This project's checkout no longer has a remote for the pull request's repository.",
    });
  }
  return remote;
});

export const fetchPullRequestCommit = Effect.fn("pullRequestHeadCheckout.fetchCommit")(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  input: {
    readonly workspaceRoot: string;
    readonly remote: string;
    readonly provider: PullRequestDetail["provider"];
    readonly number: number;
    readonly reportedSha: string;
    readonly branch: string;
    readonly operation: string;
  },
) {
  const sha = input.reportedSha.toLowerCase();
  if (!COMMIT_HASH_PATTERN.test(sha)) {
    return yield* new PullRequestOperationError({
      operation: input.operation,
      detail: `The host reported a head for #${input.number} that is not a commit hash.`,
    });
  }
  const fetch = (args: ReadonlyArray<string>) =>
    git.execute({
      operation: `${input.operation}.fetch`,
      cwd: input.workspaceRoot,
      args: ["fetch", "--quiet", "--no-tags", "--", input.remote, ...args],
      timeoutMs: 5 * 60_000,
    });
  // rev-parse prefers same-named branches/tags over short hashes.
  const resolveHead = git.resolveCommit({ cwd: input.workspaceRoot, revision: sha }).pipe(
    Effect.filterOrFail(
      ({ commitSha }) => commitSha.startsWith(sha),
      ({ commitSha }) =>
        new PullRequestOperationError({
          operation: input.operation,
          detail: `${sha} names ${commitSha} here, a branch or tag rather than the commit.`,
        }),
    ),
  );
  const fetchAndResolve = (ref: string) => fetch([ref]).pipe(Effect.andThen(resolveHead));
  const headRef = sourceControlDefinitions.get(input.provider).changeRequestHeadRef?.(input.number);
  const branchRef = `refs/heads/${input.branch}`;
  const checkBranch = git.execute({
    operation: `${input.operation}.checkHeadBranch`,
    cwd: input.workspaceRoot,
    args: ["check-ref-format", branchRef],
  });
  const sources = [
    { source: "local objects", head: resolveHead },
    ...(sha.length === 40 || sha.length === 64
      ? [{ source: "the commit", head: fetchAndResolve(sha) }]
      : []),
    {
      source: `branch ${input.branch}`,
      head: checkBranch.pipe(Effect.andThen(fetchAndResolve(branchRef))),
    },
    ...(headRef === undefined ? [] : [{ source: headRef, head: fetchAndResolve(headRef) }]),
  ];
  const failures: Array<string> = [];
  for (const { source, head } of sources) {
    const result = yield* Effect.result(head);
    if (Result.isSuccess(result)) return result.success;
    failures.push(`${source}: ${result.failure.detail}`);
  }
  return yield* new PullRequestOperationError({
    operation: input.operation,
    detail: `Could not find head ${sha} of #${input.number}. ${failures.join(" ")}`,
  });
});

export const addDetachedPullRequestWorktree = Effect.fn(
  "pullRequestHeadCheckout.addDetachedWorktree",
)(function* (
  git: GitVcsDriver.GitVcsDriver["Service"],
  fileSystem: FileSystem.FileSystem,
  input: {
    readonly workspaceRoot: string;
    readonly worktreesDir: string;
    readonly prefix: string;
    readonly commitSha: string;
    readonly operation: string;
  },
) {
  const directory = yield* fileSystem.makeTempDirectoryScoped({
    directory: input.worktreesDir,
    prefix: input.prefix,
  });
  const path = `${directory}/checkout`;
  yield* git.execute({
    operation: `${input.operation}.addWorktree`,
    cwd: input.workspaceRoot,
    // Scratch checkout for reading the change: repository hooks (installs, LFS) only slow or fail it.
    args: [
      "-c",
      "core.hooksPath=/dev/null",
      "worktree",
      "add",
      "--detach",
      "--quiet",
      path,
      input.commitSha,
    ],
    timeoutMs: 5 * 60_000,
  });
  yield* Effect.addFinalizer(() =>
    git
      .removeWorktree({ cwd: input.workspaceRoot, path, force: true })
      .pipe(Effect.ignore({ log: true })),
  );
  return path;
});

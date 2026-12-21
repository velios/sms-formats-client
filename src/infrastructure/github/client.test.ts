import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

import type { RepoRef } from "@/domain/types";
import { restoreTestGlobals, setTestGlobal } from "@/test-globals";

const octokitMocks = (() => {
  const createReview = mock(() => Promise.resolve({}));
  const getPullRequest = mock();
  const getContent = mock();
  const getBranch = mock();
  const getRepository = mock();
  const compareCommitsWithBasehead = mock();
  const getAuthenticated = mock(() =>
    Promise.resolve({ data: { login: "current-user" } }),
  );
  const paginate = mock<
    (...args: unknown[]) => Promise<
      Array<{
        user?: { login?: string } | null;
        state?: string | null;
      }>
    >
  >(() => Promise.resolve([]));

  const graphql = mock<
    (query: string, variables: Record<string, unknown>) => Promise<unknown>
  >(() => Promise.resolve({ repository: {} }));

  return {
    createReview,
    getContent,
    getBranch,
    getRepository,
    compareCommitsWithBasehead,
    getAuthenticated,
    getPullRequest,
    graphql,
    paginate,
    Octokit: class MockOctokit {
      repos = {
        get: getRepository,
        getContent,
        getBranch,
        compareCommitsWithBasehead,
      };
      pulls = {
        createReview,
        get: getPullRequest,
        listReviews: mock(),
      };

      users = {
        getAuthenticated,
      };

      paginate = paginate;

      graphql = graphql;
    },
  };
})();

mock.module("@octokit/rest", () => ({
  Octokit: octokitMocks.Octokit,
}));

const { indexBanksFromTree } = await import("@/domain/bank-index");
const { resolvePullRequestWorkspaceSnapshot } =
  await import("@/domain/pull-request-workspace");
const {
  approvePullRequest,
  classifyPullRequestResolverError,
  describeGraphqlBlobError,
  fetchBlobsByRef,
  fetchFileContent,
  fetchSourceHead,
  fetchPullRequestFreshness,
  GitHubRateLimitError,
  fetchPullRequestApprovalByCurrentUser,
  getCachedPullRequestApprovalPermission,
  getGitHubAuthChangeVersion,
  refreshPullRequestApprovalPermission,
  resolveCommitAuthorLabel,
  resolvePullRequestWorkspace,
  setCachedPullRequestApprovalPermission,
  setGitHubUserToken,
  subscribeGitHubAuthChange,
  updatePullRequestHead,
} = await import("./client");

describe("indexBanksFromTree", () => {
  it("indexes banks from explicit tree folders", () => {
    const result = indexBanksFromTree([
      { path: "src", sha: "1", type: "tree" },
      { path: "src/TestBank_42", sha: "2", type: "tree" },
      { path: "src/TestBank_42/senders.txt", sha: "3", type: "blob" },
      { path: "src/TestBank_42/formats/a.txt", sha: "4", type: "blob" },
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toEqual({
      displayName: "TestBank",
      folderPath: "src/TestBank_42",
      bankId: "42",
      formatFiles: ["src/TestBank_42/formats/a.txt"],
      hasSenders: true,
    });
  });

  it("indexes banks from blobs when tree entries are missing", () => {
    const result = indexBanksFromTree([
      { path: "src/FallbackBank_7/formats/one.txt", sha: "11", type: "blob" },
      { path: "src/FallbackBank_7/senders.txt", sha: "12", type: "blob" },
      { path: "src/SecondBank/formats/two.txt", sha: "13", type: "blob" },
    ]);

    expect(result).toHaveLength(2);
    expect(result.map((bank) => bank.folderPath).sort()).toEqual([
      "src/FallbackBank_7",
      "src/SecondBank",
    ]);
  });
});

describe("pull request approval permission cache", () => {
  const repo: RepoRef = { owner: "zenmoney", repo: "sms-formats" };

  beforeEach(() => {
    const storage = new Map<string, string>();
    setTestGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    });
    octokitMocks.createReview.mockReset();
    octokitMocks.createReview.mockResolvedValue({});
    octokitMocks.getAuthenticated.mockReset();
    octokitMocks.getAuthenticated.mockResolvedValue({
      data: { login: "current-user" },
    });
    octokitMocks.paginate.mockReset();
    octokitMocks.paginate.mockResolvedValue([]);
    setGitHubUserToken(null);
  });

  afterEach(() => {
    restoreTestGlobals();
    setGitHubUserToken(null);
  });

  it("stores cached approval permission per repository", () => {
    expect(getCachedPullRequestApprovalPermission(repo)).toBe(false);

    setCachedPullRequestApprovalPermission(true, repo);

    expect(getCachedPullRequestApprovalPermission(repo)).toBe(true);
    expect(
      getCachedPullRequestApprovalPermission({
        owner: "zenmoney",
        repo: "other-repo",
      }),
    ).toBe(false);
  });

  it("checks changed permissions immediately when a fresh workspace check is requested", async () => {
    setGitHubUserToken("fixture-token");
    setCachedPullRequestApprovalPermission(true, repo);
    octokitMocks.getRepository
      .mockReset()
      .mockResolvedValue({ data: { permissions: { push: false } } });
    expect(await refreshPullRequestApprovalPermission(repo)).toBe(true);
    expect(octokitMocks.getRepository).not.toHaveBeenCalled();
    expect(
      await refreshPullRequestApprovalPermission(repo, { forceFresh: true }),
    ).toBe(false);
    expect(octokitMocks.getRepository).toHaveBeenCalledTimes(1);
  });

  it("clears cached approval permissions when user token changes", () => {
    setCachedPullRequestApprovalPermission(true, repo);
    expect(getCachedPullRequestApprovalPermission(repo)).toBe(true);

    setGitHubUserToken("ghp_test");

    expect(getCachedPullRequestApprovalPermission(repo)).toBe(false);
  });

  it("notifies subscribers when user token is set or reset", () => {
    const onAuthChange = mock();
    const initialVersion = getGitHubAuthChangeVersion();
    const unsubscribe = subscribeGitHubAuthChange(onAuthChange);

    setGitHubUserToken("ghp_test");
    expect(onAuthChange).toHaveBeenCalledTimes(1);
    expect(getGitHubAuthChangeVersion()).toBe(initialVersion + 1);

    setGitHubUserToken("ghp_test");
    expect(onAuthChange).toHaveBeenCalledTimes(1);
    expect(getGitHubAuthChangeVersion()).toBe(initialVersion + 1);

    setGitHubUserToken(null);
    expect(onAuthChange).toHaveBeenCalledTimes(2);
    expect(getGitHubAuthChangeVersion()).toBe(initialVersion + 2);

    unsubscribe();
  });
});

describe("pull request approvals", () => {
  const repo: RepoRef = { owner: "zenmoney", repo: "sms-formats" };

  beforeEach(() => {
    setGitHubUserToken("ghp_test");
  });

  afterEach(() => {
    setGitHubUserToken(null);
  });

  it("creates approve reviews without an auto-comment body", async () => {
    await approvePullRequest(123, repo);

    expect(octokitMocks.createReview).toHaveBeenCalledWith({
      owner: "zenmoney",
      repo: "sms-formats",
      pull_number: 123,
      event: "APPROVE",
    });
  });

  it("detects an existing approval from the current user", async () => {
    octokitMocks.paginate.mockResolvedValue([
      { user: { login: "reviewer-a" }, state: "APPROVED" },
      { user: { login: "current-user" }, state: "COMMENTED" },
      { user: { login: "current-user" }, state: "APPROVED" },
    ]);

    await expect(
      fetchPullRequestApprovalByCurrentUser(123, repo),
    ).resolves.toBe(true);
  });
});

describe("updatePullRequestHead", () => {
  const repository: RepoRef = { owner: "zenmoney", repo: "sms-formats" };

  beforeEach(() => {
    octokitMocks.getPullRequest.mockReset();
    octokitMocks.getPullRequest.mockResolvedValue({
      data: {
        head: {
          repo: {
            owner: { login: "contributor" },
            name: "sms-formats",
          },
          ref: "fix-bank-format",
          sha: "old-head-sha",
        },
        title: "Fix bank format",
        html_url: "https://github.com/zenmoney/sms-formats/pull/123",
      },
    });
    octokitMocks.graphql.mockReset();
    octokitMocks.graphql.mockResolvedValue({
      createCommitOnBranch: {
        commit: { oid: "new-head-sha" },
      },
    });
  });

  it("commits additions and deletions atomically to an external PR head", async () => {
    await expect(
      updatePullRequestHead(
        "ghp_test",
        123,
        "old-head-sha",
        [
          {
            path: "src/TestBank_1/formats/updated.txt",
            content: "updated\n",
          },
          {
            path: "src/TestBank_1/formats/deleted.txt",
            delete: true,
          },
        ],
        repository,
        "Fix available balance\n\nUse av_balance for the captured value.",
      ),
    ).resolves.toEqual({
      url: "https://github.com/zenmoney/sms-formats/pull/123",
      title: "Fix bank format",
      headSha: "new-head-sha",
    });

    expect(octokitMocks.graphql).toHaveBeenCalledWith(
      expect.stringContaining("createCommitOnBranch"),
      {
        input: {
          branch: {
            repositoryNameWithOwner: "contributor/sms-formats",
            branchName: "fix-bank-format",
          },
          expectedHeadOid: "old-head-sha",
          message: {
            headline: "Fix available balance",
            body: "Use av_balance for the captured value.",
          },
          fileChanges: {
            additions: [
              {
                path: "src/TestBank_1/formats/updated.txt",
                contents: "dXBkYXRlZAo=",
              },
            ],
            deletions: [{ path: "src/TestBank_1/formats/deleted.txt" }],
          },
        },
      },
    );
  });

  it("rejects a head that advanced after preflight without writing", async () => {
    await expect(
      updatePullRequestHead(
        "ghp_test",
        123,
        "validated-earlier-head",
        [],
        repository,
      ),
    ).rejects.toThrow("head changed");
    expect(octokitMocks.graphql).not.toHaveBeenCalled();
  });

  it("uses the PR title when no custom commit message is provided", async () => {
    await updatePullRequestHead(
      "ghp_test",
      123,
      "old-head-sha",
      [{ path: "src/TestBank_1/senders.txt", content: "TEST\n" }],
      repository,
    );

    expect(octokitMocks.graphql).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        input: expect.objectContaining({
          message: { headline: "Fix bank format" },
        }),
      }),
    );
  });
});

describe("resolveCommitAuthorLabel", () => {
  it("prefers associated GitHub login when available", () => {
    expect(
      resolveCommitAuthorLabel({
        author: { login: "zenmoney-ai[bot]" },
        commit: { author: { name: "Zenmoney AI" } },
      }),
    ).toBe("zenmoney-ai[bot]");
  });

  it("falls back to commit author name when GitHub login is missing", () => {
    expect(
      resolveCommitAuthorLabel({
        author: null,
        committer: null,
        commit: { author: { name: "Zenmoney AI" } },
      }),
    ).toBe("Zenmoney AI");
  });
});

describe("resolvePullRequestWorkspaceSnapshot", () => {
  const repository: RepoRef = { owner: "zenmoney", repo: "sms-formats" };

  it("returns a snapshot-bound supported result for a writable PR", () => {
    expect(
      resolvePullRequestWorkspaceSnapshot({
        repository,
        prNumber: 123,
        state: "open",
        merged: false,
        headSha: "abc123",
        baseSha: "base123",
        canWriteRepository: true,
        maintainerCanModify: true,
        headRepository: repository,
        changedFiles: [
          { kind: "modify", path: "src/TBank_123/formats/one.txt" },
          {
            kind: "rename",
            path: "src/TBank_123/formats/two.txt",
            oldPath: "src/TBank_123/formats/legacy.txt",
          },
        ],
      }),
    ).toEqual({
      status: "supported",
      repository,
      prNumber: 123,
      headSha: "abc123",
      baseSha: "base123",
      bankPath: "src/TBank_123",
      writable: true,
      readOnlyReason: null,
      changedFiles: [
        { kind: "modify", path: "src/TBank_123/formats/one.txt" },
        {
          kind: "rename",
          path: "src/TBank_123/formats/two.txt",
          oldPath: "src/TBank_123/formats/legacy.txt",
        },
      ],
    });
  });

  it("returns unsupported when PR changes files outside a single bank scope", () => {
    expect(
      resolvePullRequestWorkspaceSnapshot({
        repository,
        prNumber: 124,
        state: "open",
        merged: false,
        headSha: "def456",
        baseSha: "base456",
        canWriteRepository: true,
        maintainerCanModify: true,
        headRepository: repository,
        changedFiles: [
          { kind: "modify", path: "src/TBank_123/formats/one.txt" },
          { kind: "modify", path: "docs/readme.md" },
        ],
      }),
    ).toEqual({
      status: "unsupported",
      reason: "outside-bank-scope",
    });
  });

  it("returns unavailable when the pull request is already closed", () => {
    expect(
      resolvePullRequestWorkspaceSnapshot({
        repository,
        prNumber: 125,
        state: "closed",
        merged: false,
        headSha: "ghi789",
        baseSha: "base789",
        canWriteRepository: false,
        maintainerCanModify: false,
        headRepository: repository,
        changedFiles: [
          { kind: "modify", path: "src/TBank_123/formats/one.txt" },
        ],
      }),
    ).toEqual({
      status: "unavailable",
      reason: "closed",
    });
  });
});

describe("classifyPullRequestResolverError", () => {
  it("maps GitHub not-found errors to unavailable", () => {
    expect(
      classifyPullRequestResolverError({
        status: 404,
      }),
    ).toEqual({
      status: "unavailable",
      reason: "not-found",
    });
  });

  it("maps throttling and unexpected failures to transient errors", () => {
    expect(
      classifyPullRequestResolverError({
        status: 429,
      }),
    ).toEqual({
      status: "transient-error",
      reason: "rate-limit",
    });
    expect(classifyPullRequestResolverError(new Error("boom"))).toEqual({
      status: "transient-error",
      reason: "unknown",
    });
  });
});

describe("fetchBlobsByRef", () => {
  const repo: RepoRef = { owner: "zenmoney", repo: "sms-formats" };

  beforeEach(() => {
    octokitMocks.graphql.mockReset();
  });

  it("keeps missing, binary and truncated blobs as distinct signals", async () => {
    octokitMocks.graphql.mockResolvedValue({
      repository: {
        f0: { text: "regex\n", isTruncated: false },
        f1: null,
        f2: { text: null, isTruncated: false },
        f3: { text: "cut off", isTruncated: true },
      },
    });

    await expect(
      fetchBlobsByRef(
        "main",
        ["a.txt", "gone.txt", "logo.png", "huge.txt"],
        repo,
      ),
    ).resolves.toEqual([
      { path: "a.txt", status: "loaded", text: "regex\n" },
      { path: "gone.txt", status: "missing" },
      { path: "logo.png", status: "binary" },
      { path: "huge.txt", status: "truncated" },
    ]);
  });

  it("addresses blobs as <ref>:<path> in the requested repository", async () => {
    octokitMocks.graphql.mockResolvedValue({
      repository: { f0: { text: "x", isTruncated: false } },
    });

    await fetchBlobsByRef("abc123", ["src/Bank_1/senders.txt"], repo);

    const [query, variables] = octokitMocks.graphql.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(query).toContain("f0: object(expression: $e0)");
    expect(query).toContain("isTruncated");
    expect(variables).toMatchObject({
      owner: "zenmoney",
      name: "sms-formats",
      e0: "abc123:src/Bank_1/senders.txt",
    });
  });

  it("splits paths into batches of 50 and preserves input order", async () => {
    const paths = Array.from({ length: 120 }, (_, index) => `f${index}.txt`);
    octokitMocks.graphql.mockImplementation((_query, variables) => {
      const repository: Record<string, { text: string; isTruncated: boolean }> =
        {};
      for (const [key, value] of Object.entries(variables)) {
        if (key.startsWith("e")) {
          repository[`f${key.slice(1)}`] = {
            text: String(value),
            isTruncated: false,
          };
        }
      }
      return Promise.resolve({ repository });
    });

    const results = await fetchBlobsByRef("main", paths, repo);

    expect(octokitMocks.graphql).toHaveBeenCalledTimes(3);
    const batchSizes = octokitMocks.graphql.mock.calls.map(
      ([, variables]) =>
        Object.keys(variables).filter((key) => key.startsWith("e")).length,
    );
    expect(batchSizes).toEqual([50, 50, 20]);
    expect(results).toHaveLength(120);
    expect(results[0]).toEqual({
      path: "f0.txt",
      status: "loaded",
      text: "main:f0.txt",
    });
    expect(results[119]).toEqual({
      path: "f119.txt",
      status: "loaded",
      text: "main:f119.txt",
    });
  });

  it("fails instead of returning a partial layer when the repository is unreachable", async () => {
    octokitMocks.graphql.mockResolvedValue({ repository: null });

    await expect(fetchBlobsByRef("main", ["a.txt"], repo)).rejects.toThrow(
      "zenmoney/sms-formats",
    );
  });
});

describe("describeGraphqlBlobError", () => {
  it("reads messages out of a GraphQL response error", () => {
    expect(
      describeGraphqlBlobError({
        message: "Request failed",
        errors: [{ message: "Could not resolve to a Repository" }],
      }),
    ).toBe("Could not resolve to a Repository");
  });

  it("falls back to the plain error message", () => {
    expect(describeGraphqlBlobError(new Error("network down"))).toBe(
      "network down",
    );
    expect(describeGraphqlBlobError(null)).toBe("Unknown GraphQL error");
  });
});

describe("revision REST reads", () => {
  it("loads an existing empty blob", async () => {
    octokitMocks.getContent.mockResolvedValue({
      data: { content: "", encoding: "base64" },
    });
    await expect(fetchFileContent("empty.txt", "head")).resolves.toBe("");
  });

  it.each([undefined, null, 0])(
    "rejects missing or invalid content: %s",
    async (content) => {
      octokitMocks.getContent.mockResolvedValue({
        data: { content, encoding: "base64" },
      });
      await expect(fetchFileContent("broken.txt", "head")).rejects.toThrow(
        "Unexpected content format",
      );
    },
  );

  it("pins the sparse PR layer to the merge base", async () => {
    setCachedPullRequestApprovalPermission(false, {
      owner: "owner",
      repo: "repo",
    });
    octokitMocks.getPullRequest.mockResolvedValue({
      data: {
        state: "open",
        merged: false,
        base: { sha: "advanced-main" },
        head: {
          sha: "pr-head",
          repo: { owner: { login: "owner" }, name: "repo" },
        },
      },
    });
    octokitMocks.paginate.mockResolvedValue([
      { filename: "src/Bank/formats/b.txt", status: "modified" },
    ] as never);
    octokitMocks.compareCommitsWithBasehead.mockResolvedValue({
      data: { merge_base_commit: { sha: "fork-point" } },
    });
    const result = await resolvePullRequestWorkspace(1, {
      owner: "owner",
      repo: "repo",
    });
    expect(result).toMatchObject({
      status: "supported",
      baseSha: "fork-point",
      headSha: "pr-head",
    });
    expect(octokitMocks.compareCommitsWithBasehead).toHaveBeenLastCalledWith({
      owner: "owner",
      repo: "repo",
      basehead: "advanced-main...pr-head",
      per_page: 1,
    });
  });
});

describe("source head REST contract and request budget", () => {
  it("reads main commit SHA and closed/merged PR head in one REST request each", async () => {
    setGitHubUserToken("head-contract");
    const repository = { owner: "zenmoney", repo: "sms-formats" };
    octokitMocks.getBranch.mockResolvedValue({
      data: { commit: { sha: "commit-main" } },
    });
    expect(
      (await fetchSourceHead({ type: "main" }, repository)).sourceRef.sha,
    ).toBe("commit-main");
    for (const merged of [false, true]) {
      octokitMocks.getPullRequest.mockResolvedValue({
        data: {
          head: { ref: "feature", sha: "commit-pr" },
          state: "closed",
          merged,
        },
      });
      const head = await fetchSourceHead(
        { type: "pr", prNumber: 59 },
        repository,
      );
      expect(head.sourceRef).toEqual({
        type: "pr",
        name: "feature",
        sha: "commit-pr",
        prNumber: 59,
      });
      expect(head.prState).toBe(merged ? "merged" : "closed");
    }
  });

  it("uses remaining/reset on successful responses to block the next request", async () => {
    setGitHubUserToken("rate-success");
    const repository = { owner: "owner", repo: "repo" };
    const retryAt = Math.ceil(Date.now() / 1000) * 1000 + 120_000;
    octokitMocks.getBranch.mockResolvedValue({
      data: { commit: { sha: "head" } },
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(retryAt / 1000),
      },
    });
    await fetchSourceHead({ type: "main" }, repository);
    const before = octokitMocks.getContent.mock.calls.length;
    await expect(
      fetchFileContent("file", "head", repository),
    ).rejects.toBeInstanceOf(GitHubRateLimitError);
    expect(octokitMocks.getContent.mock.calls.length).toBe(before);
  });

  it("honors Retry-After and reset without retrying a failed request", async () => {
    setGitHubUserToken("rate-error");
    const repository = { owner: "owner", repo: "repo" };
    octokitMocks.getBranch.mockRejectedValue({
      status: 429,
      response: { headers: { "retry-after": "180" } },
    });
    await expect(
      fetchSourceHead({ type: "main" }, repository),
    ).rejects.toBeInstanceOf(GitHubRateLimitError);
    const before = octokitMocks.getBranch.mock.calls.length;
    await expect(
      fetchSourceHead({ type: "main" }, repository),
    ).rejects.toBeInstanceOf(GitHubRateLimitError);
    expect(octokitMocks.getBranch.mock.calls.length).toBe(before);
    setGitHubUserToken(null);
  });
});

it("reads freshness with only one uncached PR request", async () => {
  for (const value of Object.values(octokitMocks)) {
    if (typeof value === "function" && "mockClear" in value) {
      value.mockClear();
    }
  }
  octokitMocks.getPullRequest.mockResolvedValue({
    data: { head: { sha: "new" }, state: "closed", merged: true },
  });
  expect(
    await fetchPullRequestFreshness(46, { owner: "owner", repo: "repo" }),
  ).toEqual({ headSha: "new", closed: true, merged: true });
  expect(octokitMocks.getPullRequest).toHaveBeenCalledTimes(1);
  expect(octokitMocks.getPullRequest.mock.calls[0]?.[0]).toMatchObject({
    owner: "owner",
    repo: "repo",
    pull_number: 46,
    _cb: expect.any(Number),
  });
  expect(octokitMocks.paginate).not.toHaveBeenCalled();
  expect(octokitMocks.getRepository).not.toHaveBeenCalled();
  expect(octokitMocks.compareCommitsWithBasehead).not.toHaveBeenCalled();
  expect(octokitMocks.getContent).not.toHaveBeenCalled();
});

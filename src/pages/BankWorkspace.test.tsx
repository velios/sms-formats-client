import { describe, expect, it, mock } from "bun:test";

import { fireEvent, render, screen } from "@testing-library/react";

mock.module("@/store", () => ({
  useDraftStore: () => ({}),
  useSourceStore: () => ({}),
  useUIStore: () => ({}),
  waitForDraftStoreHydration: () => Promise.resolve(),
}));

const { resolveAutoSelectFile } =
  await import("@/features/workspace/auto-select");
const { FormatsPanel } = await import("@/features/workspace/WorkspacePanels");

import type { BankFileRecord } from "@/features/bank-inventory/core";

function fileRecord(
  path: string,
  overrides: Partial<Omit<BankFileRecord, "path">> = {},
): [string, BankFileRecord] {
  return [
    path,
    {
      path,
      fileClass: "format",
      local: "unchanged",
      source: "unchanged",
      isVisibleDeleted: false,
      ...overrides,
    },
  ];
}

function renderFormatsPanel(params: {
  intersectingOtherFormats: number;
  fileRecords?: Map<string, BankFileRecord>;
  unsupportedSourceFiles?: string[];
  visibleFormats?: string[];
}) {
  const {
    intersectingOtherFormats,
    fileRecords = new Map(),
    unsupportedSourceFiles = [],
    visibleFormats = ["banks/pumb/formats/example.txt"],
  } = params;
  const handleSelectFile = mock();
  const onScopeIntersections = mock();

  const view = render(
    <FormatsPanel
      createFormatDisabled={false}
      fileRecords={fileRecords}
      formatIntersectionStats={
        new Map([
          [
            "banks/pumb/formats/example.txt",
            {
              filePath: "banks/pumb/formats/example.txt",
              totalExamples: 8,
              ownMatchedExamples: 8,
              intersectingOtherFormats,
              intersectingFormatPaths: [],
              intersectingExamples: [],
              ownUnmatchedExamples: [],
            },
          ],
        ])
      }
      formatSearch=""
      formatTab="all"
      handleSelectFile={handleSelectFile}
      handleSelectSenders={mock()}
      intersectionScopeFiles={null}
      onFocusedFilePathHandled={mock()}
      onScopeIntersections={onScopeIntersections}
      pendingFocusedFilePath={null}
      recentFiles={[]}
      refName="main"
      repository={{ owner: "flocktory", repo: "sms-formats-client" }}
      searchIndexingLabel=""
      selectedFile={null}
      sendersMissing={false}
      sendersPath="banks/pumb/senders.txt"
      setFormatSearch={mock()}
      setFormatTab={mock()}
      setShowCreateFormat={mock()}
      showSearchIndexStatus={false}
      showSenders={false}
      t={(key) => key}
      totalFilesCount={visibleFormats.length + unsupportedSourceFiles.length}
      tTemplate={(key, options) =>
        `${key}:${String(options?.file)}:${String(options?.count)}`
      }
      unsupportedSourceFiles={unsupportedSourceFiles}
      visibleFormats={visibleFormats}
    />,
  );

  return { ...view, handleSelectFile, onScopeIntersections };
}

describe("FormatsPanel intersections", () => {
  it("scopes the intersections tab from the active intersections badge", () => {
    const { handleSelectFile, onScopeIntersections } = renderFormatsPanel({
      intersectingOtherFormats: 2,
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "bank.scopeIntersections:example.txt:2",
      }),
    );

    expect(onScopeIntersections).toHaveBeenCalledWith(
      "banks/pumb/formats/example.txt",
    );
    expect(handleSelectFile).not.toHaveBeenCalled();
  });

  it("does not render intersection action when there are no intersections", () => {
    renderFormatsPanel({ intersectingOtherFormats: 0 });

    expect(
      screen.queryByRole("button", {
        name: /bank\.scopeIntersections/,
      }),
    ).not.toBeInTheDocument();
  });

  it("does not render intersection indicators for deleted files", () => {
    renderFormatsPanel({
      intersectingOtherFormats: 2,
      fileRecords: new Map([
        fileRecord("banks/pumb/formats/example.txt", {
          local: "deleted",
          isVisibleDeleted: true,
        }),
      ]),
    });

    expect(
      screen.queryByRole("button", {
        name: /bank\.scopeIntersections/,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/\b8\s*\/\s*8\s*\/\s*2\b/),
    ).not.toBeInTheDocument();
  });

  it("renders unsupported PR files first and applies source/local status colors", () => {
    const { container } = renderFormatsPanel({
      intersectingOtherFormats: 0,
      fileRecords: new Map([
        fileRecord("banks/pumb/formats/local-draft.txt", {
          local: "changed",
          source: "changed",
        }),
        fileRecord("banks/pumb/formats/local-created.txt", {
          local: "created",
        }),
        fileRecord("banks/pumb/formats/source-added.txt", {
          source: "added",
        }),
        fileRecord("banks/pumb/formats/source-modified.txt", {
          source: "changed",
        }),
        fileRecord("banks/pumb/formats/unsupported", {
          fileClass: "unsupported",
          source: "unsupported",
        }),
      ]),
      unsupportedSourceFiles: ["banks/pumb/formats/unsupported"],
      visibleFormats: [
        "banks/pumb/formats/source-added.txt",
        "banks/pumb/formats/source-modified.txt",
        "banks/pumb/formats/local-draft.txt",
        "banks/pumb/formats/local-created.txt",
      ],
    });

    const renderedPaths = Array.from(
      container.querySelectorAll<HTMLElement>("[data-file-path]"),
    ).map((element) => element.dataset.filePath);

    expect(renderedPaths).toEqual([
      "banks/pumb/formats/unsupported",
      "banks/pumb/senders.txt",
      "banks/pumb/formats/source-added.txt",
      "banks/pumb/formats/source-modified.txt",
      "banks/pumb/formats/local-draft.txt",
      "banks/pumb/formats/local-created.txt",
    ]);

    expect(
      container
        .querySelector(
          '[data-file-path="banks/pumb/formats/unsupported"] [data-slot="badge"]',
        )
        ?.getAttribute("data-variant"),
    ).toBe("error");
    expect(
      container
        .querySelector(
          '[data-file-path="banks/pumb/formats/local-draft.txt"] [data-slot="badge"]',
        )
        ?.getAttribute("data-variant"),
    ).toBe("modified");
    // A file created locally (absent from head-ref) is green.
    expect(
      container
        .querySelector(
          '[data-file-path="banks/pumb/formats/local-created.txt"] [data-slot="badge"]',
        )
        ?.getAttribute("data-variant"),
    ).toBe("success");
    // A file added in the PR lives in head-ref → yellow, not green.
    expect(
      container
        .querySelector(
          '[data-file-path="banks/pumb/formats/source-added.txt"] [data-slot="badge"]',
        )
        ?.getAttribute("data-variant"),
    ).toBe("warning");
    expect(
      container
        .querySelector(
          '[data-file-path="banks/pumb/formats/source-modified.txt"] [data-slot="badge"]',
        )
        ?.getAttribute("data-variant"),
    ).toBe("warning");
  });

  it("does not rewrite ?file before PR workspace route init becomes ready", () => {
    expect(
      resolveAutoSelectFile({
        workspaceReady: false,
        selectionReady: true,
        requestedFile: "src/TBank_123/formats/current.txt",
        allFormatFiles: [],
        sendersPath: "src/TBank_123/senders.txt",
        preferredFormatFile: null,
      }),
    ).toBeUndefined();
  });
});

import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { DiffFileTree } from "./DiffFileTree";

function findTreeRow(path: string): HTMLElement | null {
  for (const host of document.querySelectorAll("*")) {
    const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`);
    if (row) return row;
  }
  return null;
}

const tree = (
  <div className="flex h-[400px] w-[300px]">
    <DiffFileTree
      ariaLabel="Files"
      expansionKey="pull-request"
      entries={[
        { path: "src/alpha/one.ts", status: "modified" },
        { path: "src/beta/two.ts", status: "modified" },
      ]}
      onSelectFile={() => {}}
    />
  </div>
);

it("comes back with the folders it left collapsed when remounted under the same key", async () => {
  {
    await using _screen = await render(tree);
    await vi.waitFor(() => expect(findTreeRow("src/beta/two.ts")).not.toBeNull());
    findTreeRow("src/beta/")!.click();
    await vi.waitFor(() => expect(findTreeRow("src/beta/two.ts")).toBeNull());
  }

  await using _screen = await render(tree);
  await vi.waitFor(() => expect(findTreeRow("src/alpha/one.ts")).not.toBeNull());
  expect(findTreeRow("src/beta/")).not.toBeNull();
  expect(findTreeRow("src/beta/two.ts")).toBeNull();
});

it("keeps a collapsed folder from a later page collapsed when that page loads again after a remount", async () => {
  const firstPage = [
    { path: "early/one.ts", status: "modified" as const },
    { path: "other/two.ts", status: "modified" as const },
  ];
  const allPages = [
    ...firstPage,
    { path: "late/a.ts", status: "modified" as const },
    { path: "late/b.ts", status: "modified" as const },
  ];
  const paged = (entries: typeof allPages) => (
    <div className="flex h-[400px] w-[300px]">
      <DiffFileTree
        ariaLabel="Files"
        expansionKey="paged-pull-request"
        entries={entries}
        onSelectFile={() => {}}
      />
    </div>
  );
  {
    await using screen = await render(paged(firstPage));
    await vi.waitFor(() => expect(findTreeRow("early/one.ts")).not.toBeNull());
    await screen.rerender(paged(allPages));
    await vi.waitFor(() => expect(findTreeRow("late/a.ts")).not.toBeNull());
    findTreeRow("late/")!.click();
    await vi.waitFor(() => expect(findTreeRow("late/a.ts")).toBeNull());
  }

  await using screen = await render(paged(firstPage));
  await vi.waitFor(() => expect(findTreeRow("early/one.ts")).not.toBeNull());
  await screen.rerender(paged(allPages));
  await vi.waitFor(() => expect(findTreeRow("late/")).not.toBeNull());
  expect(findTreeRow("late/a.ts")).toBeNull();
});

it("renders and updates +/- line stats on file rows", async () => {
  const renderTree = (
    entries: ReadonlyArray<{
      readonly path: string;
      readonly status: "added" | "modified" | "deleted";
      readonly additions?: number;
      readonly deletions?: number;
    }>,
  ) => (
    <div className="flex h-[400px] w-[300px]">
      <DiffFileTree ariaLabel="Files" entries={entries} onSelectFile={() => {}} />
    </div>
  );

  await using screen = await render(
    renderTree([
      { path: "src/a.ts", status: "modified", additions: 12, deletions: 3 },
      { path: "src/b.ts", status: "added", additions: 7, deletions: 0 },
      { path: "src/empty.ts", status: "modified", additions: 0, deletions: 0 },
    ]),
  );

  await vi.waitFor(() =>
    expect(
      findTreeRow("src/a.ts")?.querySelector('[data-item-section="decoration"]')?.textContent,
    ).toBe("+12-3"),
  );
  expect(
    findTreeRow("src/b.ts")?.querySelector('[data-item-section="decoration"]')?.textContent,
  ).toBe("+7");
  expect(
    findTreeRow("src/empty.ts")?.querySelector('[data-item-section="decoration"]')?.textContent,
  ).toBe("");
  expect(findTreeRow("src/")?.querySelector('[data-item-section="decoration"]')?.textContent).toBe(
    "",
  );

  await screen.rerender(
    renderTree([
      { path: "src/a.ts", status: "modified", additions: 20, deletions: 5 },
      { path: "src/b.ts", status: "added", additions: 7, deletions: 0 },
      { path: "src/empty.ts", status: "modified", additions: 0, deletions: 0 },
    ]),
  );

  await vi.waitFor(() =>
    expect(
      findTreeRow("src/a.ts")?.querySelector('[data-item-section="decoration"]')?.textContent,
    ).toBe("+20-5"),
  );
});

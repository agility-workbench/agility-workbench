import { Component } from "@angular/core";
import { describe, expect, it } from "vitest";
import type { GridOptions, IGridAPI } from "@agility-workbench/grid";
import { AwbGrid } from "./grid.component";
import type { NgColDef } from "./interface";
import { mountGridHost, syncGridInputs } from "./test-utils";

@Component({
  standalone: true,
  imports: [AwbGrid],
  template: `
    <awb-grid
      style="height: 600px"
      [rowData]="rows"
      [columnDefs]="cols"
      rowIdKey="id"
      [autosizeColumnsOnDataChange]="autosize"
      [domLayout]="domLayout"
      [clearSelectionOnBodyClick]="clearOnBodyClick"
      [selectionPersistence]="selectionPersistence"
      [selectAllScope]="selectAllScope"
      [resetPageOn]="resetPageOn"
      (gridReady)="api = $event"
    />
  `,
})
class CoreOptionsHost {
  api: IGridAPI | null = null;
  autosize = false;
  domLayout: GridOptions["domLayout"];
  clearOnBodyClick = true;
  selectionPersistence: GridOptions["selectionPersistence"];
  selectAllScope: GridOptions["selectAllScope"];
  resetPageOn: GridOptions["resetPageOn"];
  rows = [{ id: "1", name: "A" }];
  cols: NgColDef[] = [{ colId: "name", key: "name", label: "Name" }];
}

@Component({
  standalone: true,
  imports: [AwbGrid],
  template: `
    <awb-grid
      style="height: 600px"
      [rowData]="rows"
      [columnDefs]="cols"
      rowIdKey="id"
      [isExternalFilterPresent]="present"
      [doesExternalFilterPass]="pass"
      (gridReady)="api = $event"
    />
  `,
})
class ExternalFilterHost {
  api: IGridAPI | null = null;
  present: (() => boolean) | undefined = () => true;
  pass: ((node: { data: { name: string } }) => boolean) | undefined = (node) => node.data.name === "A";
  rows = [{ id: "1", name: "A" }, { id: "2", name: "B" }];
  cols: NgColDef[] = [{ colId: "name", key: "name", label: "Name" }];
}

@Component({
  standalone: true,
  imports: [AwbGrid],
  template: `
    <awb-grid style="height: 600px" [rowData]="rows" [columnDefs]="cols" rowIdKey="id"
      [statusBar]="statusBar" (gridReady)="api = $event" />
  `,
})
class StatusBarHost {
  api: IGridAPI | null = null;
  statusBar: GridOptions["statusBar"] = true;
  rows = [{ id: "1", name: "A" }, { id: "2", name: "B" }];
  cols: NgColDef[] = [{ colId: "name", key: "name", label: "Name" }];
}

describe("AwbGrid statusBar input (finding #116)", () => {
  it("shows the status bar from the input and turns it off live", async () => {
    const { fixture, host, gridEl } = await mountGridHost(StatusBarHost);
    await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
    const zone = gridEl.querySelector<HTMLElement>(".pte-footer-status")!;
    expect(zone.hidden).toBe(false);
    expect(zone.textContent).toBe("Rows: 2");
    host.statusBar = false;
    await syncGridInputs(fixture);
    expect(zone.hidden).toBe(true);
  });
});

describe("AwbGrid external filter inputs (finding #62)", () => {
  it("filters through the inputs and reads the latest ones on refreshExternalFilter", async () => {
    const { fixture, host } = await mountGridHost(ExternalFilterHost);
    expect(host.api!.getDisplayedRowCount()).toBe(1);

    host.pass = (node) => node.data.name !== "Z";
    await syncGridInputs(fixture);
    host.api!.refreshExternalFilter();
    expect(host.api!.getDisplayedRowCount()).toBe(2);

    host.pass = (node) => node.data.name === "B";
    host.present = undefined;
    await syncGridInputs(fixture);
    host.api!.refreshExternalFilter();
    expect(host.api!.getDisplayedRowCount()).toBe(2);
  });
});

describe("AwbGrid core option forwarding", () => {
  it("re-autosizes columns after data changes when autosizeColumnsOnDataChange is enabled", async () => {
    const { fixture, host } = await mountGridHost(CoreOptionsHost, 600, (instance) => {
      instance.autosize = true;
    });
    const column = host.api!.getColumnModel().getByColId("name")!;
    const initialWidth = column.computedWidth;

    host.rows = [{ id: "1", name: "A much longer value that requires a wider column" }];
    await syncGridInputs(fixture);

    expect(column.computedWidth).toBeGreaterThan(initialWidth);
  });

  it("turns autosizeColumnsOnDataChange on and off on a mounted grid (finding #27)", async () => {
    const { fixture, host } = await mountGridHost(CoreOptionsHost);
    const column = host.api!.getColumnModel().getByColId("name")!;
    const initialWidth = column.computedWidth;

    // The option applies from the next data refresh: flip it, then change the data.
    host.autosize = true;
    await syncGridInputs(fixture);
    host.rows = [{ id: "1", name: "A much longer value that requires a wider column" }];
    await syncGridInputs(fixture);
    const widened = column.computedWidth;
    expect(widened).toBeGreaterThan(initialWidth);

    host.autosize = false;
    await syncGridInputs(fixture);
    host.rows = [{ id: "1", name: "An even longer value than the last one, which would widen the column again" }];
    await syncGridInputs(fixture);
    expect(column.computedWidth).toBe(widened);
  });

  it("switches domLayout on a mounted grid (finding #33)", async () => {
    const { fixture, host } = await mountGridHost(CoreOptionsHost);
    const gridRoot = () => (fixture.nativeElement as HTMLElement).querySelector(".pte-root")!;
    expect(gridRoot().classList.contains("pte-dom-auto-height")).toBe(false);
    host.domLayout = "autoHeight";
    await syncGridInputs(fixture);
    expect(gridRoot().classList.contains("pte-dom-auto-height")).toBe(true);
    host.domLayout = undefined;
    await syncGridInputs(fixture);
    expect(gridRoot().classList.contains("pte-dom-auto-height")).toBe(false);
  });

  it("preserves computed widths after data changes when autosizeColumnsOnDataChange is disabled", async () => {
    const { fixture, host } = await mountGridHost(CoreOptionsHost);
    const column = host.api!.getColumnModel().getByColId("name")!;
    const initialWidth = column.computedWidth;

    host.rows = [{ id: "1", name: "A much longer value that would normally resize the column" }];
    await syncGridInputs(fixture);

    expect(column.computedWidth).toBe(initialWidth);
  });

  it("clears the current selection on an empty-body click by default", async () => {
    const { gridEl, host } = await mountGridHost(CoreOptionsHost);
    host.api!.selectRange(0, 0);
    expect(host.api!.getSelection().kind).toBe("cell");

    gridEl.querySelector<HTMLElement>(".pte-body")!.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 }),
    );
    expect(host.api!.getSelection().kind).toBe("none");
  });

  it("preserves selection on an empty-body click when clearSelectionOnBodyClick is false", async () => {
    const { gridEl, host } = await mountGridHost(CoreOptionsHost, 600, (instance) => {
      instance.clearOnBodyClick = false;
    });
    host.api!.selectRange(0, 0);

    gridEl.querySelector<HTMLElement>(".pte-body")!.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 }),
    );
    expect(host.api!.getSelection().kind).toBe("cell");
  });

  it("resolves resetPageOn to the [] default when the input is omitted", async () => {
    const { host } = await mountGridHost(CoreOptionsHost);
    expect(host.api!.getCore().getOptions().resetPageOn).toEqual([]);
  });

  it("forwards an explicit resetPageOn input to core", async () => {
    const { host } = await mountGridHost(CoreOptionsHost, 600, (instance) => {
      instance.resetPageOn = ["filter", "sort"];
    });
    expect(host.api!.getCore().getOptions().resetPageOn).toEqual(["filter", "sort"]);
  });

  it("forwards selectionPersistence and selectAllScope inputs to core", async () => {
    const { host } = await mountGridHost(CoreOptionsHost, 600, (instance) => {
      instance.selectionPersistence = "keep";
      instance.selectAllScope = "page";
    });
    expect(host.api!.getCore().getOptions()).toMatchObject({
      selectionPersistence: "keep",
      selectAllScope: "page",
    });
  });
});

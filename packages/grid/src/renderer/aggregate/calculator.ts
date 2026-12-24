import { Column } from "../../column/column";
import { AggregateCalculator as CoreAggregateCalculator } from "../../aggregate/calculator";
import { isCountAggregate, type AggregateKind } from "../../interfaces/aggregate";
import { IRowNode } from "../../interfaces/iRowNode";

export class AggregateCalculator extends CoreAggregateCalculator {
  formatAggregateDisplay(col: Column, value: any, type: AggregateKind | undefined): string {
    if (value == null) return "";
    if (isCountAggregate(type)) return String(value);
    try {
      return col.formatValue(value, { data: null } as IRowNode);
    } catch {
      return String(value);
    }
  }

}

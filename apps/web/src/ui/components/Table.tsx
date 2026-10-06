import { cx } from "../cx";
import type { ComponentProps } from "react";
import "./Table.css";

/** Table with a sticky header and 32px rows. Compose it with the native table elements. */
export function Table({ className, ...rest }: ComponentProps<"table">) {
  return <table className={cx("v-table", className)} {...rest} />;
}

export type GroupRowProps = Omit<ComponentProps<"tr">, "children"> & {
  /** Number of columns the group heading spans. */
  span: number;
  children: string;
};

/** Heading row that groups the rows below it (tokens, members, exports). */
export function GroupRow({ span, children, className, ...rest }: GroupRowProps) {
  return (
    <tr className={cx("is-group", className)} {...rest}>
      <td colSpan={span}>{children}</td>
    </tr>
  );
}

import { Tabs as Primitive } from "radix-ui";
import { cx } from "../cx";
import { Badge } from "./Badge";
import type { ComponentProps } from "react";
import "./Tabs.css";

export function Tabs(props: ComponentProps<typeof Primitive.Root>) {
  return <Primitive.Root {...props} />;
}

export function TabList({ className, ...rest }: ComponentProps<typeof Primitive.List>) {
  return <Primitive.List className={cx("v-tabs", className)} {...rest} />;
}

export type TabProps = ComponentProps<typeof Primitive.Trigger> & {
  /** Optional count shown in a small badge. */
  count?: number;
};

export function Tab({ count, className, children, ...rest }: TabProps) {
  return (
    <Primitive.Trigger className={cx("v-tab", className)} {...rest}>
      {children}
      {count === undefined ? null : <Badge count>{count}</Badge>}
    </Primitive.Trigger>
  );
}

export function TabPanel(props: ComponentProps<typeof Primitive.Content>) {
  return <Primitive.Content {...props} />;
}

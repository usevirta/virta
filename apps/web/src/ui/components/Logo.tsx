import { useT } from "../../i18n/hooks";
import { Brand, type LogoProps } from "./Brand";
import "./Logo.css";

export type { LogoProps };

export function Logo(props: LogoProps) {
  const t = useT("common");
  return <Brand {...props} name={t("app.name")} />;
}

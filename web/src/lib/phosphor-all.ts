import * as phosphor from "@phosphor-icons/react";
import type { Icon } from "@phosphor-icons/react";

// Every icon is also exported as <Name>Icon: only the short names are listed.
export const icons = Object.fromEntries(
  Object.entries(phosphor).filter(([name]) => !name.endsWith("Icon") && !name.startsWith("Icon") && name !== "SSR"),
) as Record<string, Icon>;

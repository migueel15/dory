import type { IconProps } from "@phosphor-icons/react";
import type { ComponentType } from "react";

export type IconComponent = ComponentType<IconProps>;

export const ICON_SIZES = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 20,
  xl: 24,
} as const;

export type IconSize = keyof typeof ICON_SIZES;

// Stroke-based icons and toolbar controls that use "regular" by default
// instead of "duotone" to avoid background fills on open shapes.
export const REGULAR_ICONS: ReadonlySet<string> = new Set([
  "ArrowBendLeftUp",
  "ArrowBendUpLeft",
  "ArrowCircleUp",
  "ArrowClockwise",
  "ArrowCounterClockwise",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowSquareOut",
  "ArrowUp",
  "ArrowsClockwise",
  "ArrowsDownUp",
  "ArrowsHorizontal",
  "ArrowsIn",
  "ArrowsInSimple",
  "ArrowsOut",
  "ArrowsOutSimple",
  "CaretDown",
  "CaretLeft",
  "CaretRight",
  "CaretUp",
  "CaretUpDown",
  "Check",
  "CircleDashed",
  "CircleNotch",
  "ClockCounterClockwise",
  "Code",
  "CornersOut",
  "Crosshair",
  "DotsThree",
  "DotsThreeCircle",
  "DownloadSimple",
  "FolderDashed",
  "FolderSimplePlus",
  "GitBranch",
  "GitDiff",
  "GitFork",
  "GitMerge",
  "GitPullRequest",
  "Info",
  "Key",
  "LinkBreak",
  "LinkSimple",
  "ListBullets",
  "ListChecks",
  "ListDashes",
  "ListPlus",
  "LockSimple",
  "MagnifyingGlass",
  "MagnifyingGlassMinus",
  "MagnifyingGlassPlus",
  "Paperclip",
  "Plus",
  "Power",
  "Prohibit",
  "Question",
  "Scissors",
  "Scribble",
  "SidebarSimple",
  "SignOut",
  "SpinnerGap",
  "TextAa",
  "TextIndent",
  "TextT",
  "UploadSimple",
  "WifiHigh",
  "Wrench",
  "X",
]);

export function iconName(icon: IconComponent): string {
  return (icon.displayName ?? "").replace(/Icon$/, "");
}

export function resolveIconWeight(
  icon: IconComponent,
  weight?: IconProps["weight"],
): NonNullable<IconProps["weight"]> {
  if (weight) return weight;
  return REGULAR_ICONS.has(iconName(icon)) ? "regular" : "duotone";
}

export interface DoryIconProps extends Omit<IconProps, "size" | "weight"> {
  icon: IconComponent;
  size?: IconSize | number | string;
  weight?: IconProps["weight"];
}

export function Icon({
  icon: Component,
  size,
  weight,
  color = "currentColor",
  "aria-hidden": ariaHidden,
  ...rest
}: DoryIconProps) {
  const resolvedSize =
    typeof size === "string" && size in ICON_SIZES
      ? ICON_SIZES[size as IconSize]
      : (size ?? "1em");
  const hasLabel = Boolean(rest["aria-label"] || rest.alt);
  return (
    <Component
      size={resolvedSize}
      weight={resolveIconWeight(Component, weight)}
      color={color}
      aria-hidden={ariaHidden ?? (hasLabel ? undefined : true)}
      {...rest}
    />
  );
}

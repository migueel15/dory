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
  "Command",
  "CornersOut",
  "Crosshair",
  "DotsThree",
  "DotsThreeCircle",
  "DownloadSimple",
  "FolderDashed",
  "FolderSimplePlus",
  "FunnelSimple",
  "GitBranch",
  "GitDiff",
  "GitFork",
  "GitMerge",
  "GitPullRequest",
  "Info",
  "Key",
  "LinkBreak",
  "LinkSimple",
  "List",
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
  "Spinner",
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

export type IconDotTone = "info" | "warning" | "danger" | "success";
export type IconDotPlacement = "spacious" | "compact";

const ICON_DOT_TONES: Record<IconDotTone, string> = {
  info: "bg-info",
  warning: "bg-warning",
  danger: "bg-danger",
  success: "bg-success",
};

const ICON_DOT_PLACEMENTS: Record<IconDotPlacement, string> = {
  // Large icons with surrounding space (e.g. main sidebar rail and footer):
  // separated top-right with a cutout ring matching the surface.
  spacious: "-right-0.5 -top-0.5 size-2 ring-2 ring-white dark:ring-surface",
  // Tighter icons where the dot overlaps the icon's corner.
  compact: "right-0 top-0 size-1.5 ring-1 ring-white dark:ring-surface",
};

export interface IconDotProps {
  tone?: IconDotTone;
  placement?: IconDotPlacement;
  className?: string;
}

export function IconDot({ tone = "info", placement = "spacious", className = "" }: IconDotProps) {
  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute rounded-full ${ICON_DOT_TONES[tone]} ${ICON_DOT_PLACEMENTS[placement]} ${className}`}
    />
  );
}

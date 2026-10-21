import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

const shadcnBadgeVariants = cva(
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-4xl border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
        secondary:
          "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        destructive:
          "bg-destructive/10 text-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20",
        outline:
          "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground",
        ghost:
          "hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
        link: "text-primary underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

/* Sutra variants reuse the design-system classes so status marks, hosting tags and chips look unchanged. */
const SutraBadges = {
  good: "status-badge status-good",
  warning: "status-badge status-warning",
  critical: "status-badge status-critical",
  info: "status-badge status-info",
  unknown: "status-badge status-unknown",
  tag: "tag",
  chip: "chip",
  count: "count-chip",
  plain: "",
} as const
type ShadcnBadgeVariant = NonNullable<VariantProps<typeof shadcnBadgeVariants>["variant"]>
export type BadgeVariant = ShadcnBadgeVariant | keyof typeof SutraBadges

function badgeVariants({ variant = "default", className }: { variant?: BadgeVariant | null; className?: string } = {}) {
  const v = variant ?? "default"
  if (v in SutraBadges) return cn(SutraBadges[v as keyof typeof SutraBadges], className) || undefined
  return cn(shadcnBadgeVariants({ variant: v as ShadcnBadgeVariant }), className)
}

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> & { variant?: BadgeVariant; asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={badgeVariants({ variant, className })}
      {...props}
    />
  )
}

export { Badge, badgeVariants }

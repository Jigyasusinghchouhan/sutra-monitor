import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

/* Stock shadcn variants (default / outline / destructive / link) — themed through the Sutra tokens in globals.css. */
const shadcnButtonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/80",
        outline:
          "border-border bg-background shadow-xs hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
        destructive:
          "bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-9 gap-1.5 px-2.5 in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),8px)] px-2 text-xs in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1 rounded-[min(var(--radius-md),10px)] px-2.5 in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5",
        lg: "h-10 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-9",
        "icon-xs":
          "size-6 rounded-[min(var(--radius-md),8px)] in-data-[slot=button-group]:rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-8 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-md",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

/* Sutra variants: render with the design-system classes (.btn / .btn-primary / … / .icon-btn in globals.css)
   so every existing button keeps its exact look, focus ring and hover states. */
const SutraVariants = {
  primary: "btn btn-primary",
  secondary: "btn btn-secondary",
  ghost: "btn btn-ghost",
  danger: "btn btn-danger",
  base: "btn",
  icon: "icon-btn",
  /** no stock classes at all — for controls drawn entirely by their own design-system class (.dt-sort, .dt-clear …) */
  unstyled: "",
} as const
const SutraSizes: Record<ButtonSize, string> = {
  default: "",
  xs: "btn-sm",
  sm: "btn-sm",
  lg: "",
  icon: "size-9 p-0",
  "icon-xs": "size-6 p-0",
  "icon-sm": "size-8 p-0",
  "icon-lg": "size-10 p-0",
}

type ShadcnVariant = NonNullable<VariantProps<typeof shadcnButtonVariants>["variant"]>
type ButtonSize = NonNullable<VariantProps<typeof shadcnButtonVariants>["size"]>
export type ButtonVariant = ShadcnVariant | keyof typeof SutraVariants

function buttonVariants({ variant = "default", size = "default", className }: { variant?: ButtonVariant | null; size?: ButtonSize | null; className?: string } = {}): string | undefined {
  const v = variant ?? "default"
  const s = size ?? "default"
  if (v in SutraVariants) {
    // icon-btn already has its own box; only btn-* variants take the .btn-sm modifier.
    const sz = v === "icon" || v === "unstyled" ? "" : SutraSizes[s]
    return cn(SutraVariants[v as keyof typeof SutraVariants], sz, className) || undefined
  }
  return shadcnButtonVariants({ variant: v as ShadcnVariant, size: s, className })
}

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  type,
  ...props
}: React.ComponentProps<"button"> & {
  variant?: ButtonVariant
  size?: ButtonSize
  asChild?: boolean
}) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={buttonVariants({ variant, size, className })}
      {...(!asChild ? { type: type ?? "button" } : {})}
      {...props}
    />
  )
}

export { Button, buttonVariants }

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

/* default = the Sutra `.input` field; "bare" = unstyled (inputs that sit inside a styled shell such as the
   search pill or the auth card); "shadcn" = the stock shadcn look. */
const inputVariants = cva("", {
  variants: {
    variant: {
      default: "input",
      bare: "",
      shadcn:
        "h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm",
    },
  },
  defaultVariants: { variant: "default" },
})

function Input({ className, type, variant, ...props }: React.ComponentProps<"input"> & VariantProps<typeof inputVariants>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(inputVariants({ variant }), className) || undefined}
      {...props}
    />
  )
}

export { Input, inputVariants }

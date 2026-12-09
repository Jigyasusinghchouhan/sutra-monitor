"use client"

import * as React from "react"
import { cn } from "cn"
import { Label as LabelPrimitive } from "radix-ui"

/* Radix label primitive. Typography comes from the surrounding Sutra context (.field label, .auth-card label,
   .dt-filter > label …) so labels look exactly as before; pass className for anything extra. */
function Label({
  className,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn(className) || undefined}
      {...props}
    />
  )
}

export { Label }

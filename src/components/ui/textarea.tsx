import * as React from "react"
import { cn } from "cn"

/* Uses the Sutra `.input` field styling (same as <Input />). */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn("input", className)}
      {...props}
    />
  )
}

export { Textarea }

import * as React from "react"
import { cn } from "cn"

/* shadcn NativeSelect, Sutra-styled: a real <select> (native pickers on phones/TVs, same events and values)
   drawn with the design-system `.select` class. */
type NativeSelectProps = Omit<React.ComponentProps<"select">, "size"> & {
  size?: "sm" | "default"
}

function NativeSelect({
  className,
  size = "default",
  ...props
}: NativeSelectProps) {
  return (
    <select
      data-slot="native-select"
      data-size={size}
      className={cn("select", className)}
      {...props}
    />
  )
}

function NativeSelectOption({ ...props }: React.ComponentProps<"option">) {
  return <option data-slot="native-select-option" {...props} />
}

function NativeSelectOptGroup({ ...props }: React.ComponentProps<"optgroup">) {
  return <optgroup data-slot="native-select-optgroup" {...props} />
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption }

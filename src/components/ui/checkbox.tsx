"use client"

import * as React from "react"
import { cn } from "cn"
import { Checkbox as CheckboxPrimitive } from "radix-ui"
import { CheckIcon } from "lucide-react"

/* shadcn/Radix checkbox, deliberately styled to look like the browser's native <input type="checkbox">
   it replaced (commit 4867f55): 13px box, 1px grey border, 2px radius, white fill, the default
   (Chromium) blue when checked, and the native UA margin of 3px 3px 3px 4px so label alignment is
   unchanged. The app never set accent-color, so these are the browser-default colours. Under the dark
   theme (`color-scheme: dark`) the native control turns dark grey with a light-blue checked fill,
   which the dark: variants mirror. */
function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer inline-grid size-[13px] shrink-0 place-content-center p-0 mt-[3px] mr-[3px] mb-[3px] ml-[4px] rounded-[2px] border border-[#767676] bg-white text-white hover:border-[#4f4f4f] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#101010] disabled:cursor-default disabled:opacity-50 data-[state=checked]:border-[#0075ff] data-[state=checked]:bg-[#0075ff] data-[state=checked]:hover:border-[#005cc8] data-[state=checked]:hover:bg-[#005cc8] dark:border-[#858585] dark:bg-[#3b3b3b] dark:text-[#3b3b3b] dark:hover:border-[#acacac] dark:focus-visible:outline-white dark:data-[state=checked]:border-[#99c8ff] dark:data-[state=checked]:bg-[#99c8ff] dark:data-[state=checked]:hover:border-[#d1e6ff] dark:data-[state=checked]:hover:bg-[#d1e6ff]",
        className
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none [&>svg]:size-[11px]"
      >
        <CheckIcon strokeWidth={3.5} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }

import { cn } from "cn"

/* Sutra shimmer (.skeleton) instead of the stock pulse, so loading states look as before. */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn("skeleton", className)}
      {...props}
    />
  )
}

export { Skeleton }

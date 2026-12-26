import { cn } from "../../lib/utils"

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      data-loader="shimmer"
      className={cn("rounded-md", className)}
      {...props}
    />
  )
}

export { Skeleton }

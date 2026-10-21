"use client"

import * as React from "react"
import { cn } from "cn"

/* "Sutra" tables draw with the hand-written table styles in globals.css (th/td/tbody tr …, .table-wrap)
   instead of the stock utility classes; every part reads the variant from context. */
const TableVariant = React.createContext<"default" | "Sutra">("default")
const pick = (variant: "default" | "Sutra", stock: string, className?: string) =>
  cn(variant === "Sutra" ? "" : stock, className) || undefined

function Table({
  className,
  variant = "default",
  containerClassName,
  ...props
}: React.ComponentProps<"table"> & { variant?: "default" | "Sutra"; containerClassName?: string }) {
  return (
    <TableVariant.Provider value={variant}>
      <div
        data-slot="table-container"
        className={pick(variant, "relative w-full overflow-x-auto", containerClassName)}
      >
        <table
          data-slot="table"
          className={pick(variant, "w-full caption-bottom text-sm", className)}
          {...props}
        />
      </div>
    </TableVariant.Provider>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  const variant = React.useContext(TableVariant)
  return (
    <thead
      data-slot="table-header"
      className={pick(variant, "[&_tr]:border-b", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  const variant = React.useContext(TableVariant)
  return (
    <tbody
      data-slot="table-body"
      className={pick(variant, "[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  const variant = React.useContext(TableVariant)
  return (
    <tfoot
      data-slot="table-footer"
      className={pick(variant, "border-t bg-muted/50 font-medium [&>tr]:last:border-b-0", className)}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  const variant = React.useContext(TableVariant)
  return (
    <tr
      data-slot="table-row"
      className={pick(variant, "border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted", className)}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  const variant = React.useContext(TableVariant)
  return (
    <th
      data-slot="table-head"
      className={pick(variant, "h-10 px-2 text-left align-middle font-medium whitespace-nowrap text-foreground [&:has([role=checkbox])]:pr-0", className)}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  const variant = React.useContext(TableVariant)
  return (
    <td
      data-slot="table-cell"
      className={pick(variant, "p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0", className)}
      {...props}
    />
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  const variant = React.useContext(TableVariant)
  return (
    <caption
      data-slot="table-caption"
      className={pick(variant, "mt-4 text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}

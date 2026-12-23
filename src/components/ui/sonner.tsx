import { useTheme } from "next-themes"
import { Toaster as Sonner } from "sonner"
import { useMediaQuery } from "@/hooks/useMediaQuery"

type ToasterProps = React.ComponentProps<typeof Sonner>

const Toaster = ({ ...props }: ToasterProps) => {
  const { resolvedTheme = "dark" } = useTheme()
  const phone = useMediaQuery("(max-width: 639px), (pointer: coarse)")

  return (
    <Sonner
      theme={resolvedTheme as ToasterProps["theme"]}
      // Bottom-left sits over the terminal's older output, away from the
      // guide panel on the right. On a phone the prompt, the keys and the
      // lesson are at the bottom, so there it comes from the top.
      position={phone ? "top-center" : "bottom-left"}
      offset={phone ? { top: 56 } : undefined}
      mobileOffset={{ top: 56, left: 12, right: 12 }}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            "group toast group-[.toaster]:bg-secondary group-[.toaster]:text-foreground group-[.toaster]:border-border-strong group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton:
            "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton:
            "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }

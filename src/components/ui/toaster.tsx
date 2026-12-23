import { useToast } from "@/hooks/use-toast";
import { useT } from "@/lib/i18n";
import { Toast, ToastClose, ToastDescription, ToastProvider, ToastTitle, ToastViewport } from "@/components/ui/toast";

export function Toaster() {
  const { toasts } = useToast();
  const t = useT();

  return (
    <ToastProvider label={t.notification}>
      {toasts.map(function ({ id, title, description, action, ...props }) {
        return (
          <Toast key={id} {...props}>
            <div className="grid min-w-0 flex-1 gap-0.5">
              {title && <ToastTitle>{title}</ToastTitle>}
              {description && <ToastDescription>{description}</ToastDescription>}
            </div>
            {action}
            <ToastClose aria-label={t.close} />
          </Toast>
        );
      })}
      <ToastViewport label={t.notifications} />
    </ToastProvider>
  );
}

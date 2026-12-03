import { useState } from "react";
import { useNavigate } from "@/lib/navigation.ts";
import { useBackendAuth, useMutation } from "@/lib/backend/react.tsx";
import { useAuth } from "@/hooks/use-auth.ts";
import { MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/backend/api.ts";
import type { Id } from "@/lib/backend/types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { Spinner } from "@/components/ui/spinner.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";
import { getErrorMessage } from "@/lib/listings.ts";
import { useAccess } from "@/hooks/use-access.ts";
import { deniedMessage } from "@/shared/accounts.ts";
import UpgradeNotice from "@/components/upgrade-notice.tsx";
import { StartTipNotice, useStartTip } from "@/components/start-tip.tsx";

const QUICK_MESSAGES = [
  "Is this still available?",
  "Can you send more photos?",
  "Are these authentic?",
];

export default function MessageSellerButton({
  listingId,
  sellerName,
  className,
  label = "Message seller",
  showIcon = true,
  icon,
}: {
  listingId: Id<"listings">;
  sellerName: string;
  /** Replaces the default secondary button look */
  className?: string;
  label?: string;
  showIcon?: boolean;
  /** Replaces the default chat icon */
  icon?: React.ReactNode;
}) {
  const navigate = useNavigate();
  const { isAuthenticated } = useBackendAuth();
  const { signin } = useAuth();
  const access = useAccess();
  const start = useMutation(api.messages.start);
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState(QUICK_MESSAGES[0]);
  const [sending, setSending] = useState(false);
  const blocked = !!access && !access.can.message;
  const tip = useStartTip({ listingId }, open && isAuthenticated);

  const openDialog = () => {
    if (!isAuthenticated) {
      void signin();
      return;
    }
    setOpen(true);
  };

  const send = async () => {
    setSending(true);
    try {
      const id = await start({ listingId, body, tip: tip || undefined });
      navigate(`/messages/${id}`);
    } catch (e) {
      toast.error(getErrorMessage(e, "Message failed to send"));
      setSending(false);
    }
  };

  return (
    <>
      <Button
        size={className ? undefined : "lg"}
        variant={className ? undefined : "secondary"}
        className={className ?? "flex-1 cursor-pointer"}
        onClick={openDialog}
      >
        {showIcon && (icon ?? <MessageCircle />)} {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Message {sellerName}</DialogTitle>
            <DialogDescription>Ask anything about this item.</DialogDescription>
          </DialogHeader>
          {blocked ? (
            <UpgradeNotice message={deniedMessage("message", access.accountType ?? undefined, access.ageVerified)} />
          ) : (
          <>
          <div className="flex flex-wrap gap-2">
            {QUICK_MESSAGES.map((q) => (
              <Button variant="plain" size="none"
                key={q}
                type="button"
                onClick={() => setBody(q)}
                className="cursor-pointer rounded-[5px] border bg-secondary px-2.5 py-1 text-xs font-medium hover:bg-accent hover:text-accent-foreground"
              >
                {q}
              </Button>
            ))}
          </div>
          <StartTipNotice coins={tip} />
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            maxLength={2000}
            rows={4}
          />
          <DialogFooter>
            <Button onClick={send} disabled={!body.trim() || sending} className="cursor-pointer">
              {sending && <Spinner />} Send message
            </Button>
          </DialogFooter>
          </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

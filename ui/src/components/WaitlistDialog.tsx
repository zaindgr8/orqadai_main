import { TeammateFace } from "./OrqadMark";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { cn } from "../lib/utils";

const FACES = ["coral", "violet", "mint"] as const;

/** Shown over the landing page to people whose sign-up is waiting for approval. */
export function WaitlistDialog({ onClose, onSignOut, signingOut }: {
  onClose: () => void;
  onSignOut: () => void;
  signingOut: boolean;
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="orqad-waitlist">
        <div className="orqad-waitlist-faces" aria-hidden="true">
          {FACES.map((tone) => <TeammateFace key={tone} className={cn("orqad-face-md", `orqad-tone-${tone}`)} />)}
        </div>
        <DialogTitle className="orqad-waitlist-title">You’re on the waitlist</DialogTitle>
        <DialogDescription className="text-center text-base">
          Thanks for signing up. Once an admin approves you, they’ll share a link to set up your squad. Feel free to look
          around while you wait.
        </DialogDescription>
        <button type="button" className="orqad-button orqad-button-primary orqad-button-lg justify-center" onClick={onClose}>
          Explore Orqad
        </button>
        <p className="text-center text-sm text-muted-foreground">
          Got an invite link? Open it to join that team. Not you?{" "}
          <button type="button" className="font-semibold text-primary hover:underline" onClick={onSignOut} disabled={signingOut}>
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </p>
      </DialogContent>
    </Dialog>
  );
}
